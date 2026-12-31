// The workout engine for the bike: power targets instead of incline.

import { Engine } from './engine.js?v=0.5.0';
import { stepWatts, speedFor, rideStats } from './bike.js?v=0.5.0';

const COAST_WATTS = 15; // below this for COAST_SEC, ERG lets go so you can start pedalling again
const COAST_SEC = 3;

export class BikeEngine extends Engine {
  constructor(opts) {
    super(opts);
    if (!opts.snapshot) {
      this.ftp = opts.settings.ftp;
      this.weightKg = opts.settings.weightKg;
      this.bias = 1; // intensity for the whole workout
      this.wkgAdj = 0; // nudge for W/kg steps
      this.grade = 0; // slope when there's no power target
      this.erg = true;
      this.v = 0; // estimated speed, m/s
    }
    this.lowT = COAST_SEC; // start released until there is some power
  }

  get sport() { return 'bike'; }
  get profile() { return { ftp: this.ftp, weightKg: this.weightKg }; }
  get isErg() { return this.erg && !!this.step?.power; }
  get coasting() { return this.lowT >= COAST_SEC; }

  // Watts a step asks for, with today's adjustments. frac = how far through a ramp (0..1).
  wattsAt(step, frac) {
    const w = stepWatts(step, this.profile);
    if (!w) return null;
    const base = w.w0 + (w.w1 - w.w0) * frac;
    return Math.max(0, Math.round(step.power.unit === 'wkg' ? base + this.wkgAdj * this.weightKg : base * this.bias));
  }
  get targetWatts() {
    const s = this.step;
    if (!s) return null;
    // A ramp finishes in its planned time; extending the step holds the final power.
    return this.wattsAt(s, s.measure === 'time' ? Math.min(1, this.stepT / s.amount) : 0);
  }

  applyTarget() {
    if (!this.step || this.state !== 'running') return;
    if (!this.isErg) this.tm.setGrade(this.grade);
    else if (this.coasting) this.tm.setGrade(0);
    else this.tm.setPower(this.targetWatts);
  }

  // − / + : slope with no power target, W/kg on W/kg steps, otherwise the intensity of the whole workout.
  nudge(dir) {
    if (!this.isErg) this.grade = Math.min(15, Math.max(-5, this.grade + dir * 0.5));
    else if (this.step.power.unit === 'wkg') this.wkgAdj = Math.round((this.wkgAdj + dir * 0.1) * 10) / 10;
    else this.bias = Math.min(1.5, Math.max(0.5, Math.round((this.bias + dir * 0.02) * 100) / 100));
    this.applyTarget();
    this.emit('target');
  }
  toggleErg() { this.erg = !this.erg; this.applyTarget(); this.emit('target'); }

  // Readings older than 5 s mean the trainer has dropped out.
  live() {
    const d = this.tm.data || {};
    const ok = d.ts && performance.now() - d.ts < 5000;
    return { power: ok ? d.power : null, cadence: ok ? d.cadence : null };
  }

  distanceDelta(d, dt) {
    const w = this.live().power ?? 0;
    const goal = speedFor(w, this.isErg ? 0 : this.grade, this.weightKg);
    this.v += (goal - this.v) * (1 - Math.exp(-dt / 8));
    if (this.v < 0.05) this.v = 0;
    return this.v * dt;
  }
  onRunningTick(d, dt, dd) {
    const w = this.live().power;
    this.lowT = w != null && w >= COAST_WATTS ? 0 : this.lowT + dt;
    if (!this.isErg && this.grade > 0) this.climb += (dd * this.grade) / 100;
    this.applyTarget(); // follows ramps; the trainer ignores repeats of the same value
  }
  sampleExtra() {
    const { power, cadence } = this.live();
    return { v: Math.round(this.v * 1000) / 1000, w: power, cad: cadence, tw: this.isErg ? this.targetWatts : null, alt: Math.round(this.climb * 10) / 10 };
  }
  lapExtra() {
    const s = this.step;
    return this.isErg ? { w0: this.wattsAt(s, 0), w1: this.targetWatts } : { w0: null, w1: null };
  }
  runExtra() { return { ftp: this.ftp, weightKg: this.weightKg, ...rideStats(this.samples, this.ftp) }; }
  stateKeys() { return ['ftp', 'weightKg', 'bias', 'wkgAdj', 'grade', 'erg', 'v']; }

  announceTarget(s) {
    if (!s.power) return '';
    const a = this.wattsAt(s, 0), b = this.wattsAt(s, 1);
    return (a === b ? `${a} watts.` : `${a} to ${b} watts.`) + (s.cadence ? ` ${s.cadence} R P M.` : '');
  }
  onPause() { this.release(); }
  release() { this.lowT = COAST_SEC; this.tm.setGrade(0); }
}
