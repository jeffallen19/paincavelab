// IndexedDB storage: profiles, workouts, runs, and a key/value store for device state and the in-progress run.
//
// Profiles, workouts and runs are "synced" stores. Every change to one stamps a `rev` and leaves a note in the
// `outbox` in the same transaction, so the online backup (cloud.js) can't miss a change, even after a crash.

const DB_NAME = 'paincave-lab';
const DB_VERSION = 2;
export const SYNCED = ['profiles', 'workouts', 'runs'];
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      const store = (name, opts) => (d.objectStoreNames.contains(name) ? req.transaction.objectStore(name) : d.createObjectStore(name, opts));
      for (const name of ['workouts', 'runs']) {
        const s = store(name, { keyPath: 'id' });
        if (!s.indexNames.contains('profile')) s.createIndex('profile', 'profile');
      }
      store('kv');
      store('profiles', { keyPath: 'id' });
      store('outbox', { keyPath: 'key' });
    };
    req.onblocked = () => dispatchEvent(new Event('db-blocked'));
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbp = null; };
      resolve(d);
    };
    req.onerror = () => { dbp = null; reject(req.error); };
  });
  return dbp;
}

// Run `fn(transaction)`. Resolves once everything is on disk, with the result of the request `fn` returned (if any).
export async function tx(stores, mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    const r = fn(t);
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const outboxKey = (store, id) => `${store}/${id}`;

// Change one record atomically: `fn` gets the current record and returns the new one, or null to delete it.
async function change(store, id, fn) {
  if (!SYNCED.includes(store)) throw new Error(`${store} isn't a synced store`);
  const key = outboxKey(store, id);
  await tx([store, 'outbox'], 'readwrite', (t) => {
    const s = t.objectStore(store), box = t.objectStore('outbox');
    const pending = box.get(key), cur = s.get(id); // requests finish in order, so both are ready in the last one's handler
    cur.onsuccess = () => {
      const next = fn(cur.result);
      if (next === undefined) return;
      const rev = Math.max(Date.now(), (cur.result?.rev || 0) + 1, (pending.result?.rev || 0) + 1);
      if (next === null) s.delete(id);
      else {
        const rec = { ...next, id, rev };
        if (store !== 'profiles' && !rec.profile) rec.profile = db.profile;
        s.put(rec);
      }
      box.put({ key, store, id, rev, deleted: next === null });
    };
  });
  db.onChange?.();
}

export const db = {
  profile: null, // id of the profile in use
  onChange: null, // called after a synced record changes
  all: (store) => tx(store, 'readonly', (t) => t.objectStore(store).getAll()),
  // Only the current profile's workouts or runs.
  mine: (store) => tx(store, 'readonly', (t) => t.objectStore(store).index('profile').getAll(db.profile)),
  get: (store, id) => tx(store, 'readonly', (t) => t.objectStore(store).get(id)),
  put: (store, value) => change(store, value.id, () => value),
  update: change,
  del: (store, id) => change(store, id, () => null),
  kvGet: (key) => tx('kv', 'readonly', (t) => t.objectStore('kv').get(key)),
  kvSet: (key, value) => tx('kv', 'readwrite', (t) => { t.objectStore('kv').put(value, key); }),
  kvDel: (key) => tx('kv', 'readwrite', (t) => { t.objectStore('kv').delete(key); }),
};

export const DEFAULT_SETTINGS = {
  units: 'imperial',
  // Heart rate zones: each zone starts at `min` bpm. Edit in Settings.
  hrZones: [
    { name: 'Z1 Recovery', min: 0, color: '#8a9bb0' },
    { name: 'Z2 Endurance', min: 125, color: '#3fa7f5' },
    { name: 'Z3 Tempo', min: 145, color: '#4cd07d' },
    { name: 'Z4 Threshold', min: 160, color: '#f5b83f' },
    { name: 'Z5 VO2', min: 172, color: '#f5503f' },
  ],
  maxHr: 190,
  voice: true,
  beeps: true,
  weightKg: null,
  ftp: null, // watts
  sport: 'run', // which side of the app is showing: 'run' | 'bike'
  // Rough paces (sec per mile) used only to estimate how long distance steps take, for the timeline.
  estPace: { warmup: 600, easy: 570, recovery: 660, steady: 480, tempo: 450, fast: 390, stride: 360, cooldown: 600 },
};

export function fillSettings(s = {}) {
  return { ...structuredClone(DEFAULT_SETTINGS), ...s, estPace: { ...DEFAULT_SETTINGS.estPace, ...(s.estPace || {}) } };
}
// Settings belong to the current profile and are stored inside its record.
export const saveSettings = (s) => db.update('profiles', db.profile, (p) => (p ? { ...p, settings: s } : undefined));
