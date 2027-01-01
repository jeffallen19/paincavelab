// Online backup: copies profiles, workouts and runs to the household's own Firebase project (Firestore), and brings
// them back on a new or wiped iPad. The iPad's copy stays the main one, so everything works offline.
//
// It talks to Google's REST endpoints with plain fetch and email + password sign-in. There are no pop-ups, redirects
// or SDK, because those can't be relied on in Bluefy.
//
// Each record is one document at households/{uid}/items/{store}_{id}:
//   store, id, rev   which record, and its revision (the newest rev wins)
//   deleted          true once someone deletes it in the app. Data that merely goes missing is never sent as a delete.
//   at               server time of the upload, used to fetch only what's new
//   enc, n, data     the record as JSON, gzipped if the browser can. Long ones continue in parts/1 … parts/n-1.

import { db, tx, SYNCED, outboxKey } from './db.js?v=0.7.1';
import { CLOUD } from './cloudconfig.js?v=0.7.1';

const PART = 900000; // bytes per document; Firestore's limit is 1 MiB
const BATCH = 10; // records per upload...
const BATCH_CHARS = 4e6; // ...or this much data, whichever comes first. A request can be 10 MiB.
const PAGE = 25;
const TIMEOUT = 30000;

const AUTH = CLOUD?.authUrl || 'https://identitytoolkit.googleapis.com/v1';
const TOKEN = CLOUD?.tokenUrl || 'https://securetoken.googleapis.com/v1';
const ROOT = `projects/${CLOUD?.projectId}/databases/(default)/documents`;
const STORE_URL = `${CLOUD?.firestoreUrl || 'https://firestore.googleapis.com/v1'}/${ROOT}`;

export const cloud = {
  configured: !!CLOUD,
  email: null, // signed in as
  busy: false,
  pending: 0, // changes waiting to upload
  lastBackup: null,
  error: null, // { kind: 'offline' | 'signin' | 'other', message }
  onStatus: null, // status changed
  onPulled: null, // records arrived from the backup
  isPaused: () => false, // true during a workout
};

class CloudError extends Error {
  constructor(kind, message, status) { super(message); this.kind = kind; this.status = status; }
}

let state = null; // saved in kv 'cloud': { uid, email, refreshToken, cursor, enrolled, lastBackup }
let token = null; // { value, expires }
let session = 0; // goes up on sign-in and sign-out, so a sync that started before can't save over the new state

async function saveState(patch) {
  state = { ...state, ...patch };
  cloud.email = state.email;
  cloud.lastBackup = state.lastBackup || null;
  await db.kvSet('cloud', state);
}
async function status(patch = {}) {
  Object.assign(cloud, patch);
  cloud.pending = (await db.all('outbox')).length;
  cloud.onStatus?.();
}

// ---------------- Requests ----------------

