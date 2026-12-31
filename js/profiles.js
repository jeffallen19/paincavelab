// Profiles: one per person, each with their own settings, workouts and history.

import { db, tx, SYNCED, outboxKey, fillSettings } from './db.js?v=0.6.0';
import { exampleWorkout, exampleBikeWorkouts } from './workout.js?v=0.6.0';
import { uid } from './util.js?v=0.6.0';

const COLORS = ['#3fa7f5', '#ef4b5f', '#4cd07d', '#f5b83f', '#b48cf2', '#5fd6d0'];

// Rev 1 marks starter content nobody has touched yet: anything from the online backup wins over it.
const STARTER_REV = 1;

export const listProfiles = async () => (await db.all('profiles')).sort((a, b) => a.order - b.order);

function newProfile(id, name, order, settings) {
  return { id, name, order, color: COLORS[order % COLORS.length], created: Date.now(), settings: fillSettings(settings) };
}

function starterWorkouts(pid) {
  return [exampleWorkout(), ...exampleBikeWorkouts()].map((w, i) => ({ ...w, id: `starter${i}-${pid}`, profile: pid, rev: STARTER_REV }));
}

// Is there data from before the app had profiles?
export async function hasLegacyData() {
  const [old, workouts, runs, active] = await Promise.all([
    db.kvGet('settings'), db.all('workouts'), db.all('runs'), db.kvGet('activeRun')]);
  return !!old || workouts.length > 0 || runs.length > 0 || !!active;
}

// First launch: create the profiles. Everything saved before profiles existed goes to the first one.
// It's a single transaction, so it either all happens or nothing changes.
export async function createFirstProfiles(names) {
  const legacy = await hasLegacyData();
  const [old, robo, seeded, seededBike] = await Promise.all(['settings', 'robo', 'seeded', 'seededBike'].map((k) => db.kvGet(k)));
  const { sim, ...settings } = old || {};
  if (robo) settings.robo = robo;
  const profiles = names.map((name, i) => ({
    ...newProfile(`p${i + 1}`, name, i, i === 0 ? settings : { units: settings.units || 'imperial' }),
    rev: legacy ? Date.now() : STARTER_REV,
  }));
  await tx([...SYNCED, 'kv', 'outbox'], 'readwrite', (t) => {
    const box = t.objectStore('outbox');
    const put = (store, rec) => {
      t.objectStore(store).put(rec);
      box.put({ key: outboxKey(store, rec.id), store, id: rec.id, rev: rec.rev, deleted: false });
    };
    profiles.forEach((p, i) => {
      put('profiles', p);
      const starters = starterWorkouts(p.id);
      // The first profile keeps what it has, and only gets the examples it was never given.
      const add = i > 0 || !legacy ? starters : starters.filter((w) => (w.sport === 'bike' ? !seededBike : !seeded));
      add.forEach((w) => put('workouts', w));
    });
    for (const store of ['workouts', 'runs']) {
      const cur = t.objectStore(store).openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return;
        if (!c.value.profile) put(store, { ...c.value, profile: 'p1', rev: Math.max(2, c.value.updated || c.value.endedAt || c.value.startedAt || Date.now()) });
        c.continue();
      };
    }
    const kv = t.objectStore('kv');
    if (sim) kv.put(true, 'sim');
    const active = kv.get('activeRun');
    active.onsuccess = () => { if (active.result) kv.put({ ...active.result, profile: 'p1' }, 'activeRun'); };
  });
  db.onChange?.();
}

export async function addProfile(name) {
  const all = await listProfiles();
  const units = all.find((p) => p.id === db.profile)?.settings.units || 'imperial';
  const order = Math.max(-1, ...all.map((p) => p.order)) + 1;
  const p = newProfile(uid(), name, order, { units });
  for (const w of starterWorkouts(p.id)) await db.put('workouts', w);
  await db.put('profiles', p);
  return p;
}

export const renameProfile = (id, name) => db.update('profiles', id, (p) => (p ? { ...p, name } : undefined));
