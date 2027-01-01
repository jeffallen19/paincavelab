// Workout engine: advances through flattened steps, sets incline, records 1 Hz samples,
// (bikeengine.js overrides the "sport hooks" below for the trainer)
// and snapshots itself to IndexedDB every few seconds so a crash or reload can resume.

import { db } from './db.js?v=0.7.1';
import { uid, toMeters } from './util.js?v=0.7.1';
import { stepIncrement } from './workout.js?v=0.7.1';
import { beep, speak } from './audio.js?v=0.7.1';

const SNAPSHOT_EVERY = 5; // seconds of workout time

export class Engine {
  constructor({ workout, steps, tm, hr, settings, snapshot = null }) {
    this.tm = tm;
    this.hrm = hr;
    this.settings = settings;
    this.profileId = snapshot?.profile || db.profile; // who this workout belongs to
    this.listeners = new Set();
    this.timer = null;
    if (snapshot) {
      Object.assign(this, structuredClone(snapshot.state));
      this.steps = snapshot.steps;
      this.workout = snapshot.workout;
      this.state = 'paused';
      this.pauses.push({ start: Date.now(), end: null, recovered: true });
    } else {
      this.workout = { id: workout.id, name: workout.name };
      this.steps = steps;
      this.runId = uid();
      this.state = 'ready';
      this.t = 0; // active seconds
      this.dist = 0; // meters
      this.climb = 0; // meters of positive climb from incline
      this.stepIdx = 0;
      this.stepStartT = 0;
      this.stepStartD = 0;
      this.stepStartTs = 0;
      this.extra = 0; // extension added to the current step (s or m)
      this.inclineAdj = 0; // manual incline nudge for the current step
      this.samples = [];
      this.laps = [];
      this.pauses = [];
      this.startedAt = null;
      this.lastSampleSec = -1;
      this.lastSnapshot = 0;
    }
    this.lastTick = null;
    this.lastMachineDist = null;
    this.lastBeep = null;
  }

  // Wall clock, except when the simulator runs faster than real time.
  clock() {
    const rate = window.__simRate || 1;
    return rate === 1 || !this.startedAt ? Date.now() : Math.round(this.startedAt + this.t * 1000);
  }

  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(ev) { this.listeners.forEach((f) => f(ev, this)); }

  get step() { return this.steps[this.stepIdx]; }
  get nextStep() { return this.steps[this.stepIdx + 1]; }
  get stepT() { return this.t - this.stepStartT; }
  get stepD() { return this.dist - this.stepStartD; }
  get target() { return this.step && this.step.amount != null ? this.step.amount + this.extra : null; }

  // Remaining amount of the current step in its own measure (s or m).
  get remaining() {
    const s = this.step;
    if (!s || s.measure === 'open') return null;
    return s.measure === 'time' ? this.target - this.stepT : this.target - this.stepD;
  }
  get progress() {
    const s = this.step;
    if (!s || s.measure === 'open') return 0;
    const done = s.measure === 'time' ? this.stepT : this.stepD;
    return Math.min(1, Math.max(0, done / this.target));
  }
  get currentIncline() { return (this.step?.incline || 0) + this.inclineAdj; }

  start() {
    this.state = 'running';
    this.startedAt = Date.now();
    this.stepStartTs = this.startedAt;
    this.beginStep(true);
    this.loop();
    this.emit('state');
  }

  loop() {
    clearInterval(this.timer);
    this.lastTick = performance.now();
    this.lastMachineDist = this.tm.data?.distance ?? null;
    this.timer = setInterval(() => this.tick(), 200);
  }

  pause() {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.pauses.push({ start: Date.now(), end: null });
    this.onPause();
    this.snapshot();
    this.emit('state');
  }

  resume() {
    if (this.state !== 'paused') return;
    const p = this.pauses[this.pauses.length - 1];
    if (p && !p.end) p.end = Date.now();
    this.state = 'running';
    if (!this.timer) this.loop();
    this.lastTick = performance.now();
    this.lastMachineDist = this.tm.data?.distance ?? null;
    this.applyTarget();
    this.emit('state');
  }

