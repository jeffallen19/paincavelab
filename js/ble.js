// Bluetooth: FTMS treadmill (Wahoo KICKR RUN) and a standard heart rate strap.
// Also a simulator so the app can be tried without hardware (Settings > Simulator, or ?sim in the URL).

const FTMS = 0x1826;
const TREADMILL_DATA = 0x2acd;
const CONTROL_POINT = 0x2ad9;
const INCLINE_RANGE = 0x2ad5;
const MACHINE_STATUS = 0x2ada;
const HR_SERVICE = 0x180d;
const HR_MEASUREMENT = 0x2a37;

class Emitter {
  constructor() { this.l = {}; }
  on(e, f) { (this.l[e] ||= new Set()).add(f); return () => this.l[e].delete(f); }
  emit(e, ...a) { this.l[e]?.forEach((f) => { try { f(...a); } catch (err) { console.error(err); } }); }
}

export const bleSupported = () => !!navigator.bluetooth;

// ---------- Treadmill ----------

export class Treadmill extends Emitter {
  constructor() {
    super();
    this.device = null;
    this.status = 'disconnected'; // disconnected | connecting | connected | reconnecting
    this.data = { speed: null, distance: null, incline: null, hr: null, ts: 0 };
    this.inclineRange = { min: -3, max: 15, inc: 0.5 };
    this.cp = null;
    this.hasControl = false;
    this.pending = null;
    this.queue = Promise.resolve();
    this.targetIncline = null;
    this.lastError = '';
  }

  get name() { return this.device?.name || 'Treadmill'; }

  setStatus(s) { this.status = s; this.emit('status', s); }

