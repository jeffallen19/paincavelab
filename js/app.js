// PainCave Lab: app shell, router and views.

import { db, saveSettings, fillSettings } from './db.js?v=0.7.1';
import { listProfiles, createFirstProfiles, hasLegacyData, addProfile, renameProfile } from './profiles.js?v=0.7.1';
import { cloud, startCloud, syncNow, signIn, signOut, resetPassword } from './cloud.js?v=0.7.1';
import { Treadmill, Trainer, HeartRate, SimTreadmill, SimTrainer, SimHeartRate, bleSupported, bleLog, errText, isCancel } from './ble.js?v=0.7.1';
import {
  STEP_TYPES, typeInfo, newStep, newRepeat, newStrides, newWorkout, freeRunWorkout,
  isRange, collectRanges, flatten, estDuration, summarize, describeNode, validateWorkout, trimNum,
  BIKE_STEP_TYPES, sportOf, newBikeStep, newBikeRepeat, newBikeWorkout, freeRideWorkout,
} from './workout.js?v=0.7.1';
import { Engine } from './engine.js?v=0.7.1';
import { BikeEngine } from './bikeengine.js?v=0.7.1';
import { toWatts, fromWatts, profileNeeds, profileSvg, rideSummaryText } from './bike.js?v=0.7.1';
import { profileFields, bindProfile, viewRobo, viewRide, viewRideDetail, rideStatTiles } from './ride.js?v=0.7.1';
import { TrailEngine, trailWorkout } from './trail.js?v=0.7.1';
import { trailCard, viewTrailStart, viewTrailRun } from './trailview.js?v=0.7.1';
import { readTrack } from './trackfile.js?v=0.7.1';
import { unlockAudio, keepAwake } from './audio.js?v=0.7.1';
import { drawHr, zoneOf } from './charts.js?v=0.7.1';
import { encodeRun } from './fit.js?v=0.7.1';
import {
  esc, fmtTime, parseTime, fmtDist, distNum, distUnit, fmtPace, paceUnit, fmtSpeed, speedUnit, fmtElev,
  fmtAmount, fmtDate, download, uid, M_PER_MI, APP_VERSION,
} from './util.js?v=0.7.1';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const view = $('#view');

const app = {
  settings: null, // the current profile's settings
  profile: null,
  sim: false,
  tm: null, // treadmill
  bike: null, // trainer
  hr: null,
  engine: null,
  cleanup: [],
};
window.__app = app; // handy for debugging

// ---------------- boot ----------------

async function boot() {
  $('.brand').insertAdjacentHTML('beforeend', ` <small class="ver">v${APP_VERSION}</small>`);
  window.addEventListener('db-blocked', () => modal('<h2>Close other tabs</h2><p>PainCave Lab is open in another tab with an older version. Close that tab, then reopen the app.</p>'));
  app.settings = fillSettings();
  app.sim = !!(await db.kvGet('sim')) || new URLSearchParams(location.search).has('sim');
  makeDevices();
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear our data

  cloud.isPaused = () => !!app.engine && app.engine.state !== 'finished';
  cloud.onStatus = renderBackup;
  cloud.onPulled = onPulled;
  await startCloud();
  setInterval(renderBackup, 30000);

  window.addEventListener('hashchange', route);
  $$('.pill').forEach((b) => b.addEventListener('click', () => connectDevice(b.dataset.dev)));
  $('#who').onclick = () => { if (!app.engine) viewWho(); };

  if (!(await listProfiles()).length) return viewWelcome();
  await enter();
}

// ---------------- Profiles ----------------

const initial = (p) => esc((p.name.trim()[0] || '?').toUpperCase());

async function useProfile(p) {
  db.profile = p.id;
  app.profile = p;
  app.settings = fillSettings(p.settings);
  document.body.dataset.sport = app.settings.sport;
  document.body.classList.remove('locked');
  renderWho();
  if (['', '#/workouts'].includes(location.hash)) await route();
  else location.hash = '#/workouts'; // triggers route()
}

function renderWho() {
  const p = app.profile;
  $('#who').innerHTML = p ? `<i style="background:${p.color}">${initial(p)}</i><span>${esc(p.name)}</span>` : '';
}

// Records arrived from the online backup.
async function onPulled() {
  if (!app.profile) return;
  const p = (await listProfiles()).find((x) => x.id === app.profile.id);
  if (!p) return;
  app.profile = p;
  Object.assign(app.settings, fillSettings(p.settings));
  renderWho();
  const name = location.hash.split('/')[1] || 'workouts';
  if (!document.body.classList.contains('locked') && !app.engine && $('#modal').hidden && ['workouts', 'history'].includes(name)) await route();
}

// A full page without the top bar, for choosing a profile.
function lockedPage(html) {
  app.cleanup.forEach((f) => f());
  app.cleanup = [];
  document.body.classList.add('locked');
  view.innerHTML = `<div class="page who">${html}</div>`;
  renderBackup();
}

async function viewWho() {
  const all = await listProfiles();
  if (all.length === 1 && !app.profile) return useProfile(all[0]);
  lockedPage(`<h1>Who's training?</h1>
    <div class="people">${all.map((p) => `<button class="person" data-id="${p.id}"><i style="background:${p.color}">${initial(p)}</i><span>${esc(p.name)}</span></button>`).join('')}</div>
    <p class="muted small" data-backup></p>`);
  $$('.person').forEach((b) => (b.onclick = async () => useProfile((await listProfiles()).find((p) => p.id === b.dataset.id))));
}

// First launch, or the first launch since profiles were added.
async function viewWelcome() {
  const legacy = await hasLegacyData();
  lockedPage(`<h1>Who's training here?</h1>
    <p class="muted">${legacy ? 'Everything you\'ve saved so far, including your workouts, history and FTP, goes into the first profile. The second one starts fresh.' : 'Each person gets their own workouts, history, FTP, weight and heart rate zones.'}</p>
    <form id="names">
      <label class="field">${legacy ? 'Whose workouts are already here?' : 'First person'} <input id="n1" maxlength="20" autocomplete="off" placeholder="Name"></label>
      <label class="field">Second person <input id="n2" maxlength="20" autocomplete="off" placeholder="Name (optional)"></label>
      <button class="btn" type="submit">Continue</button>
    </form>
    ${!legacy && cloud.configured ? `<div class="restore-box"><h2>Used the app before?</h2>
      <p class="muted small">Sign in to bring back your profiles, workouts and history from the online backup.</p>
      <button class="btn ghost" id="cloudrestore">Restore from online backup</button></div>` : ''}`);
  $('#names').onsubmit = async (e) => {
    e.preventDefault();
    const names = [$('#n1').value.trim(), $('#n2').value.trim()].filter(Boolean);
    if (!$('#n1').value.trim()) return toast('Enter a name for the first person');
    const btn = $('#names button');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      if (!(await listProfiles()).length) await createFirstProfiles(names);
      await enter();
    } catch (err) { btn.disabled = false; toast('Couldn\'t set up profiles: ' + (err?.message || err)); }
  };
  if ($('#cloudrestore')) $('#cloudrestore').onclick = () => signInBox(async () => {
    if ((await listProfiles()).length) { toast('Everything is back'); return enter(); }
    toast(cloud.error ? cloud.error.message : 'There\'s no backup for this login yet. Enter your names to start.');
  });
}

// Into the app, by way of any workout that was interrupted.
async function enter() {
  const active = await db.kvGet('activeRun');
  if (!active) return viewWho();
  const all = await listProfiles();
  await useProfile(all.find((p) => p.id === active.profile) || all[0]);
  offerRecovery(active);
}

// ---------------- Online backup ----------------