  // Called when restoring after a crash/reload.
  resumeFromSnapshot() {
    this.loop();
    this.applyTarget();
    this.emit('state');
  }

  skip() {
    if (this.state === 'finished') return;
    this.endStep(true);
  }

  extend() {
    const s = this.step;
    if (!s || s.measure === 'open') return;
    const inc = stepIncrement({ measure: s.measure, unit: s.unit, value: { min: s.displayAmount } });
    this.extra += s.measure === 'time' ? inc : toMeters(inc, s.unit);
    this.lastBeep = null;
    this.emit('extend');
  }

  nudgeIncline(delta) {
    this.inclineAdj = Math.round((this.inclineAdj + delta) * 10) / 10;
    this.applyTarget();
    this.emit('incline');
  }

  beginStep(first = false) {
    const s = this.step;
    this.stepStartT = this.t;
    this.stepStartD = this.dist;
    this.stepStartTs = this.clock();
    this.extra = 0;
    this.inclineAdj = 0;
    this.lastBeep = null;
    this.applyTarget();
    if (this.settings.voice) speak(this.announce(s));
    if (!first && this.settings.beeps) beep(1320, 0.35);
    this.emit('step');
  }

  announce(s) {
    if (!s) return '';
    let amt = '';
    if (s.measure === 'time') {
      const m = Math.floor(s.amount / 60), sec = Math.round(s.amount % 60);
      amt = (m ? `${m} minute${m > 1 ? 's' : ''}` : '') + (sec ? ` ${sec} seconds` : '');
    } else if (s.measure === 'distance') {
      const u = { mi: 'miles', km: 'kilometers', m: 'meters' }[s.unit] || '';
      amt = `${+(+s.displayAmount).toFixed(2)} ${s.displayAmount === 1 && s.unit === 'mi' ? 'mile' : u}`;
    }
    return `${s.name}. ${amt}. ${this.announceTarget(s)}`;
  }

  pushLap(skipped) {
    const s = this.step;
    this.laps.push({
      idx: s.idx, name: s.name, type: s.type, context: s.context, measure: s.measure,
      target: this.target, startT: this.stepStartT, endT: this.t, startD: this.stepStartD, endD: this.dist,
      startTs: this.stepStartTs, endTs: this.clock(), skipped, ...this.lapExtra(),
    });
  }

  endStep(skipped = false) {
    this.pushLap(skipped);
    if (this.stepIdx >= this.steps.length - 1) { this.finish(); return; }
    this.stepIdx++;
    this.beginStep();
    this.snapshot();
  }

  tick() {
    const now = performance.now();
    const rate = window.__simRate || 1;
    const dt = Math.min(5 * rate, ((now - this.lastTick) / 1000) * rate);
    this.lastTick = now;
    const d = this.tm.data || {};
    const dd = this.distanceDelta(d, dt, rate);
    if (this.state !== 'running') { this.emit('tick'); return; }

    this.t += dt;
    this.dist += dd;
    this.onRunningTick(d, dt, dd);

    const hr = this.heartRate();
    while (this.lastSampleSec < Math.floor(this.t)) {
      this.lastSampleSec++;
      this.samples.push({
        t: this.lastSampleSec, ts: this.clock(), d: Math.round(this.dist * 10) / 10,
        hr, s: this.stepIdx, ...this.sampleExtra(d),
      });
    }

    this.cues();
    const rem = this.remaining;
    if (rem != null && rem <= 0) this.endStep(false);
    if (this.t - this.lastSnapshot >= SNAPSHOT_EVERY) this.snapshot();
    this.emit('tick');
  }

  // ----- Sport hooks (treadmill versions) -----
  get sport() { return 'run'; }

