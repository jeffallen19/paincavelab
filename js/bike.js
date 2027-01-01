// Bike maths: power targets, power zones, estimated speed, and ride metrics.

import { fmtTime, trimNum } from './util.js?v=0.7.2';

export const KG_PER_LB = 0.45359237;

// Power zones by share of FTP.
export const POWER_ZONES = [
  { name: 'Z1', min: 0, color: '#8a9bb0' },
  { name: 'Z2', min: 0.6, color: '#3fa7f5' },
  { name: 'Z3', min: 0.76, color: '#4cd07d' },
  { name: 'Z4', min: 0.9, color: '#f5b83f' },
  { name: 'Z5', min: 1.05, color: '#f08a3c' },
  { name: 'Z6', min: 1.19, color: '#f5503f' },
];
export function powerZone(w, ftp) {
  let z = POWER_ZONES[0];
  for (const p of POWER_ZONES) if (Math.round((w / (ftp || 200)) * 100) >= Math.round(p.min * 100)) z = p;
  return z;
}

// One power number in a step's unit -> watts. prof = { ftp, weightKg }. The fallbacks only matter for previews:
// a ride can't start until the numbers it needs are filled in.
export function toWatts(v, unit, prof) {
  if (unit === 'ftp') return (v / 100) * (prof.ftp || 200);
  if (unit === 'wkg') return v * (prof.weightKg || 75);
  return +v;
}
export function fromWatts(w, unit, prof) {
  if (unit === 'ftp') return Math.round((w / (prof.ftp || 200)) * 100);
  if (unit === 'wkg') return Math.round((w / (prof.weightKg || 75)) * 100) / 100;
  return Math.round(w);
}

// A flattened step's watts at its start and end, or null for a free ride.
export function stepWatts(step, prof) {
  if (!step.power) return null;
  const { unit, from, to } = step.power;
  const w0 = toWatts(+from, unit, prof);
  return { w0, w1: to != null ? toWatts(+to, unit, prof) : w0 };
}

// What a workout needs from the rider's profile before it can start.
export function profileNeeds(steps) {
  const units = new Set(steps.map((s) => s.power?.unit));
  return { ftp: units.has('ftp'), weight: units.has('wkg') };
}

// Steady speed (m/s) for a power on a slope, for an average rider on the hoods. Wheel speed from the trainer
// depends on the gear in ERG mode, so distance is estimated from power instead (as Zwift does).
export function speedFor(watts, gradePct, weightKg) {
  const m = (weightKg || 75) + 8, g = 9.81;
  const F = m * g * (0.004 + gradePct / 100), k = 0.5 * 1.225 * 0.32;
  let lo = 0, hi = 30;
  for (let i = 0; i < 30; i++) {
    const v = (lo + hi) / 2;
    if ((F + k * v * v) * v > watts * 0.97) hi = v; else lo = v;
  }
  return watts > 0 || gradePct < 0 ? lo : 0;
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

// 30 s rolling average, to the 4th power.
export function normalizedPower(ws) {
  if (ws.length < 30) return ws.length ? Math.round(mean(ws)) : null;
  let sum = 0, acc = 0, n = 0;
  for (let i = 0; i < ws.length; i++) {
    sum += ws[i];
    if (i >= 30) sum -= ws[i - 30];
    if (i >= 29) { acc += (sum / 30) ** 4; n++; }
  }
  return Math.round((acc / n) ** 0.25);
}

export function rideStats(samples, ftp) {
  const ws = samples.map((s) => s.w).filter((w) => w != null);
  const cads = samples.map((s) => s.cad).filter((c) => c > 0);
  const hrs = samples.map((s) => s.hr).filter(Boolean);
  const np = normalizedPower(ws);
  const IF = ftp && np ? np / ftp : null;
  return {
    avgPower: ws.length ? Math.round(mean(ws)) : null,
    maxPower: ws.length ? Math.max(...ws) : null,
    np,
    kj: Math.round(ws.reduce((a, b) => a + b, 0) / 1000),
    IF,
    tss: IF ? Math.round((ws.length * IF * IF * 100) / 3600) : null,
    avgCad: cads.length ? Math.round(mean(cads)) : null,
    avgHr: hrs.length ? Math.round(mean(hrs)) : null,
    maxHr: hrs.length ? Math.max(...hrs) : null,
  };
}

// Planned duration and load for the workout list.
export function summarizeRide(steps, prof) {
  const ws = [];
  let open = false, sec = 0;
  for (const s of steps) {
    if (s.measure === 'open') { open = true; continue; }
    sec += s.amount;
    const w = stepWatts(s, prof) || { w0: 0, w1: 0 };
    for (let i = 0; i < s.amount; i++) ws.push(w.w0 + (w.w1 - w.w0) * (i / s.amount));
  }
  const np = normalizedPower(ws);
  const IF = prof.ftp && np ? np / prof.ftp : null;
  return { sec, open, tss: IF ? Math.round((ws.length * IF * IF * 100) / 3600) : null };
}
export function rideSummaryText(steps, prof) {
  const r = summarizeRide(steps, prof);
  return [r.sec ? fmtTime(r.sec) : '', r.open ? 'open-ended' : '', r.tss && !r.open ? `≈ ${r.tss} TSS` : ''].filter(Boolean).join(' + ').replace('+ ≈', '· ≈');
}

// Zwift-style profile: bar height is power, color is zone, ramps slope.
export function profileSvg(steps, prof, cls = '') {
  const OPEN = 900;
  const dur = (s) => (s.measure === 'open' ? OPEN : s.amount);
  const total = steps.reduce((a, s) => a + dur(s), 0) || 1;
  const all = steps.map((s) => stepWatts(s, prof));
  const top = Math.max(...all.map((w) => (w ? Math.max(w.w0, w.w1) : 0)), (prof.ftp || 200) * 0.9) * 1.05;
  let x = 0;
  const shapes = steps.map((s, i) => {
    const x0 = (x / total) * 1000;
    x += dur(s);
    const x1 = Math.max(x0 + 1, (x / total) * 1000 - 1.5);
    const w = all[i];
    const y = (v) => (100 - (v / top) * 100).toFixed(1);
    const [a, b] = w ? [w.w0, w.w1] : [top * 0.3, top * 0.3];
    const color = w ? powerZone((a + b) / 2, prof.ftp).color : '#c560e8';
    return `<polygon points="${x0.toFixed(1)},100 ${x0.toFixed(1)},${y(a)} ${x1.toFixed(1)},${y(b)} ${x1.toFixed(1)},100" fill="${color}"/>`;
  }).join('');
  return `<svg class="profile ${cls}" viewBox="0 0 1000 100" preserveAspectRatio="none">${shapes}</svg>`;
}

export const fmtWeight = (kg, imperial) => (kg ? trimNum(Math.round((imperial ? kg / KG_PER_LB : kg) * 10) / 10) : '');