function ago(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

function backupStatus() {
  const c = cloud;
  if (!c.configured) return ['off', 'Online backup isn\'t set up yet'];
  if (!c.email) return ['warn', 'Not backed up online. Sign in from Settings.'];
  const n = c.pending === 1 ? '1 change' : `${c.pending} changes`;
  if (c.error?.kind === 'signin') return ['bad', 'Not backing up. Sign in again from Settings.'];
  if (c.error?.kind === 'offline') return ['warn', c.pending ? `Offline. ${n} will back up when you're connected.` : `Offline. Backed up ${ago(c.lastBackup)}`];
  if (c.error) return ['bad', `Backup problem: ${c.error.message}`];
  if (c.busy) return ['ok', 'Backing up…'];
  if (c.pending) return ['warn', `${n} waiting to back up`];
  return c.lastBackup ? ['ok', `Backed up ${ago(c.lastBackup)}`] : ['warn', 'Not backed up yet'];
}
function renderBackup() {
  const [kind, text] = backupStatus();
  $$('[data-backup]').forEach((el) => { el.dataset.kind = kind; el.textContent = text; });
  $('#who').dataset.kind = kind;
}

function signInBox(onDone) {
  const { el, close } = modal(`<h2>Sign in to the online backup</h2>
    <p class="muted small">Use the household login you created in Firebase. You both share it, and you only sign in once on this iPad.</p>
    <form id="signin">
      <label class="field wide">Email <input id="si-email" type="email" autocomplete="username" autocapitalize="off" value="${esc(cloud.email || '')}"></label>
      <label class="field wide">Password <input id="si-pw" type="password" autocomplete="current-password"></label>
      <div class="err" id="si-err"></div>
      <div class="row end"><button type="button" class="btn ghost" id="si-reset">Forgot password</button><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit" id="si-go">Sign in</button></div>
    </form>`);
  const err = $('#si-err', el), go = $('#si-go', el);
  $('#signin', el).onsubmit = async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    go.disabled = true;
    go.textContent = 'Signing in…';
    err.textContent = '';
    try {
      await signIn($('#si-email', el).value.trim(), $('#si-pw', el).value);
      if (el.isConnected) close();
      await onDone?.();
    } catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = 'Sign in'; }
  };
  $('#si-reset', el).onclick = async () => {
    const email = $('#si-email', el).value.trim();
    if (!email) { err.textContent = 'Enter your email first.'; return; }
    try { await resetPassword(email); err.textContent = 'If that login exists, an email with a reset link is on its way.'; } catch (x) { err.textContent = x.message; }
  };
}

const DEVICES = { tm: 'Treadmill', bike: 'Trainer', hr: 'Heart rate' };

function makeDevices() {
  app.tm?.disconnect?.();
  app.bike?.disconnect?.();
  app.hr?.disconnect?.();
  if (app.sim) {
    app.tm = new SimTreadmill();
    app.bike = new SimTrainer();
    app.hr = new SimHeartRate(app.tm, app.bike);
  } else {
    app.tm = new Treadmill();
    app.bike = new Trainer();
    app.hr = new HeartRate();
  }
  for (const key of Object.keys(DEVICES)) {
    const dev = app[key];
    dev.on('status', () => updatePills());
    if (key === 'bike') {
      dev.on('status', (st) => { if (st === 'connected' && !dev.mode) toast(dev.lastError); });
      dev.on('target', (t, ok) => { if (!ok) toast(dev.lastError || 'Target change failed'); });
    }
    if (key === 'tm') dev.on('incline', (p, ok) => { if (!ok) toast(dev.lastError || 'Incline change failed'); });
  }
  updatePills();
}

function updatePills() {
  for (const [key, label] of Object.entries(DEVICES)) {
    const dev = app[key];
    $$(`[data-dev="${key}"]`).forEach((p) => {
      p.dataset.status = dev.status;
      $('.lbl', p).textContent = dev.status === 'connected' ? dev.name : dev.status === 'disconnected' ? `Connect ${label.toLowerCase()}` : `${label}: ${dev.status}…`;
    });
  }
}

async function connectDevice(key) {
  const dev = app[key];
  if (dev.status === 'connected' || dev.status === 'connecting') {
    if (dev.status === 'connected' && !app.engine && (await confirmBox(`Disconnect ${dev.name}?`, 'Disconnect'))) dev.disconnect();
    return;
  }
  if (!app.sim && !bleSupported()) {
    modal(`<h2>Bluetooth isn't available in this browser</h2>
      <p>Safari on iPad doesn't support Web Bluetooth. Open this page in <b>Bluefy</b> (free on the App Store), or turn on the simulator in Settings to try the app.</p>
      <div class="row end"><button class="btn" data-close>OK</button></div>`);
    return;
  }
  try {
    await dev.pick();
  } catch (e) {
    dev.setStatus?.('disconnected');
    updatePills();
    if (isCancel(e.original || e)) return;
    showBleError({ tm: 'treadmill', bike: 'trainer', hr: 'heart rate strap' }[key], e);
  }
}

function showBleError(what, e) {
  const tips = what === 'treadmill'
    ? `<li>Close Zwift, the Wahoo app and any other app that might be connected to the KICKR RUN, then try again. The treadmill may only allow one app to control it.</li>
       <li>If the device list was empty, wake the treadmill (press a button or start the belt) and make sure Bluetooth is on in iPad Settings and allowed for Bluefy.</li>
       <li>If it still fails, turn the treadmill off and on, then try once more.</li>`
    : what === 'trainer'
    ? `<li>Give the pedals a few turns so the KICKR CORE wakes up. Its LEDs should be lit.</li>
       <li>Close Zwift, the Wahoo app and any bike computer that might be connected to it, then try again.</li>
       <li>If it still fails, unplug the trainer for a few seconds and plug it back in.</li>`
    : `<li>Wet the strap and put it on so it wakes up.</li><li>Close other apps that might be connected to it.</li>`;
  modal(`<h2>Couldn't connect the ${what}</h2>
    <p class="err">${esc('original' in e ? e.message : errText(e))}</p>
    <ul class="small">${tips}</ul>
    <details><summary class="small">Bluetooth log</summary><pre class="log">${esc(bleLog.slice(-25).join('\n'))}</pre></details>
    <div class="row end"><button class="btn ghost" id="copylog">Copy log</button><button class="btn" data-close>OK</button></div>`);
  $('#copylog').onclick = () => copyLog();
}

async function copyLog() {
  const text = [`PainCave Lab v${APP_VERSION}`, navigator.userAgent, ...bleLog].join('\n');
  try { await navigator.clipboard.writeText(text); toast('Log copied'); } catch { toast('Couldn\'t copy. Take a screenshot instead.'); }
}

// ---------------- router ----------------

async function route() {
  if (!app.profile) return; // still choosing who's training
  document.body.classList.remove('locked');
  app.cleanup.forEach((f) => f());
  app.cleanup = [];
  const [, name = 'workouts', arg] = location.hash.split('/');
  if (app.engine && app.engine.state !== 'finished' && name !== 'run') {
    location.hash = '#/run';
    return;
  }
  document.body.classList.toggle('running', name === 'run');
  $$('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === name || (['edit', 'robo'].includes(name) && a.dataset.nav === 'workouts')));
  const views = { workouts: viewWorkouts, edit: viewEdit, start: viewStart, run: viewRun, history: viewHistory, run_detail: viewRunDetail, settings: viewSettings, robo: () => viewRobo(ui) };
  const fn = name === 'history' && arg ? viewRunDetail : views[name] || viewWorkouts;
  window.scrollTo(0, 0);
  await fn(arg);
}

// ---------------- UI helpers ----------------

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function modal(html, { onClose } = {}) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.hidden = false;
  const close = () => { m.hidden = true; m.innerHTML = ''; onClose?.(); };
  $$('[data-close]', m).forEach((b) => b.addEventListener('click', close));
  return { el: m.firstElementChild, close }; // the sheet is new each time, so listeners don't pile up
}

function confirmBox(text, okLabel = 'OK', danger = true) {
  return new Promise((resolve) => {
    const { el, close } = modal(`<p class="big">${esc(text)}</p>
      <div class="row end"><button class="btn ghost" data-no>Cancel</button><button class="btn ${danger ? 'danger' : ''}" data-yes>${esc(okLabel)}</button></div>`);
    $('[data-no]', el).onclick = () => { close(); resolve(false); };
    $('[data-yes]', el).onclick = () => { close(); resolve(true); };
  });
}

// Which side of the app is showing. Decides the workout list and which machine the top bar connects.
async function setSport(sport) {
  document.body.dataset.sport = sport;
  if (app.settings.sport === sport) return;
  app.settings.sport = sport;
  await saveSettings(app.settings);
}

const machinePill = (sport) => (sport === 'bike' ? 'bike' : 'tm');
const devicePills = (sport) => `<div class="row devices-big">
  ${[machinePill(sport), 'hr'].map((k) => `<button class="pill big" data-dev="${k}"><span class="dot"></span><span class="lbl">${DEVICES[k]}</span></button>`).join('')}
</div>`;
function bindPills(scope) {
  updatePills();
  $$(`${scope} .pill`).forEach((b) => b.addEventListener('click', () => connectDevice(b.dataset.dev)));
}

const engineFor = (w) => (sportOf(w) === 'bike' ? BikeEngine : w.trail ? TrailEngine : Engine);

// Start a workout on the right machine.
async function launch(w, steps) {
  const bike = sportOf(w) === 'bike';
  const dev = bike ? app.bike : app.tm;
  if (bike) {
    const need = profileNeeds(steps);
    if (need.ftp && !app.settings.ftp) return toast('Enter your FTP first. This workout sets power from it.');
    if (need.weight && !app.settings.weightKg) return toast('Enter your weight first. This workout sets power from it.');
  }
  if (dev.status !== 'connected' && !(await confirmBox(bike
    ? 'The trainer isn\'t connected, so the app can\'t set or read power. Start anyway?'
    : 'The treadmill isn\'t connected, so the app can\'t set incline or read speed. Start anyway?', 'Start anyway', false))) return;
  unlockAudio();
  app.engine = new (engineFor(w))({ workout: w, steps, tm: dev, hr: app.hr, settings: app.settings });
  app.engine.start();
  location.hash = '#/run';
}