  // Distance: prefer the treadmill's own odometer; fall back to integrating belt speed.
  distanceDelta(d, dt, rate) {
    let dd = 0;
    if (d.distance != null) {
      if (this.lastMachineDist != null && d.distance >= this.lastMachineDist && d.distance - this.lastMachineDist < 100 * rate) {
        dd = d.distance - this.lastMachineDist;
      }
      this.lastMachineDist = d.distance;
    } else if (d.speed) {
      dd = d.speed * dt;
    }
    return dd;
  }
  onRunningTick(d, dt, dd) {
    const inc = d.incline ?? this.currentIncline;
    if (inc > 0) this.climb += (dd * inc) / 100;
  }
  sampleExtra(d) {
    return {
      v: d.speed != null ? Math.round(d.speed * 1000) / 1000 : null,
      inc: d.incline ?? null, alt: Math.round(this.climb * 10) / 10,
    };
  }
  lapExtra() { return { incline: this.currentIncline }; }
  runExtra() { return {}; }
  stateKeys() { return []; }
  announceTarget(s) { return `Incline ${s.incline} percent.`; }
  // Send the current step's target to the machine.
  applyTarget() {
    if (!this.step) return;
    this.tm.setIncline(this.currentIncline).catch((e) => console.warn('incline', e));
  }
  onPause() {}
  release() { this.tm.setIncline(0).catch(() => {}); }

  heartRate() {
    const fresh = (ts) => ts && performance.now() - ts < 5000;
    if (this.hrm && fresh(this.hrm.ts)) return this.hrm.hr;
    if (this.tm.data?.hr && fresh(this.tm.data.ts)) return this.tm.data.hr;
    return null;
  }

  // Seconds left in this step (for distance steps, at the current belt speed).
  secondsLeft() {
    const s = this.step, rem = this.remaining;
    if (rem == null) return null;
    if (s.measure === 'time') return rem;
    const v = this.tm.data?.speed;
    return v > 0.5 ? rem / v : null;
  }

  cues() {
    if (!this.settings.beeps) return;
    const sl = this.secondsLeft();
    if (sl == null) return;
    const n = Math.ceil(sl);
    if (n >= 1 && n <= 3 && this.lastBeep !== n) {
      this.lastBeep = n;
      beep(880, 0.15);
    }
  }

  finish() {
    clearInterval(this.timer);
    this.timer = null;
    const p = this.pauses[this.pauses.length - 1];
    if (p && !p.end) p.end = Date.now();
    this.state = 'finished';
    this.endedAt = this.clock();
    this.release();
    if (this.settings.voice) speak('Workout complete. Nice work.');
    this.emit('state');
  }

  // End early: close the current step as a lap, then finish.
  stop() {
    if (this.state === 'finished') return;
    if (this.step && (this.t - this.stepStartT > 1 || this.dist - this.stepStartD > 5)) {
      this.pushLap(true);
    }
    this.finish();
  }

  toRun() {
    const hrs = this.samples.map((s) => s.hr).filter(Boolean);
    return {
      id: this.runId,
      profile: this.profileId,
      workoutId: this.workout.id,
      name: this.workout.name,
      startedAt: this.startedAt,
      endedAt: this.endedAt || Date.now(),
      activeSec: Math.round(this.t),
      distance: this.dist,
      climb: this.climb,
      avgHr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null,
      maxHr: hrs.length ? Math.max(...hrs) : null,
      samples: this.samples,
      laps: this.laps,
      pauses: this.pauses,
      steps: this.steps,
      sim: this.tm.name.startsWith('Simulated'),
      sport: this.sport,
      ...this.runExtra(),
    };
  }

  async save() {
    const run = this.toRun();
    await db.put('runs', run);
    await db.kvDel('activeRun');
    return run;
  }

  discard() { clearInterval(this.timer); this.timer = null; return db.kvDel('activeRun'); }

  snapshot() {
    this.lastSnapshot = this.t;
    if (this.state === 'finished' || this.state === 'ready') return;
    const keys = ['runId', 't', 'dist', 'climb', 'stepIdx', 'stepStartT', 'stepStartD', 'stepStartTs', 'extra', 'inclineAdj',
      'samples', 'laps', 'pauses', 'startedAt', 'lastSampleSec', 'lastSnapshot', ...this.stateKeys()];
    const state = {};
    for (const k of keys) state[k] = this[k];
    db.kvSet('activeRun', { sport: this.sport, profile: this.profileId, state, steps: this.steps, workout: this.workout, savedAt: Date.now() }).catch((e) => console.warn(e));
  }
}
