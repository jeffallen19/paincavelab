// Trail runs: a recorded run turned into an elevation profile, and the engine that replays its hills on the treadmill.
//
// A trail is saved as a workout with a `trail` field, so it is listed, backed up and deleted like any other:
//   trail = { start, distance, gap, elev: number[], time: number[]|null }
//     elev  smoothed elevation in meters, one value every `gap` meters
//     time  moving seconds to reach each of those points, or null if the file had no times

import { Engine } from './engine.js?v=0.7.2';
import { newStep } from './workout.js?v=0.7.2';
import { uid, M_PER_MI, M_PER_KM, clamp } from './util.js?v=0.7.2';

const GAP = 10; // meters between profile points
const STANDING = 0.4; // m/s; slower than this on the trail counts as a stop
const LOOK_S = 6; // the deck takes a moment to tilt, so aim for the ground this many seconds ahead
const MIN_CHANGE = 0.5; // % incline worth moving the deck for
const MIN_WAIT = 3; // seconds between incline changes

// ---------------- Building the profile ----------------

export function makeTrail({ start, points }) {
  const distance = points[points.length - 1].d;
  if (distance < 200) throw new Error('This activity is too short to run.');
  const withElev = points.filter((p) => p.e != null);
  if (withElev.length < 2) throw new Error('This file has no elevation in it, so there are no hills to copy.');

  const timed = points.every((p) => p.t != null);
  if (timed) {
    let moving = 0;
    points.forEach((p, i) => {
      if (i) {
        const dt = p.t - points[i - 1].t, dd = p.d - points[i - 1].d;
        if (dt > 0 && dd / dt >= STANDING) moving += dt;
      }
      p.m = moving;
    });
  }
  const n = Math.floor(distance / GAP) + 1;
  const raw = resample(withElev, 'e', n);
  // GPS and barometer readings jitter by a meter or two, which over 10 m would look like a steep hill.
  // Smooth only as much as this recording needs, so short climbs and dips survive.
  const elev = smoothing(raw).reduce(blur, median(raw, 1)).map((v) => Math.round(v * 100) / 100);
  const time = timed && points[points.length - 1].m > 0 ? resample(points, 'm', n).map(Math.round) : null;
  return { start, distance: (n - 1) * GAP, gap: GAP, elev, time };
}

// Moving averages to apply, as points on each side. Noise is judged from how much neighbouring points zigzag, and the
// lightest option that keeps the leftover error in the slope to about 1.5% wins.
function smoothing(v) {
  const zigzag = v.slice(2).map((e, i) => Math.abs(e - 2 * v[i + 1] + v[i])).sort((a, b) => a - b);
  const noise = ((zigzag[zigzag.length >> 1] || 0) * 1.4826) / Math.sqrt(6);
  const left = (w, passes) => ((noise * Math.sqrt(2 / w ** (passes === 1 ? 2 : 3))) / GAP) * 100;
  if (left(3, 1) <= 1.5) return [1];
  const r = [1, 2].find((k) => left(2 * k + 1, 2) <= 1.5) || 3;
  return [r, r];
}

function resample(points, key, n) {
  const out = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const d = i * GAP;
    while (j < points.length - 2 && points[j + 1].d < d) j++;
    const a = points[j], b = points[j + 1];
    const f = b.d > a.d ? clamp((d - a.d) / (b.d - a.d), 0, 1) : 0;
    out.push(a[key] + (b[key] - a[key]) * f);
  }
  return out;
}
function median(v, r) {
  return v.map((_, i) => {
    const w = v.slice(Math.max(0, i - r), i + r + 1).sort((a, b) => a - b);
    return (w[(w.length - 1) >> 1] + w[w.length >> 1]) / 2;
  });
}
// Moving average. The window shrinks near the ends so it stays centred and the slope there isn't flattened.
function blur(v, r) {
  return v.map((_, i) => {
    const k = Math.min(r, i, v.length - 1 - i);
    let sum = 0;
    for (let j = i - k; j <= i + k; j++) sum += v[j];
    return sum / (2 * k + 1);
  });
}

export function trailWorkout(track) {
  const trail = makeTrail(track);
  return {
    id: uid(), name: track.name.slice(0, 80), notes: '', trail,
    blocks: [newStep({ type: 'trail', value: { min: trail.distance, max: null }, unit: 'm', incline: 0 })],
    created: Date.now(), updated: Date.now(),
  };
}