const typeOptions = (sel) => (BIKE_STEP_TYPES.some((t) => t.id === sel) ? BIKE_STEP_TYPES : STEP_TYPES).map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${t.name}</option>`).join('');

// ---------------- Workouts list ----------------

async function viewWorkouts() {
  const s = app.settings;
  const sport = s.sport;
  const bike = sport === 'bike';
  const list = (await db.mine('workouts')).filter((w) => sportOf(w) === sport).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  view.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div class="row"><h1>Workouts</h1>
          <div class="seg big" id="sport"><button data-v="run" class="${bike ? '' : 'on'}">Run</button><button data-v="bike" class="${bike ? 'on' : ''}">Bike</button></div></div>
        <div class="row">
          ${bike ? '<button class="btn ghost" id="robo">Robo bike</button>' : ''}
          ${bike ? '' : '<label class="btn ghost" id="trail">+ Trail run<input type="file" hidden></label>'}
          <button class="btn ghost" id="free">Free ${bike ? 'ride' : 'run'}</button>
          <button class="btn" id="new">+ New workout</button>
        </div>
      </div>
      ${list.length ? '' : '<p class="muted">No workouts yet. Tap “New workout” to build one.</p>'}
      <div class="cards">
        ${list.map((w) => {
          if (w.trail) return trailCard(w, s);
          const steps = flatten(w);
          const est = summarize(steps, s);
          const estText = bike ? rideSummaryText(steps, s) : `≈ ${fmtTime(est.sec)} · ${fmtDist(est.m, s, 1)}`;
          return `<div class="card wcard" data-id="${w.id}">
            <div class="wcard-main" data-act="edit">
              <h3>${esc(w.name)}</h3>
              ${miniTimeline(w)}
              <p class="muted small">${esc(w.blocks.map(describeNode).join(' → '))}</p>
              <p class="small">${estText}${collectRanges(w.blocks).length ? ' (shortest options)' : ''}</p>
            </div>
            <div class="wcard-actions">
              <button class="btn" data-act="start">Start</button>
              <button class="btn ghost" data-act="edit">Edit</button>
              <button class="btn ghost" data-act="dup">Duplicate</button>
              <button class="btn ghost danger-text" data-act="del">Delete</button>
            </div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
  $('#new').onclick = async () => {
    const w = bike ? newBikeWorkout() : newWorkout();
    await db.put('workouts', w);
    location.hash = `#/edit/${w.id}`;
  };
  $('#free').onclick = () => (location.hash = bike ? '#/start/free-ride' : '#/start/free-run');
  if (!bike) {
    // No file type filter: iPadOS greys out .fit files if there is one.
    $('#trail input').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importTrail(f); };
  }
  if (bike) $('#robo').onclick = () => (location.hash = '#/robo');
  $$('#sport button').forEach((b) => (b.onclick = async () => { await setSport(b.dataset.v); viewWorkouts(); }));
  $$('.wcard').forEach((card) => {
    const id = card.dataset.id;
    card.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      const w = list.find((x) => x.id === id);
      if (act === 'start') location.hash = `#/start/${id}`;
      if (act === 'edit') location.hash = `#/edit/${id}`;
      if (act === 'dup') {
        const copy = reId(structuredClone(w));
        copy.name = w.name + ' (copy)';
        copy.created = copy.updated = Date.now();
        await db.put('workouts', copy);
        viewWorkouts();
      }
      if (act === 'del' && (await confirmBox(`Delete “${w.name}”?`, 'Delete'))) {
        await db.del('workouts', id);
        viewWorkouts();
      }
    });
  });
}

async function importTrail(file) {
  try {
    const w = trailWorkout(await readTrack(file));
    const same = (await db.mine('workouts')).find((x) => x.trail?.start && x.trail.start === w.trail.start && x.trail.distance === w.trail.distance);
    // Adding a run again rebuilds its profile, in case the app has become better at reading it. The name stays.
    if (same) await db.update('workouts', same.id, (cur) => (cur ? { ...cur, trail: w.trail, blocks: w.blocks, updated: Date.now() } : w));
    else await db.put('workouts', w);
    if (same) toast('Updated the run you already had');
    location.hash = `#/start/${(same || w).id}`;
  } catch (err) {
    modal(`<h2>Couldn't add that run</h2><p class="err">${esc(err?.message || err)}</p>
      <p class="small">Save the run as a file first, then choose it here:</p>
      <ul class="small"><li><b>Wahoo app:</b> History, open the run, ⋯, Share activity, Download .fit activity.</li>
        <li><b>COROS app:</b> open the run, the icon at the top right, Export Data, then .FIT.</li>
        <li><b>Strava:</b> on strava.com (not the app), open the run, ⋯, Export Original or Export GPX.</li></ul>
      <div class="row end"><button class="btn" data-close>OK</button></div>`);
  }
}

function reId(w) {
  w.id = uid();
  const walk = (n) => {
    n.id = uid();
    if (n.kind === 'repeat') { n.children.forEach(walk); if (n.between) walk(n.between); }
  };
  w.blocks.forEach(walk);
  return w;
}

function miniTimeline(w, big = false, steps = flatten(w)) {
  if (sportOf(w) === 'bike') return profileSvg(steps, app.settings, big ? 'big' : '');
  const total = steps.reduce((a, s) => a + estDuration(s, app.settings), 0) || 1;
  return `<div class="mini-tl${big ? ' big' : ''}">` + steps.map((s) => `<i style="flex:${estDuration(s, app.settings) / total};background:${typeInfo(s.type).color}"></i>`).join('') + '</div>';
}

// ---------------- Workout builder ----------------