  async pick() {
    this.manualDisconnect = false;
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [FTMS] }, { namePrefix: 'KICKR RUN' }, { namePrefix: 'KICKR' }],
      optionalServices: [FTMS],
    });
    this.device.addEventListener('gattserverdisconnected', () => this.onDisconnect());
    await this.connect();
  }

  async connect() {
    if (!this.device) return;
    this.setStatus(this.status === 'reconnecting' ? 'reconnecting' : 'connecting');
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(FTMS);
    const data = await svc.getCharacteristic(TREADMILL_DATA);
    this._onData ||= (e) => this.onData(e.target.value);
    data.removeEventListener('characteristicvaluechanged', this._onData);
    data.addEventListener('characteristicvaluechanged', this._onData);
    await data.startNotifications();
    try {
      const r = await (await svc.getCharacteristic(INCLINE_RANGE)).readValue();
      this.inclineRange = { min: r.getInt16(0, true) / 10, max: r.getInt16(2, true) / 10, inc: r.getUint16(4, true) / 10 || 0.5 };
    } catch { /* optional */ }
    try {
      const st = await svc.getCharacteristic(MACHINE_STATUS);
      this._onSt ||= (e) => this.emit('machineStatus', e.target.value);
      st.removeEventListener('characteristicvaluechanged', this._onSt);
      st.addEventListener('characteristicvaluechanged', this._onSt);
      await st.startNotifications();
    } catch { /* optional */ }
    try {
      this.cp = await svc.getCharacteristic(CONTROL_POINT);
      this._onCp ||= (e) => this.onCpResponse(e.target.value);
      this.cp.removeEventListener('characteristicvaluechanged', this._onCp);
      this.cp.addEventListener('characteristicvaluechanged', this._onCp);
      await this.cp.startNotifications();
      this.hasControl = false;
      await this.requestControl();
    } catch (err) {
      this.lastError = 'Incline control not available: ' + err.message;
      this.cp = null;
    }
    this.retries = 0;
    this.setStatus('connected');
    if (this.targetIncline != null) this.setIncline(this.targetIncline).catch(() => {});
  }

  onDisconnect() {
    this.hasControl = false;
    this.cp = null;
    if (this.manualDisconnect) { this.setStatus('disconnected'); return; }
    this.setStatus('reconnecting');
    const tryAgain = async () => {
      if (this.manualDisconnect || this.status === 'connected') return;
      this.retries = (this.retries || 0) + 1;
      try { await this.connect(); } catch (e) {
        if (this.retries < 30) setTimeout(tryAgain, Math.min(10000, 1000 * this.retries));
        else this.setStatus('disconnected');
      }
    };
    setTimeout(tryAgain, 500);
  }

  disconnect() {
    this.manualDisconnect = true;
    this.device?.gatt?.disconnect();
    this.setStatus('disconnected');
  }

  // FTMS Treadmill Data (0x2ACD). Fields appear in a fixed order, gated by flag bits.
  onData(dv) {
    const flags = dv.getUint16(0, true);
    let o = 2;
    const have = (n) => o + n <= dv.byteLength;
    const d = this.data;
    if (!(flags & 0x0001) && have(2)) { d.speed = dv.getUint16(o, true) / 100 / 3.6; o += 2; } // km/h*100 -> m/s
    if (flags & 0x0002) o += 2; // average speed
    if (flags & 0x0004 && have(3)) { d.distance = dv.getUint16(o, true) + (dv.getUint8(o + 2) << 16); o += 3; }
    if (flags & 0x0008 && have(4)) { d.incline = dv.getInt16(o, true) / 10; o += 4; } // inclination + ramp angle
    if (flags & 0x0010) o += 4; // elevation gain +/-
    if (flags & 0x0020) o += 1; // instantaneous pace
    if (flags & 0x0040) o += 1; // average pace
    if (flags & 0x0080) o += 5; // expended energy
    if (flags & 0x0100 && have(1)) { const hr = dv.getUint8(o); if (hr) d.hr = hr; o += 1; }
    d.ts = performance.now();
    this.emit('data', d);
  }

  onCpResponse(dv) {
    if (dv.getUint8(0) !== 0x80) return;
    const op = dv.getUint8(1), result = dv.getUint8(2);
    if (this.pending && this.pending.op === op) {
      const p = this.pending;
      this.pending = null;
      clearTimeout(p.timer);
      p.resolve(result);
    }
  }

  // Serialised control point write; resolves with the FTMS result code (1 = success).
  write(bytes) {
    const run = async () => {
      if (!this.cp) throw new Error('not connected');
      const op = bytes[0];
      const done = new Promise((resolve) => {
        this.pending = { op, resolve, timer: setTimeout(() => { this.pending = null; resolve(-1); }, 3000) };
      });
      if (this.cp.writeValueWithResponse) await this.cp.writeValueWithResponse(new Uint8Array(bytes));
      else await this.cp.writeValue(new Uint8Array(bytes));
      return done;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async requestControl() {
    const r = await this.write([0x00]);
    this.hasControl = r === 1;
    if (!this.hasControl) this.lastError = `Treadmill refused control (code ${r})`;
    return this.hasControl;
  }

  async setIncline(pct) {
    const { min, max, inc } = this.inclineRange;
    pct = Math.min(max, Math.max(min, Math.round(pct / inc) * inc));
    this.targetIncline = pct;
    if (!this.cp) return false;
    if (!this.hasControl) await this.requestControl();
    const v = Math.round(pct * 10);
    let r = await this.write([0x03, v & 0xff, (v >> 8) & 0xff]);
    if (r === 0x05) { // control not permitted: ask again once
      await this.requestControl();
      r = await this.write([0x03, v & 0xff, (v >> 8) & 0xff]);
    }
    if (r !== 1) this.lastError = `Incline change refused (code ${r})`;
    this.emit('incline', pct, r === 1);
    return r === 1;
  }
}

// ---------- Heart rate strap ----------

export class HeartRate extends Emitter {
  constructor() {
    super();
    this.device = null;
    this.status = 'disconnected';
    this.hr = null;
    this.ts = 0;
  }
  get name() { return this.device?.name || 'Heart rate'; }
  setStatus(s) { this.status = s; this.emit('status', s); }

  async pick() {
    this.manualDisconnect = false;
    this.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [HR_SERVICE] }] });
    this.device.addEventListener('gattserverdisconnected', () => this.onDisconnect());
    await this.connect();
  }
  async connect() {
    this.setStatus(this.status === 'reconnecting' ? 'reconnecting' : 'connecting');
    const server = await this.device.gatt.connect();
    const ch = await (await server.getPrimaryService(HR_SERVICE)).getCharacteristic(HR_MEASUREMENT);
    this._onHr ||= (e) => {
      const dv = e.target.value;
      const flags = dv.getUint8(0);
      this.hr = flags & 1 ? dv.getUint16(1, true) : dv.getUint8(1);
      this.ts = performance.now();
      this.emit('hr', this.hr);
    };
    ch.removeEventListener('characteristicvaluechanged', this._onHr);
    ch.addEventListener('characteristicvaluechanged', this._onHr);
    await ch.startNotifications();
    this.retries = 0;
    this.setStatus('connected');
  }
  onDisconnect() {
    if (this.manualDisconnect) { this.setStatus('disconnected'); return; }
    this.setStatus('reconnecting');
    const tryAgain = async () => {
      if (this.manualDisconnect || this.status === 'connected') return;
      this.retries = (this.retries || 0) + 1;
      try { await this.connect(); } catch {
        if (this.retries < 30) setTimeout(tryAgain, Math.min(10000, 1000 * this.retries));
        else this.setStatus('disconnected');
      }
    };
    setTimeout(tryAgain, 500);
  }
  disconnect() { this.manualDisconnect = true; this.device?.gatt?.disconnect(); this.setStatus('disconnected'); }
}

