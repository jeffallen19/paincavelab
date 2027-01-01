// Canvas charts: heart rate over the workout, colored by zone, with optional pace/speed line.

import { fmtTime } from './util.js?v=0.7.2';
import { typeInfo } from './workout.js?v=0.7.2';
import { powerZone } from './bike.js?v=0.7.2';

export function zoneOf(hr, zones) {
  if (!hr) return -1;
  let z = 0;
  for (let i = 0; i < zones.length; i++) if (hr >= zones[i].min) z = i;
  return z;
}

function setup(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, rect.width), h = Math.max(10, rect.height);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

// opts: { samples, xMax (seconds), zones, maxHr, laps?: [{startT,endT,type}], speed?: bool, compact?: bool }
export function drawHr(canvas, opts) {
  const { ctx, w, h } = setup(canvas);
  const { samples, zones } = opts;
  const xMax = Math.max(60, opts.xMax || (samples.length ? samples[samples.length - 1].t : 60));
  const padL = 40, padR = opts.speed ? 44 : 10, padT = 8, padB = 20;
  const pw = w - padL - padR, ph = h - padT - padB;
  const hrs = samples.map((s) => s.hr).filter(Boolean);
  const lo = Math.min(zones[1]?.min - 25 || 90, hrs.length ? Math.min(...hrs) - 5 : 999);
  const hi = Math.max(opts.maxHr || 190, hrs.length ? Math.max(...hrs) + 5 : 0);
  const yHr = (v) => padT + ph - ((v - lo) / (hi - lo)) * ph;
  const x = (t) => padL + (t / xMax) * pw;

  // Lap shading (history view)
  if (opts.laps) {
    for (const l of opts.laps) {
      ctx.fillStyle = typeInfo(l.type).color + '22';
      ctx.fillRect(x(l.startT), padT, Math.max(1, x(l.endT) - x(l.startT)), ph);
    }
  }
  // Zone bands
  zones.forEach((z, i) => {
    const top = i + 1 < zones.length ? zones[i + 1].min : hi;
    const bot = Math.max(lo, z.min);
    if (top <= lo) return;
    ctx.fillStyle = z.color + '1f';
    ctx.fillRect(padL, yHr(Math.min(top, hi)), pw, yHr(bot) - yHr(Math.min(top, hi)));
    if (z.min > lo && z.min < hi) {
      ctx.strokeStyle = z.color + '55';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, yHr(z.min)); ctx.lineTo(padL + pw, yHr(z.min)); ctx.stroke();
      ctx.fillStyle = '#9aa7b8';
      ctx.font = '11px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(z.min, padL - 6, yHr(z.min) + 4);
    }
  });

  // Time axis
  ctx.fillStyle = '#7d8a9c';
  ctx.font = '11px -apple-system, system-ui, sans-serif';
  ctx.textAlign = 'center';
  const stepT = [60, 300, 600, 900, 1800, 3600].find((s) => xMax / s <= 8) || 3600;
  for (let t = stepT; t < xMax; t += stepT) ctx.fillText(fmtTime(t), x(t), h - 5);

  // Speed line (history)
  if (opts.speed) {
    const vs = samples.map((s) => s.v).filter((v) => v != null);
    if (vs.length) {
      const vmax = Math.max(...vs) * 1.1 || 1;
      const yV = (v) => padT + ph - (v / vmax) * ph;
      ctx.strokeStyle = '#ffffff55';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (const s of samples) {
        if (s.v == null) { started = false; continue; }
        if (!started) { ctx.moveTo(x(s.t), yV(s.v)); started = true; } else ctx.lineTo(x(s.t), yV(s.v));
      }
      ctx.stroke();
      ctx.fillStyle = '#ffffff88';
      ctx.textAlign = 'left';
      ctx.fillText('speed', padL + pw + 6, padT + 10);
    }
  }

  // HR line, segment colored by zone
  ctx.lineWidth = opts.compact ? 2.5 : 2;
  ctx.lineJoin = 'round';
  let prev = null;
  for (const s of samples) {
    if (!s.hr) { prev = null; continue; }
    if (prev) {
      ctx.strokeStyle = zones[zoneOf(s.hr, zones)]?.color || '#fff';
      ctx.beginPath();
      ctx.moveTo(x(prev.t), yHr(prev.hr));
      ctx.lineTo(x(s.t), yHr(s.hr));
      ctx.stroke();
    }
    prev = s;
  }
  // "now" marker
  if (opts.now != null) {
    ctx.strokeStyle = '#ffffffaa';
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(x(opts.now), padT); ctx.lineTo(x(opts.now), padT + ph); ctx.stroke();
    ctx.setLineDash([]);
  }
}