async function viewEdit(id) {
  const w = await db.get('workouts', id);
  if (!w || w.trail) { location.hash = w ? `#/start/${id}` : '#/workouts'; return; }
  const bike = sportOf(w) === 'bike';
  await setSport(sportOf(w));
  let saveTimer;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      w.updated = Date.now();
      await db.put('workouts', w);
      $('#saved').textContent = 'Saved';
    }, 300);
    $('#saved').textContent = 'Saving…';
  };

  view.innerHTML = `
    <div class="page builder">
      <div class="page-head">
        <input class="title-input" id="wname" value="${esc(w.name)}" placeholder="Workout name">
        <div class="row">
          <span class="muted small" id="saved">Saved</span>
          <button class="btn ghost" id="done">Done</button>
          <button class="btn" id="startw">Start</button>
        </div>
      </div>
      <textarea id="wnotes" placeholder="Notes from your coach (optional)" rows="2">${esc(w.notes || '')}</textarea>
      <div id="summary" class="summary"></div>
      <div id="tree"></div>
      <div class="row add-row">
        <button class="btn ghost" data-add="step" data-into="root">+ Step</button>
        <button class="btn ghost" data-add="repeat" data-into="root">+ Repeat</button>
        ${bike ? '' : '<button class="btn ghost" data-add="strides" data-into="root">+ Strides</button>'}
      </div>
      ${bike ? `<p class="muted small help">Time as <b>mm:ss</b> (or minutes). Fill in the second time box for a range; you pick the value when you start. Power is % of your FTP, watts or W/kg. Fill in the second power box to ramp from one to the other. RPM is a reminder on screen.</p>` : `<p class="muted small help">Amounts: time as <b>mm:ss</b> (or minutes), distance in mi, km or m. Fill in the second box for a range like 2–3 mi; you pick the value when you start. Incline is set by the app at the start of each step.</p>`}
    </div>`;

  const nodes = () => {
    const map = new Map();
    const walk = (arr, parent) => arr.forEach((n, i) => {
      map.set(n.id, { node: n, arr, i, parent });
      if (n.kind === 'repeat') {
        walk(n.children, n);
        if (n.between) map.set(n.between.id, { node: n.between, between: n });
      }
    });
    walk(w.blocks, null);
    return map;
  };

  const renderSummary = () => {
    const steps = flatten(w);
    const est = summarize(steps, app.settings);
    const errs = validateWorkout(w);
    $('#summary').innerHTML = `
      ${miniTimeline(w, true)}
      <div class="small">${steps.length} steps · ${bike ? rideSummaryText(steps, app.settings) : `≈ ${fmtTime(est.sec)} · ${fmtDist(est.m, app.settings, 1)}`}
      ${collectRanges(w.blocks).length ? '<span class="muted">(using the low end of each range)</span>' : ''}</div>
      ${errs.length ? `<div class="err small">${errs.map(esc).join('<br>')}</div>` : ''}`;
  };

  const amountInput = (s, which) => {
    const v = s.value[which];
    const txt = v == null || v === '' ? '' : s.measure === 'time' ? fmtTime(v) : trimNum(v);
    return `<input class="amt" inputmode="decimal" data-f="${which}" value="${txt}" placeholder="${which === 'max' ? 'to (opt.)' : s.measure === 'time' ? 'mm:ss' : 'amount'}">`;
  };

  const powerInputs = (s) => (s.type === 'freeride' ? '<span class="muted small">no power target</span>' : `
      <span class="pow"><input class="amt" inputmode="decimal" data-f="pfrom" value="${trimNum(s.power.from)}"><span class="dash">→</span>
      <input class="amt" inputmode="decimal" data-f="pto" value="${s.power.to != null ? trimNum(s.power.to) : ''}" placeholder="ramp">
      <select data-f="punit">${[['ftp', '% FTP'], ['w', 'watts'], ['wkg', 'W/kg']].map(([v, n]) => `<option value="${v}" ${v === s.power.unit ? 'selected' : ''}>${n}</option>`).join('')}</select></span>
      <label class="inc">RPM <input inputmode="numeric" data-f="cadence" value="${s.cadence ?? ''}" placeholder="opt."></label>`);

  const stepRow = (s, opts = {}) => `
    <div class="step" data-id="${s.id}" style="--c:${typeInfo(s.type).color}">
      ${opts.betweenLabel ? `<span class="btw-label">${opts.betweenLabel}</span>` : ''}
      <select data-f="type">${typeOptions(s.type)}</select>
      <div class="seg" data-f="measure">
        ${['distance', 'time', 'open'].filter((m) => (m !== 'open' || !opts.noOpen) && (m !== 'distance' || !bike)).map((m) => `<button data-v="${m}" class="${s.measure === m ? 'on' : ''}">${m === 'distance' ? 'Dist' : m === 'time' ? 'Time' : 'Open'}</button>`).join('')}
      </div>
      ${s.measure === 'open' ? '<span class="muted small grow">until you tap Skip</span>' : `
        ${amountInput(s, 'min')}<span class="dash">–</span>${amountInput(s, 'max')}
        ${s.measure === 'distance' ? `<select data-f="unit">${['mi', 'km', 'm'].map((u) => `<option ${u === s.unit ? 'selected' : ''}>${u}</option>`).join('')}</select>` : bike ? '' : '<span class="unit-sp"></span>'}`}
      ${bike ? powerInputs(s) : `<label class="inc">Incline <input inputmode="decimal" data-f="incline" value="${s.incline}">%</label>`}
      <input class="label-in" data-f="label" value="${esc(s.label || '')}" placeholder="Label (opt.)">
      <div class="acts">
        ${opts.between ? `<button data-a="rmbetween" title="Remove">✕</button>` : `
        <button data-a="up" title="Move up">↑</button><button data-a="down" title="Move down">↓</button>
        <button data-a="dup" title="Duplicate">⧉</button><button data-a="del" title="Delete">✕</button>`}
      </div>
    </div>`;

  const nodeHtml = (n) => {
    if (n.kind === 'step') return stepRow(n);
    return `
      <div class="repeat" data-id="${n.id}">
        <div class="repeat-head">
          <span class="rep-x">Repeat</span>
          <input class="cnt" inputmode="numeric" data-f="cmin" value="${n.count.min}">
          <span class="dash">–</span>
          <input class="cnt" inputmode="numeric" data-f="cmax" value="${n.count.max ?? ''}" placeholder="opt.">
          <span class="rep-x">times</span>
          <div class="acts">
            <button data-a="up">↑</button><button data-a="down">↓</button>
            <button data-a="dup">⧉</button><button data-a="del">✕</button>
          </div>
        </div>
        <div class="children">${n.children.map(nodeHtml).join('')}</div>
        <div class="row add-row inner">
          <button class="btn ghost sm" data-add="step" data-into="${n.id}">+ Step</button>
          <button class="btn ghost sm" data-add="repeat" data-into="${n.id}">+ Repeat</button>
          ${n.between ? '' : `<button class="btn ghost sm" data-add="between" data-into="${n.id}">+ Recovery after each rep</button>`}
        </div>
        ${n.between ? `<div class="between">${stepRow(n.between, { between: true, betweenLabel: 'Recovery after each rep', noOpen: true })}
          <label class="check small skiplast"><input type="checkbox" data-skiplast="${n.id}" ${n.skipLast ? 'checked' : ''}> Skip after the last rep</label></div>` : ''}
      </div>`;
  };

  const render = () => {
    $('#tree').innerHTML = w.blocks.map(nodeHtml).join('') || '<p class="muted">Empty workout. Add a step.</p>';
    renderSummary();
  };
  render();

  $('#wname').oninput = (e) => { w.name = e.target.value; save(); };
  $('#wnotes').oninput = (e) => { w.notes = e.target.value; save(); };
  $('#done').onclick = () => (location.hash = '#/workouts');
  $('#startw').onclick = () => {
    const errs = validateWorkout(w);
    if (errs.length) return toast(errs[0]);
    location.hash = `#/start/${w.id}`;
  };

  // Field edits (listeners live on the page element, which is replaced on navigation)
  const page = $('.builder');
  page.addEventListener('change', onField);
  page.addEventListener('input', (e) => { if (e.target.matches('[data-f="incline"],[data-f="label"],.cnt')) onField(e, true); });
  function onField(e, live = false) {
    const el = e.target;
    if (el.dataset.skiplast) {
      nodes().get(el.dataset.skiplast).node.skipLast = el.checked;
      renderSummary(); save();
      return;
    }
    const f = el.dataset.f;
    const host = el.closest('[data-id]');
    if (!f || !host) return;
    const ent = nodes().get(host.dataset.id);
    if (!ent) return;
    const n = ent.node;
    if (f === 'type') {
      const redraw = bike && (n.type === 'freeride') !== (el.value === 'freeride');
      n.type = el.value;
      host.style.setProperty('--c', typeInfo(n.type).color);
      if (redraw) { render(); save(); return; }
    } else if (f === 'pfrom' || f === 'pto') {
      const raw = el.value.trim(), v = parseFloat(raw);
      if (f === 'pto' && raw === '') n.power.to = null;
      else if (!(v > 0)) { toast('Could not read that power'); return; }
      else n.power[f === 'pto' ? 'to' : 'from'] = v;
    } else if (f === 'punit') {
      const conv = (v) => (v == null ? null : fromWatts(toWatts(v, n.power.unit, app.settings), el.value, app.settings));
      n.power = { unit: el.value, from: conv(n.power.from), to: conv(n.power.to) };
      render(); save();
      return;
    } else if (f === 'cadence') {
      const v = parseInt(el.value, 10);
      n.cadence = v > 0 ? v : null;
    } else if (f === 'min' || f === 'max') {
      const raw = el.value.trim();
      if (raw === '' && f === 'max') n.value.max = null;
      else {
        const v = n.measure === 'time' ? parseTime(raw) : parseFloat(raw);
        if (isNaN(v)) { toast('Could not read that amount'); return; }
        n.value[f] = v;
        if (!live) el.value = n.measure === 'time' ? fmtTime(v) : trimNum(v);
      }
    } else if (f === 'unit') {
      n.unit = el.value;
    } else if (f === 'incline') {
      const v = parseFloat(el.value);
      if (!isNaN(v)) n.incline = v;
      else if (el.value.trim() === '') n.incline = 0;
    } else if (f === 'label') {
      n.label = el.value;
    } else if (f === 'cmin') {
      const v = parseInt(el.value, 10);
      if (v >= 1) n.count.min = v;
    } else if (f === 'cmax') {
      const v = parseInt(el.value, 10);
      n.count.max = v >= 1 ? v : null;
    }
    renderSummary();
    save();
  }

  // Buttons: measure segment, actions, add
  page.addEventListener('click', (e) => {
    const segBtn = e.target.closest('.seg button');
    if (segBtn) {
      const n = nodes().get(segBtn.closest('[data-id]').dataset.id).node;
      const m = segBtn.dataset.v;
      if (m === n.measure) return;
      n.measure = m;
      if (m === 'time') { n.value = { min: 300, max: null }; n.unit = null; }
      if (m === 'distance') { n.value = { min: 1, max: null }; n.unit = 'mi'; }
      if (m === 'open') { n.value = { min: 0, max: null }; n.unit = null; }
      render(); save();
      return;
    }
    const act = e.target.closest('[data-a]');
    if (act) {
      const map = nodes();
      const ent = map.get(act.closest('[data-id]').dataset.id);
      const a = act.dataset.a;
      if (a === 'rmbetween') {
        const owner = [...map.values()].find((x) => x.node.kind === 'repeat' && x.node.between?.id === ent.node.id);
        if (owner) owner.node.between = null;
      } else if (a === 'up' && ent.i > 0) {
        [ent.arr[ent.i - 1], ent.arr[ent.i]] = [ent.arr[ent.i], ent.arr[ent.i - 1]];
      } else if (a === 'down' && ent.i < ent.arr.length - 1) {
        [ent.arr[ent.i + 1], ent.arr[ent.i]] = [ent.arr[ent.i], ent.arr[ent.i + 1]];
      } else if (a === 'dup') {
        const copy = structuredClone(ent.node);
        const walk = (n) => { n.id = uid(); if (n.kind === 'repeat') { n.children.forEach(walk); if (n.between) walk(n.between); } };
        walk(copy);
        ent.arr.splice(ent.i + 1, 0, copy);
      } else if (a === 'del') {
        ent.arr.splice(ent.i, 1);
      }
      render(); save();
      return;
    }
    const add = e.target.closest('[data-add]');
    if (add) {
      const into = add.dataset.into;
      const target = into === 'root' ? w.blocks : nodes().get(into).node;
      const kind = add.dataset.add;
      if (kind === 'between' && bike) target.between = newBikeStep({ type: 'brecovery', value: { min: 180, max: null }, power: { unit: 'ftp', from: 50, to: null } });
      else if (kind === 'between') target.between = newStep({ type: 'recovery', measure: 'time', value: { min: 90, max: null }, unit: null });
      else {
        const arr = Array.isArray(target) ? target : target.children;
        const last = arr[arr.length - 1];
        const n = bike ? (kind === 'step' ? newBikeStep() : newBikeRepeat()) : kind === 'step' ? newStep(last?.kind === 'step' ? { incline: last.incline } : {}) : kind === 'repeat' ? newRepeat() : newStrides();
        // New blocks go before a trailing cool-down
        if (Array.isArray(target) && arr.length && ['cooldown', 'bcooldown'].includes(arr[arr.length - 1].type)) arr.splice(arr.length - 1, 0, n);
        else arr.push(n);
      }
      render(); save();
    }
  });
}

