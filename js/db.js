// IndexedDB storage: workouts, runs, and a key/value store for settings and the in-progress run.

const DB_NAME = 'paincave-lab';
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('workouts')) db.createObjectStore('workouts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('runs')) db.createObjectStore('runs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => (result = r.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const db = {
  all: (store) => tx(store, 'readonly', (s) => s.getAll()),
  get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
  put: (store, value, key) => tx(store, 'readwrite', (s) => (key === undefined ? s.put(value) : s.put(value, key))),
  del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
  kvGet: (key) => tx('kv', 'readonly', (s) => s.get(key)),
  kvSet: (key, value) => tx('kv', 'readwrite', (s) => s.put(value, key)),
  kvDel: (key) => tx('kv', 'readwrite', (s) => s.delete(key)),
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

export async function loadSettings() {
  const s = (await db.kvGet('settings')) || {};
  return { ...structuredClone(DEFAULT_SETTINGS), ...s, estPace: { ...DEFAULT_SETTINGS.estPace, ...(s.estPace || {}) } };
}
export const saveSettings = (s) => db.kvSet('settings', s);