// ---------------- Reading the profile ----------------

const at = (arr, gap, d) => {
  const x = clamp(d / gap, 0, arr.length - 1), i = Math.min(Math.floor(x), arr.length - 2);
  return arr[i] + (arr[i + 1] - arr[i]) * (x - i);
};
export const elevAt = (trail, d) => at(trail.elev, trail.gap, d);
export const timeAt = (trail, d) => (trail.time ? at(trail.time, trail.gap, d) : null);

// Average slope in % between two distances.
export function gradeBetween(trail, a, b) {
  a = clamp(a, 0, trail.distance);
  b = clamp(b, 0, trail.distance);
  if (b - a < 1) { a = Math.max(0, trail.distance - trail.gap); b = trail.distance; }
  return ((elevAt(trail, b) - elevAt(trail, a)) / (b - a)) * 100;
}

// Climb and descent on the trail, and the climb the treadmill will give at this hill strength.
export function trailStats(trail, { from = 0, to = trail.distance, scale = 1, range = { min: -3, max: 15 } } = {}) {
  let gain = 0, loss = 0, deckGain = 0, steepest = 0;
  for (let d = from; d < to - 1; d += trail.gap) {
    const e = Math.min(to, d + trail.gap), g = gradeBetween(trail, d, e), rise = (g / 100) * (e - d);
    if (rise > 0) gain += rise; else loss -= rise;
    deckGain += (Math.max(0, clamp(g * scale, range.min, range.max)) / 100) * (e - d);
    steepest = Math.max(steepest, g);
  }
  const sec = trail.time ? timeAt(trail, to) - timeAt(trail, from) : null;
  return { gain, loss, deckGain, steepest, sec };
}

// Steepness bands, each from `min` % up. All downhills share one. Neighbouring colors were checked to stay apart with
// color-blind vision on the dark background.
export const BANDS = [
  { min: -Infinity, kind: 'down', label: 'Downhill', color: '#6b7684' },
  { min: -1.5, kind: 'flat', label: 'Flat', color: '#3bb57c' },
  { min: 1.5, kind: 'up', label: 'Up to 4%', color: '#f5d657' },
  { min: 4, kind: 'up', label: '4–8%', color: '#f0903a' },
  { min: 8, kind: 'up', label: '8–12%', color: '#e0364f' },
  { min: 12, kind: 'up', label: '12%+', color: '#9a50e0' },
];
export const KINDS = { up: 'Climb', flat: 'Flat', down: 'Downhill' };
const bandOf = (grade) => [...BANDS].reverse().find((b) => grade >= b.min);
const slopeAt = (trail, d) => gradeBetween(trail, d - 5, d + 15);

// The color for a whole hill, by its average slope.
export function hillColor(trail, h) {
  const b = bandOf(gradeBetween(trail, h.from, h.to));
  return (b.kind === h.kind ? b : BANDS.find((x) => x.kind === h.kind)).color;
}

// Stretches that share a steepness band, for the chart: [{ color, from, to }]
export function bands(trail) {
  const out = [];
  for (let d = 0; d < trail.distance; d += trail.gap) {
    const { color } = bandOf(slopeAt(trail, d)), last = out[out.length - 1];
    if (last?.color === color) last.to = d + trail.gap;
    else out.push({ color, from: d, to: d + trail.gap });
  }
  return out;
}

// Split the trail into climbs, descents and flat ground: [{ kind, from, to }]. Stretches shorter than `min` meters are
// folded into the one before, so the text on the run screen doesn't flicker.
export function hills(trail, min = 30) {
  const out = [];
  for (let d = 0; d < trail.distance; d += trail.gap) {
    const kind = bandOf(slopeAt(trail, d)).kind;
    const last = out[out.length - 1];
    if (last?.kind === kind) last.to = d + trail.gap;
    else out.push({ kind, from: d, to: d + trail.gap });
  }
  return out.reduce((acc, h) => {
    const last = acc[acc.length - 1];
    if (last && (h.to - h.from < min || h.kind === last.kind)) last.to = h.to;
    else acc.push({ ...h });
    return acc;
  }, []);
}

// ---------------- Running it ----------------