// ---------------- Start screen: choose ranges, check devices ----------------

async function viewStart(id) {
  const w = id === 'free-run' ? freeRunWorkout() : id === 'free-ride' ? freeRideWorkout() : await db.get('workouts', id);
  if (!w) { location.hash = '#/workouts'; return; }
  const bike = sportOf(w) === 'bike';
  await setSport(sportOf(w));
  if (w.trail) return viewTrailStart(ui, w);
  const ranges = collectRanges(w.blocks);
  const choices = {};
  const saved = (await db.kvGet('choices:' + w.id)) || {};
  for (const r of ranges) choices[r.node.id] = saved[r.node.id] != null && saved[r.node.id] >= r.min && saved[r.node.id] <= r.max ? saved[r.node.id] : r.min;

  const label = (r) => {
    if (r.what === 'count') return `Repeat (${describeNode({ ...r.node, count: { min: 'n', max: null } }).replace(/^n × /, '')})`;
    return `${r.node.label || typeInfo(r.node.type).name}`;
  };
  const fmtChoice = (r, v) => (r.what === 'count' ? `${v} ×` : r.node.measure === 'time' ? fmtTime(v) : `${trimNum(v)} ${r.node.unit}`);
  const fmtR = (r) => (r.what === 'count' ? `${r.min}–${r.max} times` : fmtAmount(r.node.measure, r.node.value, r.node.unit));

  view.innerHTML = `
    <div class="page start">
      <div class="page-head"><h1>${esc(w.name)}</h1><button class="btn ghost" id="back">Back</button></div>
      ${w.notes ? `<p class="muted">${esc(w.notes)}</p>` : ''}
      ${ranges.length ? `<h2>Today's choices</h2>
        <div class="choices">${ranges.map((r, i) => `
          <div class="choice" data-i="${i}">
            <div><b>${esc(label(r))}</b> <span class="muted small">${fmtR(r)}</span></div>
            <div class="stepper">
              <button data-d="-1">−</button><span class="val"></span><button data-d="1">+</button>
            </div>
          </div>`).join('')}</div>` : ''}
      <div id="est" class="summary"></div>
      ${bike ? profileFields(app.settings) : ''}
      <h2>Devices</h2>
      ${devicePills(sportOf(w))}
      <p class="muted small">${bike ? 'The trainer holds the power for each step at any cadence. The target switches on once you start pedalling; the workout clock runs from when you tap Start.' : `You control speed on the treadmill. The app sets the incline for each step. Start the belt whenever you're ready; the workout clock runs from when you tap Start.`}</p>
      <div class="row"><button class="btn huge" id="go">Start workout</button></div>
    </div>`;
  bindPills('.devices-big');

  const renderEst = () => {
    ranges.forEach((r, i) => ($(`.choice[data-i="${i}"] .val`).textContent = fmtChoice(r, choices[r.node.id])));
    const steps = flatten(w, choices);
    const est = summarize(steps, app.settings);
    $('#est').innerHTML = `${miniTimeline(w, true, steps)}
      <div class="small">${steps.length} step${steps.length === 1 ? '' : 's'} · ${bike ? rideSummaryText(steps, app.settings) : `≈ ${fmtTime(est.sec)} · ${fmtDist(est.m, app.settings, 1)}`}</div>`;
  };
  renderEst();
  if (bike) bindProfile(ui, renderEst);
  $$('.choice').forEach((el) => el.addEventListener('click', (e) => {
    const d = +e.target.closest('[data-d]')?.dataset.d;
    if (!d) return;
    const r = ranges[+el.dataset.i];
    const v = Math.round((choices[r.node.id] + d * r.inc) * 1000) / 1000;
    if (v < r.min - 1e-9 || v > r.max + 1e-9) return;
    choices[r.node.id] = v;
    renderEst();
  }));
  $('#back').onclick = () => history.back();
  $('#go').onclick = async () => {
    if (ranges.length) await db.kvSet('choices:' + w.id, choices);
    await launch(w, flatten(w, choices));
  };
}

// ---------------- Recovery ----------------

function offerRecovery(snap) {
  const st = snap.state;
  const { el, close } = modal(`
    <h2>Unfinished workout</h2>
    <p><b>${esc(snap.workout.name)}</b>, ${fmtTime(st.t)} and ${fmtDist(st.dist, app.settings)} recorded (saved ${fmtDate(snap.savedAt)}).</p>
    <div class="row end">
      <button class="btn ghost danger-text" data-a="discard">Discard</button>
      <button class="btn ghost" data-a="save">Save as finished</button>
      <button class="btn" data-a="resume">Resume</button>
    </div>`);
  el.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    close();
    const bike = snap.sport === 'bike';
    const eng = new (engineFor({ ...snap.workout, sport: snap.sport }))({ tm: bike ? app.bike : app.tm, hr: app.hr, settings: app.settings, snapshot: snap });
    if (a === 'discard') { if (await confirmBox('Discard this workout recording?', 'Discard')) await eng.discard(); else offerRecovery(snap); return; }
    if (a === 'save') {
      eng.endedAt = snap.savedAt;
      eng.state = 'finished';
      const p = eng.pauses[eng.pauses.length - 1];
      if (p && !p.end) eng.pauses.pop();
      const run = await eng.save();
      location.hash = `#/history/${run.id}`;
      return;
    }
    unlockAudio();
    app.engine = eng;
    eng.resumeFromSnapshot();
    location.hash = '#/run';
    toast('Recovered. Reconnect devices, then tap Resume.');
  });
}

// ---------------- Run screen ----------------