async function request(url, opts) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    const body = await res.json().catch(() => null);
    if (res.ok) return body;
    const err = (Array.isArray(body) ? body[0] : body)?.error;
    throw new CloudError('other', String(err?.message || `Error ${res.status}`), res.status);
  } catch (e) {
    if (e instanceof CloudError) throw e;
    throw new CloudError('offline', 'No connection to the online backup');
  } finally { clearTimeout(timer); }
}
const postJson = (url, body, headers = {}) =>
  request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function idToken() {
  if (token && token.expires > Date.now() + 60000) return token.value;
  try {
    const r = await request(`${TOKEN}/token?key=${CLOUD.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: state.refreshToken }),
    });
    token = { value: r.id_token, expires: Date.now() + r.expires_in * 1000 };
    if (r.refresh_token !== state.refreshToken) await saveState({ refreshToken: r.refresh_token });
    return token.value;
  } catch (e) {
    if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND/.test(e.message)) throw new CloudError('signin', 'Sign in again to keep backing up');
    throw e;
  }
}

async function firestore(path, body) {
  const send = async () => postJson(STORE_URL + path, body, { Authorization: `Bearer ${await idToken()}` });
  try { return await send(); } catch (e) {
    if (e.status === 401) { token = null; return send(); }
    if (e.status === 403) throw new CloudError('other', 'The database refused access. Check the Rules in Firebase.', 403);
    if (e.status === 429) throw new CloudError('other', 'Reached the free daily limit. It will continue tomorrow.', 429);
    throw e;
  }
}

// ---------------- Records <-> documents ----------------

const household = () => `households/${state.uid}`;
const docName = (key) => `${ROOT}/${household()}/items/${key.replace('/', '_')}`;

const pump = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function encode(rec) {
  const json = new TextEncoder().encode(JSON.stringify(rec));
  const gz = typeof CompressionStream !== 'undefined';
  const bytes = gz ? await pump(json, new CompressionStream('gzip')) : json;
  const parts = [];
  for (let i = 0; i < bytes.length; i += PART) parts.push(toB64(bytes.subarray(i, i + PART)));
  return { enc: gz ? 'gzip' : 'json', parts };
}

async function decode(enc, parts) {
  const chunks = parts.map(fromB64);
  let bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  if (enc === 'gzip') {
    if (typeof DecompressionStream === 'undefined') throw new CloudError('other', 'Update iPadOS to restore from the online backup');
    bytes = await pump(bytes, new DecompressionStream('gzip'));
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

// Fetch documents by name. Missing ones are left out.
async function batchGet(names, mask) {
  const found = new Map();
  for (let i = 0; i < names.length; i += PAGE) {
    const res = await firestore(':batchGet', { documents: names.slice(i, i + PAGE), ...(mask && { mask: { fieldPaths: mask } }) });
    for (const r of res) if (r.found) found.set(r.found.name, r.found.fields || {});
  }
  return found;
}

// ---------------- Download ----------------

// Bring in everything uploaded since the last time. A newer rev wins; the older side is replaced.
async function pull(mine) {
  let changed = 0;
  const cloudProfiles = new Set();
  const first = !state.cursor;
  for (;;) {
    const cur = state.cursor;
    const rows = await firestore(`/${household()}:runQuery`, {
      structuredQuery: {
        from: [{ collectionId: 'items' }],
        orderBy: [{ field: { fieldPath: 'at' } }, { field: { fieldPath: '__name__' } }],
        ...(cur && { startAt: { values: [{ timestampValue: cur.at }, { referenceValue: cur.name }], before: false } }),
        limit: PAGE,
      },
    });
    const docs = rows.filter((r) => r.document).map((r) => r.document);
    for (const d of docs) {
      const f = d.fields;
      const c = { store: f.store.stringValue, id: f.id.stringValue, rev: +f.rev.integerValue, deleted: !!f.deleted.booleanValue };
      if (!SYNCED.includes(c.store)) continue; // from a newer version of the app
      if (c.store === 'profiles') cloudProfiles.add(c.id);
      const local = await db.get(c.store, c.id);
      let rec = null;
      if (!c.deleted && !(local?.rev >= c.rev)) {
        const n = +f.n.integerValue;
        const names = Array.from({ length: n - 1 }, (_, i) => `${d.name}/parts/${i + 1}`);
        const rest = await batchGet(names);
        if (rest.size !== names.length) throw new CloudError('other', 'Part of a workout is missing from the online backup');
        rec = await decode(f.enc.stringValue, [f.data.bytesValue, ...names.map((x) => rest.get(x).data.bytesValue)]);
      }
      if (mine !== session) return changed;
      if (await apply(c, rec)) changed++;
    }
    if (docs.length) {
      const last = docs[docs.length - 1];
      await saveState({ cursor: { at: last.fields.at.timestampValue, name: last.name } });
    }
    if (docs.length < PAGE) break;
  }
  if (first && cloudProfiles.size) changed += await dropUnusedStarters(cloudProfiles);
  return changed;
}

async function apply(c, rec) {
  const key = outboxKey(c.store, c.id);
  let wrote = false;
  await tx([c.store, 'outbox'], 'readwrite', (t) => {
    const s = t.objectStore(c.store), box = t.objectStore('outbox');
    const pending = box.get(key), local = s.get(c.id);
    local.onsuccess = () => {
      const rev = Math.max(local.result?.rev || 0, pending.result?.rev || 0);
      if (rev > c.rev) return; // ours is newer and is waiting in the outbox
      if (pending.result) box.delete(key);
      if (rev === c.rev) return; // same thing
      if (c.deleted) { if (local.result) { s.delete(c.id); wrote = true; } } else if (rec) { s.put(rec); wrote = true; }
    };
  });
  return wrote;
}

// A fresh install starts with example workouts. If the backup already has that person, they don't need them again.
async function dropUnusedStarters(profiles) {
  const waiting = new Set((await db.all('outbox')).map((o) => o.key));
  const extra = (await db.all('workouts')).filter((w) => w.rev === 1 && profiles.has(w.profile) && waiting.has(outboxKey('workouts', w.id)));
  await tx(['workouts', 'outbox'], 'readwrite', (t) => {
    for (const w of extra) { t.objectStore('workouts').delete(w.id); t.objectStore('outbox').delete(outboxKey('workouts', w.id)); }
  });
  return extra.length;
}

// ---------------- Upload ----------------

async function writesFor(o) {
  const name = docName(o.key);
  const fields = { store: { stringValue: o.store }, id: { stringValue: o.id }, rev: { integerValue: String(o.rev) }, deleted: { booleanValue: !!o.deleted } };
  const extra = [];
  if (o.deleted) {
    const old = (await batchGet([name], ['n'])).get(name);
    for (let i = 1; i < +(old?.n?.integerValue || 0); i++) extra.push({ delete: `${name}/parts/${i}` });
  } else {
    const rec = await db.get(o.store, o.id);
    if (!rec) return null; // the record vanished without being deleted in the app, so leave the backup alone
    fields.rev.integerValue = String(rec.rev);
    const { enc, parts } = await encode(rec);
    Object.assign(fields, { enc: { stringValue: enc }, n: { integerValue: String(parts.length) }, data: { bytesValue: parts[0] } });
    parts.slice(1).forEach((p, i) => extra.push({ update: { name: `${name}/parts/${i + 1}`, fields: { data: { bytesValue: p } } } }));
  }
  return [{ update: { name, fields }, updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }] }, ...extra];
}

// Forget uploaded changes, unless the record changed again in the meantime.
const settle = (items) => tx('outbox', 'readwrite', (t) => {
  const box = t.objectStore('outbox');
  for (const o of items) {
    const r = box.get(o.key);
    r.onsuccess = () => { if (r.result?.rev === o.rev) box.delete(o.key); };
  }
});

async function push(mine) {
  let failed = null;
  const send = async (group) => {
    if (!group.length || mine !== session) return;
    try {
      await firestore(':commit', { writes: group.flatMap((g) => g.writes) });
      await settle(group.map((g) => g.o));
    } catch (e) {
      // One bad record shouldn't hold up the others.
      if (e.status !== 400) throw e;
      if (group.length > 1) { for (const g of group) await send([g]); } else failed = e;
    }
  };
  let group = [], size = 0;
  for (const o of await db.all('outbox')) {
    const writes = await writesFor(o);
    if (!writes) { await settle([o]); continue; }
    const len = JSON.stringify(writes).length;
    if (group.length && (group.length >= BATCH || size + len > BATCH_CHARS)) { await send(group); group = []; size = 0; }
    group.push({ o, writes });
    size += len;
  }
  await send(group);
  if (failed) throw failed;
}

// ---------------- Sync ----------------

let running = null, again = false, timer = null, retry = 0;

export function syncNow() {
  if (!CLOUD || !state?.refreshToken) return Promise.resolve();
  clearTimeout(timer);
  if (running) { again = true; return running; }
  running = run().finally(() => {
    running = null;
    if (again) { again = false; syncSoon(1000); }
  });
  return running;
}

export function syncSoon(ms = 4000) {
  status();
  if (!CLOUD || !state?.refreshToken) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, ms);
}

async function run() {
  if (cloud.isPaused()) { timer = setTimeout(syncNow, 30000); return; }
  const mine = session;
  await status({ busy: true });
  try {
    if (!state.enrolled) await enrol();
    const changed = await pull(mine);
    if (changed) await cloud.onPulled?.();
    await push(mine);
    if (mine === session) await saveState({ lastBackup: Date.now() });
    retry = 0;
    await status({ busy: false, error: null });
  } catch (e) {
    if (!(e instanceof CloudError)) console.warn('Backup failed', e);
    const error = { kind: e.kind || 'other', message: e.message };
    await status({ busy: false, error: mine === session ? error : null });
    if (error.kind !== 'signin') {
      retry = Math.min(retry + 1, 6);
      timer = setTimeout(syncNow, 10000 * 2 ** (retry - 1)); // 10 s up to about 5 min
    }
  }
}

// First sync with this login: queue everything on the iPad. The download then removes what's already backed up.
async function enrol() {
  const all = await Promise.all(SYNCED.map((s) => db.all(s)));
  await tx('outbox', 'readwrite', (t) => {
    const box = t.objectStore('outbox');
    SYNCED.forEach((store, i) => all[i].forEach((r) => box.put({ key: outboxKey(store, r.id), store, id: r.id, rev: r.rev, deleted: false })));
  });
  await saveState({ enrolled: true });
}

// ---------------- Signing in ----------------

const SIGNIN_ERRORS = [
  [/INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/, 'That email and password don\'t match.'],
  [/INVALID_EMAIL/, 'Check the email address.'],
  [/MISSING_PASSWORD/, 'Enter the password.'],
  [/TOO_MANY_ATTEMPTS/, 'Too many tries. Wait a few minutes, then try again.'],
  [/USER_DISABLED/, 'This login is turned off in Firebase.'],
  [/OPERATION_NOT_ALLOWED|CONFIGURATION_NOT_FOUND/, 'Email sign-in isn\'t turned on in Firebase yet.'],
];
const friendly = (e) => new CloudError(e.kind, SIGNIN_ERRORS.find(([re]) => re.test(e.message))?.[1] || e.message, e.status);

export async function signIn(email, password) {
  let r;
  try { r = await postJson(`${AUTH}/accounts:signInWithPassword?key=${CLOUD.apiKey}`, { email, password, returnSecureToken: true }); } catch (e) { throw friendly(e); }
  session++;
  if (running) await running;
  token = { value: r.idToken, expires: Date.now() + r.expiresIn * 1000 };
  const same = state?.uid === r.localId;
  await saveState({ uid: r.localId, email: r.email, refreshToken: r.refreshToken, ...(same ? {} : { cursor: null, enrolled: false, lastBackup: null }) });
  retry = 0;
  await syncNow();
}

export async function resetPassword(email) {
  try { await postJson(`${AUTH}/accounts:sendOobCode?key=${CLOUD.apiKey}`, { requestType: 'PASSWORD_RESET', email }); } catch (e) {
    if (!/EMAIL_NOT_FOUND/.test(e.message)) throw friendly(e);
  }
}

// Stop backing up on this iPad. Both copies stay as they are.
export async function signOut() {
  session++;
  clearTimeout(timer);
  if (running) await running;
  clearTimeout(timer);
  token = null; state = null;
  await db.kvDel('cloud');
  await status({ email: null, lastBackup: null, error: null, busy: false });
}

export async function startCloud() {
  state = (await db.kvGet('cloud')) || null;
  cloud.email = state?.email || null;
  cloud.lastBackup = state?.lastBackup || null;
  db.onChange = () => syncSoon();
  addEventListener('online', () => syncNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  await status();
  syncNow();
}