// Ride graph: planned power as blocks (colored by zone, ramps slope), ridden power as a line.
// opts: { samples, segments: [{t0,t1,w0,w1,done}], xMax, ftp, now? }
export function drawRide(canvas, opts) {
  const { ctx, w, h } = setup(canvas);
  const { samples, segments, ftp } = opts;
  const xMax = Math.max(60, opts.xMax);
  const padL = 40, padR = 10, padT = 8, padB = 20;
  const pw = w - padL - padR, ph = h - padT - padB;
  let top = (ftp || 150) * 1.1;
  for (const s of segments) top = Math.max(top, (s.w0 || 0) * 1.1, (s.w1 || 0) * 1.1);
  for (const s of samples) if (s.w > top) top = s.w;
  const x = (t) => padL + (Math.min(t, xMax) / xMax) * pw;
  const y = (v) => padT + ph - (v / top) * ph;

  for (const s of segments) {
    const free = s.w0 == null;
    const a = free ? top * 0.12 : s.w0, b = free ? a : s.w1;
    ctx.globalAlpha = s.done ? 0.35 : 0.6;
    ctx.fillStyle = free ? '#c560e8' : powerZone((a + b) / 2, ftp).color;
    ctx.beginPath();
    const x0 = x(s.t0), x1 = Math.max(x0 + 1, x(s.t1) - 1.5);
    ctx.moveTo(x0, padT + ph); ctx.lineTo(x0, y(a)); ctx.lineTo(x1, y(b)); ctx.lineTo(x1, padT + ph);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.font = '11px -apple-system, system-ui, sans-serif';
  if (ftp) {
    ctx.strokeStyle = '#ffffff55';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    ctx.beginPath(); ctx.moveTo(padL, y(ftp)); ctx.lineTo(padL + pw, y(ftp)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#9aa7b8';
    ctx.textAlign = 'right';
    ctx.fillText('FTP', padL - 6, y(ftp) + 4);
  }
  ctx.fillStyle = '#7d8a9c';
  ctx.textAlign = 'center';
  const stepT = [60, 300, 600, 900, 1800, 3600].find((s) => xMax / s <= 8) || 3600;
  for (let t = stepT; t < xMax; t += stepT) ctx.fillText(fmtTime(t), x(t), h - 5);

  // Ridden power: average over about a pixel, at least 3 s, so long rides stay readable.
  const n = Math.max(3, Math.round(xMax / pw));
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let pen = false;
  for (let i = 0; i < samples.length; i += n) {
    const g = samples.slice(i, i + n).map((s) => s.w).filter((v) => v != null);
    if (!g.length) { pen = false; continue; }
    const v = g.reduce((a, b) => a + b, 0) / g.length, px = x(samples[Math.min(samples.length - 1, i + (n >> 1))].t);
    if (pen) ctx.lineTo(px, y(v)); else ctx.moveTo(px, y(v));
    pen = true;
  }
  ctx.stroke();
  if (opts.now != null) {
    ctx.strokeStyle = '#ffffffaa';
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(x(opts.now), padT); ctx.lineTo(x(opts.now), padT + ph); ctx.stroke();
    ctx.setLineDash([]);
  }
}