function viewRun() {
  const eng = app.engine;
  if (!eng) { location.hash = '#/workouts'; return; }
  const s = app.settings;
  keepAwake(true);
  document.body.dataset.sport = eng.sport;
  if (eng.sport === 'bike') { runEngineView(viewRide(ui)); return; }
  if (eng instanceof TrailEngine) { runEngineView(viewTrailRun(ui)); return; }
  view.innerHTML = `
    <div class="run">
      <div class="run-top">
        <div class="rt-name">${esc(eng.workout.name)}</div>
        <div class="row tight">
          <button class="pill" data-dev="tm"><span class="dot"></span><span class="lbl"></span></button>
          <button class="pill" data-dev="hr"><span class="dot"></span><span class="lbl"></span></button>
        </div>
        <div class="row tight">
          <button class="btn ghost" id="extend">+ Extend</button>
          <button class="btn ghost" id="skip">Skip ⏭</button>
          <button class="btn" id="pause">Pause</button>
          <button class="btn ghost danger-text" id="end">End</button>
        </div>
      </div>
      <div class="run-main">
        <div class="cur">
          <div class="cur-ctx" id="ctx"></div>
          <div class="cur-name" id="cname"></div>
          <div class="cur-rem"><span id="rem"></span><small id="remu"></small></div>
          <div class="bar"><i id="prog"></i></div>
          <div class="cur-target" id="ctarget"></div>
          <div class="next" id="next"></div>
        </div>
        <div class="tiles">
          <div class="tile"><label>Pace</label><div class="v" id="pace"></div><span class="u">${paceUnit(s)}</span></div>
          <div class="tile"><label>Speed</label><div class="v" id="speed"></div><span class="u">${speedUnit(s)}</span></div>
          <div class="tile inc-tile"><label>Incline</label>
            <div class="v" id="inc"></div><span class="u">%</span>
            <div class="nudge"><button data-n="-0.5">−</button><button data-n="0.5">+</button></div>
          </div>
          <div class="tile hr-tile" id="hrtile"><label>Heart rate <span id="zone"></span></label><div class="v" id="hrv"></div><span class="u">bpm</span></div>
          <div class="tile"><label>Distance</label><div class="v" id="dist"></div><span class="u">${distUnit(s)}</span></div>
          <div class="tile"><label>Time</label><div class="v" id="elapsed"></div><span class="u" id="left"></span></div>
        </div>
      </div>
      <div class="timeline" id="tl"><div class="tl-segs" id="tlsegs"></div><div class="tl-now" id="tlnow"></div></div>
      <div class="graph"><canvas id="hrc"></canvas></div>
      ${app.sim ? `<div class="simbar">Simulator: speed <input type="range" id="simv" min="0" max="7" step="0.1" value="${app.tm.simSpeed}"> <span id="simvl"></span>
        · rate <select id="simr">${[1, 5, 20, 60].map((r) => `<option ${r === (window.__simRate || 1) ? 'selected' : ''}>${r}</option>`).join('')}</select>×</div>` : ''}
    </div>`;
  updatePills();
  $$('.run .pill').forEach((b) => b.addEventListener('click', () => connectDevice(b.dataset.dev)));

  const el = Object.fromEntries(['ctx', 'cname', 'rem', 'remu', 'prog', 'ctarget', 'next', 'pace', 'speed', 'inc', 'zone', 'hrv', 'hrtile', 'dist', 'elapsed', 'left', 'tlsegs', 'tlnow', 'hrc', 'pause'].map((k) => [k, $('#' + k)]));

  $('#pause').onclick = () => (eng.state === 'running' ? eng.pause() : eng.resume());
  $('#skip').onclick = () => eng.skip();
  $('#extend').onclick = () => { eng.extend(); toast('Step extended'); };
  $('#end').onclick = async () => {
    if (await confirmBox('End the workout now and save it?', 'End & save', false)) eng.stop();
  };
  $$('.nudge button').forEach((b) => (b.onclick = () => eng.nudgeIncline(+b.dataset.n)));
  if (app.sim) {
    const upd = () => { app.tm.simSpeed = +$('#simv').value; $('#simvl').textContent = fmtSpeed(app.tm.simSpeed, s) + ' ' + speedUnit(s); };
    $('#simv').oninput = upd; upd();
    $('#simr').onchange = (e) => (window.__simRate = +e.target.value);
  }

  // Timeline widths: finished steps use actual time, current = max(actual, estimate), rest estimated.
  const durations = () => eng.steps.map((st, i) => {
    const lap = eng.laps.find((l) => l.idx === i);
    if (lap) return lap.endT - lap.startT;
    if (i === eng.stepIdx && eng.state !== 'finished') {
      const left = eng.secondsLeft();
      const est = left != null ? eng.stepT + left : estDuration(st, s);
      return Math.max(eng.stepT, est, 1);
    }
    return estDuration(st, s);
  });
  let lastTl = 0;
  const renderTimeline = () => {
    const d = durations();
    const total = d.reduce((a, b) => a + b, 0) || 1;
    el.tlsegs.innerHTML = eng.steps.map((st, i) =>
      `<i class="${i < eng.stepIdx ? 'done' : i === eng.stepIdx ? 'cur' : ''}" style="flex:${d[i] / total};background:${typeInfo(st.type).color}" title="${esc(st.name)}"></i>`).join('');
    return total;
  };
  let total = renderTimeline();

  const renderStep = () => {
    const st = eng.step;
    if (!st) return;
    const c = typeInfo(st.type).color;
    $('.cur').style.setProperty('--c', c);
    $('#extend').style.visibility = st.measure === 'open' ? 'hidden' : '';
    $('#skip').textContent = eng.nextStep ? 'Skip ⏭' : 'Finish ⏭';
    el.ctx.textContent = st.context || (eng.steps.length > 1 ? `Step ${eng.stepIdx + 1} of ${eng.steps.length}` : '');
    el.cname.textContent = st.name;
    const nx = eng.nextStep;
    el.next.innerHTML = nx ? `Next: <b style="color:${typeInfo(nx.type).color}">${esc(nx.name)}</b> · ${amountText(nx)} · ${nx.incline}%` : 'Last step';
    total = renderTimeline();
  };

  const amountText = (st) => st.measure === 'open' ? 'open' : st.measure === 'time' ? fmtTime(st.amount) : `${trimNum(st.displayAmount)} ${st.unit}`;

  const render = () => {
    const st = eng.step;
    const d = app.tm.data || {};
    // Current step
    if (st) {
      const rem = eng.remaining;
      if (st.measure === 'open') { el.rem.textContent = fmtTime(eng.stepT); el.remu.textContent = ' elapsed'; }
      else if (st.measure === 'time') { el.rem.textContent = fmtTime(Math.max(0, Math.ceil(rem))); el.remu.textContent = ' left'; }
      else {
        const r = Math.max(0, rem);
        if (st.unit === 'm') { el.rem.textContent = Math.ceil(r); el.remu.textContent = ' m left'; }
        else if (st.unit === 'km') { el.rem.textContent = (r / 1000).toFixed(2); el.remu.textContent = ' km left'; }
        else { el.rem.textContent = (r / M_PER_MI).toFixed(2); el.remu.textContent = ' mi left'; }
      }
      el.prog.style.width = (eng.progress * 100).toFixed(1) + '%';
      const extra = eng.extra ? ` (+${st.measure === 'time' ? fmtTime(eng.extra) : st.unit === 'm' ? Math.round(eng.extra) + ' m' : trimNum(eng.extra / (st.unit === 'km' ? 1000 : M_PER_MI)) + ' ' + st.unit})` : '';
      const sl = eng.secondsLeft();
      el.ctarget.textContent = `${amountText(st)}${extra} at ${eng.currentIncline}% incline` + (st.measure === 'distance' && sl != null ? ` · ≈ ${fmtTime(sl)} to go` : '');
    }
    // Tiles
    el.pace.textContent = fmtPace(d.speed, s);
    el.speed.textContent = fmtSpeed(d.speed ?? 0, s);
    el.inc.textContent = d.incline != null ? d.incline.toFixed(1) : eng.currentIncline.toFixed(1);
    const hr = eng.heartRate();
    const z = zoneOf(hr, s.hrZones);
    el.hrv.textContent = hr ?? '--';
    el.zone.textContent = z >= 0 ? s.hrZones[z].name : '';
    el.hrtile.style.setProperty('--zc', z >= 0 ? s.hrZones[z].color : 'transparent');
    el.dist.textContent = distNum(eng.dist, s);
    el.elapsed.textContent = fmtTime(eng.t);
    const remaining = Math.max(0, total - eng.t);
    el.left.textContent = eng.state === 'finished' || eng.steps.some((x) => x.measure === 'open') ? '' : `≈ ${fmtTime(remaining)} left`;
    el.pause.textContent = eng.state === 'paused' ? 'Resume' : 'Pause';
    el.pause.classList.toggle('pulse', eng.state === 'paused');
    document.body.classList.toggle('paused', eng.state === 'paused');
    // Timeline position + graph (aligned on the same x axis)
    if (performance.now() - lastTl > 3000) { total = renderTimeline(); lastTl = performance.now(); }
    el.tlnow.style.left = Math.min(100, (eng.t / total) * 100) + '%';
    drawHr(el.hrc, { samples: eng.samples, xMax: total, zones: s.hrZones, maxHr: s.maxHr, compact: true, now: eng.t, padLeftZero: true });
  };

  renderStep();
  runEngineView(render, renderStep);
}

// Keep a run or ride screen in step with the engine, and save when it finishes.
function runEngineView(render, renderStep) {
  const eng = app.engine;
  render();
  const off = eng.on(async (ev) => {
    if (ev === 'step') renderStep?.();
    if (ev === 'state' && eng.state === 'finished') {
      render();
      keepAwake(false);
      const run = await eng.save();
      app.engine = null;
      showFinish(run);
      return;
    }
    render();
  });
  const onResize = () => render();
  window.addEventListener('resize', onResize);
  app.cleanup.push(off, () => window.removeEventListener('resize', onResize));
}