// One step per mile or km, so every split becomes a lap.
export function trailSteps(trail, { from, to }, settings) {
  const metric = settings.units === 'metric';
  const size = metric ? M_PER_KM : M_PER_MI, unit = metric ? 'km' : 'mi';
  const cuts = [from];
  for (let d = from + size; d < to - 50; d += size) cuts.push(d);
  cuts.push(to);
  return cuts.slice(0, -1).map((a, i) => ({
    idx: i, nodeId: 'trail', type: 'trail', name: `${metric ? 'Kilometer' : 'Mile'} ${i + 1}`,
    measure: 'distance', amount: cuts[i + 1] - a, unit, displayAmount: (cuts[i + 1] - a) / size,
    incline: 0, context: '', isBetween: false, at: a,
  }));
}

export class TrailEngine extends Engine {
  constructor(opts) {
    super(opts);
    if (opts.snapshot) {
      this.plan = this.workout.plan;
      this.trail = this.workout.trail;
    } else {
      // Kept with the workout so an interrupted run can be picked up again.
      const { trail, plan } = opts.workout; // plan = { from, to, scale }
      Object.assign(this.workout, { trail, plan });
      this.trail = trail;
      this.plan = plan;
      this.adj = 0; // − / + for the rest of the run
      this.alt = elevAt(trail, plan.from);
      this.stepStartClimb = 0;
    }
    this.deck = null; // incline last asked for
    this.deckT = -Infinity;
  }

  get pos() { return clamp((this.step?.at ?? this.plan.from) + this.stepD, 0, this.plan.to); }
  get left() { return Math.max(0, this.plan.to - this.pos); }
  get trailGrade() { return gradeBetween(this.trail, this.pos - 10, this.pos + 20); }

  // What the deck should be at now. Rounded to half a percent.
  wanted() {
    const look = Math.max(20, (this.tm.data?.speed || 0) * LOOK_S);
    const g = gradeBetween(this.trail, this.pos, Math.min(this.plan.to, this.pos + look)) * this.plan.scale + this.adj;
    const { min, max } = this.tm.inclineRange;
    return clamp(Math.round(g * 2) / 2, min, max);
  }
  get currentIncline() { return this.deck ?? this.wanted(); }

  applyTarget() {
    if (!this.step || this.state !== 'running') return;
    this.deck = this.wanted();
    this.deckT = this.t;
    this.sending = true;
    this.tm.setIncline(this.deck).catch((e) => console.warn('incline', e)).finally(() => { this.sending = false; });
  }
  onRunningTick(d, dt, dd) {
    super.onRunningTick(d, dt, dd);
    this.alt += (dd * (d.incline ?? this.currentIncline)) / 100;
    if (!this.sending && this.t - this.deckT >= MIN_WAIT && Math.abs(this.wanted() - this.deck) >= MIN_CHANGE) this.applyTarget();
  }

  beginStep(first) {
    this.stepStartClimb = this.climb;
    this.stepStartAlt = this.alt;
    super.beginStep(first);
  }
  nudgeIncline(delta) {
    this.adj = clamp(this.adj + delta, -5, 5);
    this.applyTarget();
    this.emit('incline');
  }
  extend() {}
  cues() {} // no countdown before each mile

  announce(s) {
    const metric = s.unit === 'km';
    const { gain } = trailStats(this.trail, { from: s.at, to: s.at + s.amount });
    return `${s.name}. ${Math.round(metric ? gain : gain * 3.28084)} ${metric ? 'meters' : 'feet'} of climbing.`;
  }

  // Seconds ahead (+) or behind (−) the original run, counting only the ground actually covered.
  ahead() {
    if (!this.trail.time || this.stepD <= 0) return null;
    const over = (a, b) => timeAt(this.trail, b) - timeAt(this.trail, a);
    const then = this.laps.reduce((sum, l) => sum + over(this.steps[l.idx].at, this.steps[l.idx].at + l.endD - l.startD), 0);
    return then + over(this.step.at, this.pos) - this.t;
  }

  sampleExtra(d) { return { ...super.sampleExtra(d), alt: Math.round(this.alt * 10) / 10 }; }
  lapExtra() {
    return { incline: this.stepD > 1 ? Math.round(((this.alt - this.stepStartAlt) / this.stepD) * 1000) / 10 : 0, climb: this.climb - this.stepStartClimb };
  }
  runExtra() { return { trail: { ...this.plan } }; }
  stateKeys() { return ['adj', 'alt', 'stepStartClimb', 'stepStartAlt']; }
}
