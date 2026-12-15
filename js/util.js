// Units, formatting and small helpers.

export const APP_VERSION = '0.3.0';

export const M_PER_MI = 1609.344;
export const M_PER_KM = 1000;

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function toMeters(value, unit) {
  if (unit === 'mi') return value * M_PER_MI;
  if (unit === 'km') return value * M_PER_KM;
  return value; // 'm'
}

// Seconds -> "m:ss" or "h:mm:ss"
export function fmtTime(sec, { tenths = false } = {}) {
  if (sec == null || !isFinite(sec)) return '--:--';
  const neg = sec < 0;
  sec = Math.abs(sec);
  const s = tenths ? sec : Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const pad = (n) => String(n).padStart(2, '0');
  const out = h ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
  return neg ? '-' + out : out;
}

// Parse "1:30", "90", "1:02:00", "5m", "45s"
export function parseTime(str) {
  str = String(str).trim().toLowerCase();
  if (!str) return NaN;
  if (/^\d+(\.\d+)?m(in)?$/.test(str)) return parseFloat(str) * 60;
  if (/^\d+(\.\d+)?s(ec)?$/.test(str)) return parseFloat(str);
  const parts = str.split(':').map(Number);
  if (parts.some((p) => isNaN(p))) return NaN;
  if (parts.length === 1) return parts[0] * 60; // bare number = minutes
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function unitSystem(settings) {
  return settings?.units === 'metric' ? 'metric' : 'imperial';
}

// Distance in meters -> display string in the user's system.
export function fmtDist(m, settings, digits = 2) {
  if (m == null || !isFinite(m)) return '--';
  return unitSystem(settings) === 'metric'
    ? (m / M_PER_KM).toFixed(digits) + ' km'
    : (m / M_PER_MI).toFixed(digits) + ' mi';
}
export function distNum(m, settings, digits = 2) {
  if (m == null || !isFinite(m)) return '--';
  return unitSystem(settings) === 'metric' ? (m / M_PER_KM).toFixed(digits) : (m / M_PER_MI).toFixed(digits);
}
export const distUnit = (settings) => (unitSystem(settings) === 'metric' ? 'km' : 'mi');

// Speed m/s -> pace "m:ss" per mi/km
export function fmtPace(mps, settings) {
  if (!mps || mps < 0.3) return '--:--';
  const per = unitSystem(settings) === 'metric' ? M_PER_KM : M_PER_MI;
  return fmtTime(per / mps);
}
export const paceUnit = (settings) => (unitSystem(settings) === 'metric' ? '/km' : '/mi');

export function fmtSpeed(mps, settings) {
  if (mps == null) return '--';
  return unitSystem(settings) === 'metric' ? (mps * 3.6).toFixed(1) : (mps * 2.236936).toFixed(1);
}
export const speedUnit = (settings) => (unitSystem(settings) === 'metric' ? 'km/h' : 'mph');

export function fmtElev(m, settings) {
  if (m == null) return '--';
  return unitSystem(settings) === 'metric' ? Math.round(m) + ' m' : Math.round(m * 3.28084) + ' ft';
}

// A step amount as written by the user, e.g. "400 m", "2–3 mi", "1:30"
export function fmtAmount(measure, val, unit) {
  if (measure === 'open') return 'open';
  const f = (v) => (measure === 'time' ? fmtTime(v) : trimNum(v));
  const body = val.max != null && val.max !== val.min ? `${f(val.min)}–${f(val.max)}` : f(val.min);
  return measure === 'time' ? body : `${body} ${unit}`;
}
export const trimNum = (v) => String(+(+v).toFixed(3));

export function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function download(filename, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