function showFinish(run) {
  const s = app.settings;
  const { el, close } = modal(`
    <h2>Workout complete</h2>
    <div class="stats">${run.sport === 'bike' ? rideStatTiles(ui, run) : `
      ${stat('Time', fmtTime(run.activeSec))}
      ${stat('Distance', fmtDist(run.distance, s))}
      ${stat('Avg pace', fmtPace(run.distance / run.activeSec, s) + paceUnit(s))}
      ${stat('Avg HR', run.avgHr ?? '--')}
      ${stat('Max HR', run.maxHr ?? '--')}
      ${stat('Climb', fmtElev(run.climb, s))}`}
    </div>
    <div class="row end">
      <button class="btn ghost" data-a="fit">Download .fit</button>
      <button class="btn ghost" data-a="details">Details</button>
      <button class="btn" data-a="done">Done</button>
    </div>
    <p class="muted small" data-backup></p>`);
  renderBackup();
  syncNow();
  el.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'fit') downloadFit(run);
    if (a === 'details') { close(); location.hash = `#/history/${run.id}`; }
    if (a === 'done') { close(); location.hash = '#/history'; }
  });
}

const stat = (label, value) => `<div class="stat"><label>${label}</label><div>${value}</div></div>`;

function downloadFit(run) {
  const bytes = encodeRun(run);
  const d = new Date(run.startedAt);
  const name = `${d.toISOString().slice(0, 10)}-${run.name.replace(/[^\w-]+/g, '-').replace(/-+/g, '-')}.fit`;
  download(name, new Blob([bytes], { type: 'application/vnd.ant.fit' }));
}

// ---------------- History ----------------

async function viewHistory() {
  const runs = (await db.mine('runs')).sort((a, b) => b.startedAt - a.startedAt);
  const s = app.settings;
  view.innerHTML = `
    <div class="page">
      <div class="page-head"><h1>History</h1><span class="muted small" data-backup></span></div>
      ${runs.length ? '' : '<p class="muted">Nothing here yet. Finished runs and rides are saved here.</p>'}
      <table class="tbl hist">
        ${runs.length ? `<thead><tr><th>Date</th><th>Workout</th><th>Time</th><th>Distance</th><th>Pace / power</th><th>Avg HR</th><th></th></tr></thead>` : ''}
        <tbody>${runs.map((r) => `
          <tr data-id="${r.id}">
            <td>${fmtDate(r.startedAt)}</td><td><span class="tag">${r.sport === 'bike' ? 'bike' : 'run'}</span> ${esc(r.name)}${r.sim ? ' <span class="tag">sim</span>' : ''}</td>
            <td>${fmtTime(r.activeSec)}</td><td>${fmtDist(r.distance, s)}</td>
            <td>${r.sport === 'bike' ? `${r.avgPower ?? '--'} W` : fmtPace(r.distance / r.activeSec, s) + paceUnit(s)}</td><td>${r.avgHr ?? '--'}</td>
            <td><button class="btn ghost sm" data-fit>.fit</button></td>
          </tr>`).join('')}</tbody>
      </table>
    </div>`;
  renderBackup();
  $$('.hist tbody tr').forEach((tr) => tr.addEventListener('click', (e) => {
    const r = runs.find((x) => x.id === tr.dataset.id);
    if (e.target.closest('[data-fit]')) downloadFit(r);
    else location.hash = `#/history/${r.id}`;
  }));
}