// ---------- Simulators ----------

export class SimTreadmill extends Emitter {
  constructor() {
    super();
    this.status = 'disconnected';
    this.data = { speed: 0, distance: 0, incline: 0, hr: null, ts: 0 };
    this.inclineRange = { min: -3, max: 15, inc: 0.5 };
    this.targetIncline = 0;
    this.simSpeed = 0; // m/s, set from the simulator panel
    this.lastError = '';
  }
  get name() { return 'Simulated treadmill'; }
  get hasControl() { return true; }
  async pick() { this.connect(); }
  connect() {
    this.status = 'connected';
    this.emit('status', this.status);
    clearInterval(this.t);
    let last = performance.now();
    this.dist = this.dist || 0;
    this.t = setInterval(() => {
      const now = performance.now();
      const dt = ((now - last) / 1000) * (window.__simRate || 1);
      last = now;
      const d = this.data;
      d.speed += (this.simSpeed - d.speed) * Math.min(1, dt * 1.5);
      if (Math.abs(this.simSpeed - d.speed) < 0.01) d.speed = this.simSpeed;
      d.incline += Math.sign(this.targetIncline - d.incline) * Math.min(Math.abs(this.targetIncline - d.incline), dt * 0.5);
      this.dist += d.speed * dt;
      d.distance = Math.floor(this.dist);
      d.ts = now;
      this.emit('data', d);
    }, 250);
  }
  disconnect() { clearInterval(this.t); this.status = 'disconnected'; this.emit('status', this.status); }
  async setIncline(p) { this.targetIncline = p; this.emit('incline', p, true); return true; }
}

export class SimHeartRate extends Emitter {
  constructor(tm) { super(); this.status = 'disconnected'; this.hr = null; this.tm = tm; this.ts = 0; }
  get name() { return 'Simulated HR'; }
  async pick() { this.connect(); }
  connect() {
    this.status = 'connected';
    this.emit('status', this.status);
    let hr = 95;
    clearInterval(this.t);
    this.t = setInterval(() => {
      const v = this.tm.data.speed || 0;
      const inc = this.tm.data.incline || 0;
      const target = 90 + v * 22 + inc * 2.5;
      hr += (target - hr) * 0.05 * (window.__simRate || 1) ** 0.5 + (Math.random() - 0.5) * 1.2;
      this.hr = Math.round(hr);
      this.ts = performance.now();
      this.emit('hr', this.hr);
    }, 1000);
  }
  disconnect() { clearInterval(this.t); this.status = 'disconnected'; this.emit('status', this.status); }
}