async function viewRunDetail(id) {
  const r = await db.get('runs', id);
  if (!r) { location.hash = '#/history'; return; }
  if (r.sport === 'bike') { bindDetail(r, viewRideDetail(ui, r)); return; }
  const s = app.settings;
  const lapStats = r.laps.map((l) => {
    const ss = r.samples.filter((x) => x.t > l.startT && x.t <= l.endT);
    const hrs = ss.map((x) => x.hr).filter(Boolean);
    const t = l.endT - l.startT, d = l.endD - l.startD;
    return { ...l, t, d, v: t > 0 ? d / t : 0, avgHr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null, maxHr: hrs.length ? Math.max(...hrs) : null };
  });
  // Averages by effort type (e.g. all the Fast reps together)
  const byType = {};
  for (const l of lapStats) {
    const g = (byType[l.type] ||= { n: 0, t: 0, d: 0, hrSum: 0, hrN: 0, maxHr: 0 });
    g.n++; g.t += l.t; g.d += l.d;
    if (l.avgHr) { g.hrSum += l.avgHr * l.t; g.hrN += l.t; }
    g.maxHr = Math.max(g.maxHr, l.maxHr || 0);
  }
  view.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div><h1>${esc(r.name)}</h1><div class="muted">${fmtDate(r.startedAt)}</div></div>
        <div class="row">
          <button class="btn ghost" id="back">Back</button>
          <button class="btn ghost danger-text" id="del">Delete</button>
          <button class="btn" id="fit">Download .fit</button>
        </div>
      </div>
      <div class="stats">
        ${stat('Time', fmtTime(r.activeSec))}
        ${stat('Distance', fmtDist(r.distance, s))}
        ${stat('Avg pace', fmtPace(r.distance / r.activeSec, s) + paceUnit(s))}
        ${stat('Avg HR', r.avgHr ?? '--')}
        ${stat('Max HR', r.maxHr ?? '--')}
        ${stat('Climb', fmtElev(r.climb, s))}
      </div>
      <div class="graph detail"><canvas id="hrc"></canvas></div>
      <div class="legend small">${s.hrZones.map((z) => `<span><i style="background:${z.color}"></i>${esc(z.name)} ${z.min ? z.min + '+' : ''}</span>`).join('')}<span><i style="background:#ffffff88"></i>Speed</span></div>
      <h2>By effort</h2>
      <table class="tbl">
        <thead><tr><th>Effort</th><th>Count</th><th>Time</th><th>Distance</th><th>Avg pace</th><th>Avg HR</th><th>Max HR</th></tr></thead>
        <tbody>${Object.entries(byType).map(([type, g]) => `<tr>
          <td><span class="sw" style="background:${typeInfo(type).color}"></span>${typeInfo(type).name}</td><td>${g.n}</td>
          <td>${fmtTime(g.t)}</td><td>${fmtDist(g.d, s)}</td><td>${fmtPace(g.t ? g.d / g.t : 0, s)}</td>
          <td>${g.hrN ? Math.round(g.hrSum / g.hrN) : '--'}</td><td>${g.maxHr || '--'}</td></tr>`).join('')}</tbody>
      </table>
      <h2>Intervals</h2>
      <table class="tbl laps">
        <thead><tr><th>#</th><th>Step</th><th></th><th>Time</th><th>Distance</th><th>Pace</th><th>Avg HR</th><th>Max HR</th><th>Incline</th></tr></thead>
        <tbody>${lapStats.map((l, i) => `<tr>
          <td>${i + 1}</td><td><span class="sw" style="background:${typeInfo(l.type).color}"></span>${esc(l.name)}${l.skipped ? ' <span class="tag">skipped</span>' : ''}</td>
          <td class="muted small">${esc(l.context || '')}</td>
          <td>${fmtTime(l.t)}</td><td>${l.d < 1000 && s.units !== 'metric' ? Math.round(l.d) + ' m' : fmtDist(l.d, s)}</td>
          <td>${fmtPace(l.v, s)}</td><td>${l.avgHr ?? '--'}</td><td>${l.maxHr ?? '--'}</td><td>${l.incline}%</td></tr>`).join('')}</tbody>
      </table>
    </div>`;
  const draw = () => drawHr($('#hrc'), { samples: r.samples, xMax: r.activeSec, zones: s.hrZones, maxHr: s.maxHr, laps: r.laps, speed: true });
  bindDetail(r, draw);
}

function bindDetail(r, draw) {
  draw();
  window.addEventListener('resize', draw);
  app.cleanup.push(() => window.removeEventListener('resize', draw));
  $('#back').onclick = () => (location.hash = '#/history');
  $('#fit').onclick = () => downloadFit(r);
  $('#del').onclick = async () => {
    if (await confirmBox(`Delete this ${r.sport === 'bike' ? 'ride' : 'run'}?`, 'Delete')) { await db.del('runs', r.id); location.hash = '#/history'; }
  };
}

// ---------------- Settings ----------------

async function viewSettings() {
  const people = await listProfiles();
  const s = app.settings;
  view.innerHTML = `
    <div class="page settings">
      <div class="page-head"><h1>Settings</h1></div>
      <section>
        <h2>Profiles</h2>
        <p class="muted small">Units, cycling, heart rate, cues and paces below are for <b>${esc(app.profile.name)}</b>. Tap the name at the top of the screen to switch.</p>
        ${people.map((p) => `<label class="field"><span class="row tight"><i class="av" style="background:${p.color}">${initial(p)}</i></span><input class="pname" data-id="${p.id}" maxlength="20" value="${esc(p.name)}"></label>`).join('')}
        <button class="btn ghost" id="addp">+ Add person</button>
      </section>
      <section>
        <h2>Online backup</h2>
        <p data-backup></p>
        ${!cloud.configured ? '' : cloud.email ? `<p class="muted small">Signed in as ${esc(cloud.email)}. Both profiles are copied to your own Firebase database after each workout or change.</p>
          <div class="row"><button class="btn ghost" id="syncnow">Back up now</button>${cloud.error?.kind === 'signin' ? '<button class="btn" id="signin-again">Sign in again</button>' : ''}<button class="btn ghost" id="signout">Sign out</button></div>`
        : '<p class="muted small">Copies both profiles to your own Firebase database after each workout or change, so a lost iPad doesn\'t cost you your history.</p><div class="row"><button class="btn" id="signin-first">Sign in</button></div>'}
      </section>
      <section>
        <h2>Units</h2>
        <div class="seg big" id="units">
          <button data-v="imperial" class="${s.units !== 'metric' ? 'on' : ''}">Imperial (mi, mph)</button>
          <button data-v="metric" class="${s.units === 'metric' ? 'on' : ''}">Metric (km, km/h)</button>
        </div>
      </section>
      <section>
        <h2>Cycling</h2>
        <p class="muted small">FTP sets the power for % FTP workouts. Weight sets the power for W/kg targets and the robo bike.</p>
        ${profileFields(s)}
      </section>
      <section>
        <h2>Heart rate zones</h2>
        <p class="muted small">Each zone starts at the bpm you enter. Zone 1 starts at 0.</p>
        <table class="tbl zones">
          <thead><tr><th></th><th>Name</th><th>From (bpm)</th></tr></thead>
          <tbody>${s.hrZones.map((z, i) => `<tr data-i="${i}">
            <td><input type="color" data-f="color" value="${z.color}"></td>
            <td><input data-f="name" value="${esc(z.name)}"></td>
            <td><input data-f="min" inputmode="numeric" value="${z.min}" ${i === 0 ? 'disabled' : ''}></td></tr>`).join('')}</tbody>
        </table>
        <label class="field">Max heart rate (for the graph scale) <input id="maxhr" inputmode="numeric" value="${s.maxHr}"></label>
      </section>
      <section>
        <h2>Cues</h2>
        <label class="check"><input type="checkbox" id="voice" ${s.voice ? 'checked' : ''}> Spoken step announcements</label>
        <label class="check"><input type="checkbox" id="beeps" ${s.beeps ? 'checked' : ''}> Countdown beeps (last 3 seconds of each step)</label>
      </section>
      <section>
        <h2>Estimated paces</h2>
        <p class="muted small">Used only to estimate how long distance steps will take (for the timeline and total time). Per ${distUnit(s)}.</p>
        <div class="paces">${STEP_TYPES.map((t) => `<label class="field"><span><span class="sw" style="background:${t.color}"></span>${t.name}</span>
          <input data-pace="${t.id}" value="${fmtTime(s.units === 'metric' ? s.estPace[t.id] / 1.609344 : s.estPace[t.id])}"></label>`).join('')}</div>
      </section>
      <section>
        <h2>Backup file</h2>
        <p class="muted small">Saves both profiles, with all workouts, history and settings, to one file. Restore merges it into this device.</p>
        <div class="row"><button class="btn ghost" id="backup">Download backup</button>
          <label class="btn ghost">Restore from file<input type="file" id="restore" accept=".json,application/json" hidden></label></div>
      </section>
      <section>
        <h2>Simulator</h2>
        <label class="check"><input type="checkbox" id="sim" ${app.sim ? 'checked' : ''}> Use simulated treadmill, trainer and heart rate (to try the app without equipment)</label>
      </section>
      <section>
        <h2>Bluetooth log</h2>
        <p class="muted small">What happened on the last connection attempts. Copy it and paste it to Claude if a device won't connect.</p>
        <pre class="log" id="blelog">${esc(bleLog.join('\n') || 'Nothing yet.')}</pre>
        <div class="row"><button class="btn ghost" id="copylog">Copy log</button></div>
      </section>
      <section class="muted small">
        <h2>About</h2>
        <p><b>Version ${APP_VERSION}</b></p>
        <p>PainCave Lab talks to the KICKR RUN and KICKR CORE through Bluetooth FTMS and to any standard heart rate strap. On iPad, open it in the Bluefy browser, since Safari has no Web Bluetooth. Set iPad Auto-Lock to Never during workouts if the screen dims.</p>
      </section>
    </div>`;
  renderBackup();
  $$('.pname').forEach((inp) => (inp.onchange = async () => {
    const name = inp.value.trim();
    if (!name) return toast('Enter a name');
    await renameProfile(inp.dataset.id, name);
    if (inp.dataset.id === app.profile.id) { app.profile.name = name; renderWho(); }
    toast('Saved');
  }));
  $('#addp').onclick = () => {
    const { el, close } = modal(`<h2>Add person</h2><form><label class="field wide">Name <input id="newname" maxlength="20" autocomplete="off"></label>
      <div class="row end"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">Add</button></div></form>`);
    $('form', el).onsubmit = async (e) => {
      e.preventDefault();
      const name = $('#newname', el).value.trim();
      if (!name) return;
      close();
      await addProfile(name);
      viewSettings();
    };
  };
  for (const id of ['#signin-first', '#signin-again']) if ($(id)) $(id).onclick = () => signInBox(viewSettings);
  if ($('#syncnow')) $('#syncnow').onclick = async () => { await syncNow(); viewSettings(); };
  if ($('#signout')) $('#signout').onclick = async () => {
    if (!(await confirmBox('Sign out? New workouts won\'t be backed up online until you sign in again. Nothing is deleted.', 'Sign out'))) return;
    await signOut();
    viewSettings();
  };
  const persist = async () => { await saveSettings(app.settings); toast('Saved'); };
  bindProfile(ui, () => toast('Saved'));
  $$('#units button').forEach((b) => (b.onclick = async () => { s.units = b.dataset.v; await persist(); viewSettings(); }));
  $$('.zones input').forEach((inp) => (inp.onchange = async () => {
    const i = +inp.closest('tr').dataset.i, f = inp.dataset.f;
    const z = s.hrZones[i];
    if (f === 'min') {
      const v = parseInt(inp.value, 10);
      if (isNaN(v)) return toast('Enter a number');
      z.min = v;
      const sorted = s.hrZones.slice(1).every((zz, k) => zz.min > s.hrZones[k].min);
      if (!sorted) toast('Zones should go up in order');
    } else z[f] = inp.value;
    await persist();
  }));
  $('#maxhr').onchange = async (e) => { const v = parseInt(e.target.value, 10); if (v > 100) { s.maxHr = v; await persist(); } };
  $('#voice').onchange = async (e) => { s.voice = e.target.checked; await persist(); };
  $('#beeps').onchange = async (e) => { s.beeps = e.target.checked; await persist(); };
  $$('[data-pace]').forEach((inp) => (inp.onchange = async () => {
    let v = parseTime(inp.value.includes(':') ? inp.value : inp.value + ':00');
    if (!(v > 60)) return toast('Enter a pace like 8:30');
    if (s.units === 'metric') v *= 1.609344;
    s.estPace[inp.dataset.pace] = Math.round(v);
    await persist();
  }));
  $('#copylog').onclick = () => copyLog();
  $('#sim').onchange = async (e) => {
    app.sim = e.target.checked;
    await db.kvSet('sim', app.sim);
    toast('Saved');
    makeDevices();
  };
  $('#backup').onclick = async () => {
    const data = { app: 'paincave-lab', version: 2, exported: new Date().toISOString(), profiles: await db.all('profiles'), workouts: await db.all('workouts'), runs: await db.all('runs') };
    download(`paincave-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data), 'application/json');
  };
  $('#restore').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'paincave-lab') throw new Error('Not a PainCave Lab backup');
      const known = new Set([...people, ...(data.profiles || [])].map((p) => p.id));
      // Files from before profiles existed go into the current one, except records that already belong to someone.
      if (!data.profiles && !(await confirmBox(`This file is from before profiles. Restore it into ${app.profile.name}'s profile?`, 'Restore', false))) return;
      for (const p of data.profiles || []) await db.put('profiles', p);
      for (const store of ['workouts', 'runs']) {
        for (const rec of data[store] || []) {
          const profile = known.has(rec.profile) ? rec.profile : (await db.get(store, rec.id))?.profile || app.profile.id;
          await db.put(store, { ...rec, profile });
        }
      }
      if (data.settings) await saveSettings(fillSettings(data.settings));
      app.profile = await db.get('profiles', app.profile.id);
      app.settings = fillSettings(app.profile.settings);
      renderWho();
      toast(`Restored ${data.workouts?.length || 0} workouts and ${data.runs?.length || 0} runs`);
      viewSettings();
    } catch (err) { toast('Restore failed: ' + err.message); }
  };
}

// Everything the bike screens (ride.js) need from here.
const ui = { app, view, $, $$, db, saveSettings, toast, confirmBox, stat, devicePills, bindPills, launch };

boot();
