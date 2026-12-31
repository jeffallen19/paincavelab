// Bluetooth: FTMS treadmill (Wahoo KICKR RUN), smart trainer (Wahoo KICKR CORE) and a standard heart rate strap.
// Also a simulator so the app can be tried without hardware (Settings > Simulator, or ?sim in the URL).

// Full 128-bit UUID strings: some iOS Web Bluetooth browsers handle these more reliably than 16-bit numbers.
const uuid16 = (n) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
const FTMS = uuid16(0x1826);
const TREADMILL_DATA = uuid16(0x2acd);
const CONTROL_POINT = uuid16(0x2ad9);
const INCLINE_RANGE = uuid16(0x2ad5);
const MACHINE_STATUS = uuid16(0x2ada);
const INDOOR_BIKE_DATA = uuid16(0x2ad2);
const POWER_RANGE = uuid16(0x2ad8);
const CYCLING_POWER = uuid16(0x1818);
const POWER_MEASUREMENT = uuid16(0x2a63);
// Wahoo's own trainer control, for firmware without FTMS (KICKR CORE before v1.1.1). Lives in the cycling power service.
const WAHOO_CONTROL = 'a026e005-0a7d-4ab3-97fa-f1500f9feb8b';
const HR_SERVICE = uuid16(0x180d);
const HR_MEASUREMENT = uuid16(0x2a37);

// ---------- Diagnostics log (shown in Settings > Bluetooth log) ----------
export const bleLog = [];
export function log(msg) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  bleLog.push(line);
  if (bleLog.length > 200) bleLog.shift();
  console.log('[ble]', msg);
}

// Some browsers (Bluefy) reject with values that aren't Error objects. Make anything readable.
export function errText(e) {
  if (e == null) return 'unknown error (nothing was reported)';
  if (typeof e === 'string') return e;
  const parts = [e.name, e.message, e.code != null ? `code ${e.code}` : ''].filter(Boolean);
  if (parts.length) return parts.join(': ');
  try { const j = JSON.stringify(e); if (j && j !== '{}') return j; } catch { /* */ }
  return String(e);
}
export const isCancel = (e) => e?.name === 'NotFoundError' && /cancel/i.test(e?.message || '') || e?.name === 'AbortError';

// Run one connection step, labelling any failure with the step's name.
async function step(name, fn) {
  log(name + '…');
  try {
    const r = await fn();
    log(name + ': ok');
    return r;
  } catch (e) {
    log(`${name}: FAILED (${errText(e)})`);
    const err = new Error(`${name} failed: ${errText(e)}`);
    err.name = e?.name || 'Error';
    err.original = e;
    throw err;
  }
}

async function gattConnect(device) {
  let last;
  for (let i = 1; i <= 3; i++) {
    try { return await device.gatt.connect(); } catch (e) {
      last = e;
      log(`GATT connect attempt ${i} failed: ${errText(e)}`);
      await new Promise((r) => setTimeout(r, 600 * i));
    }
  }
  throw last;
}

async function chooseDevice(filtered, optionalServices, label) {
  if (!navigator.bluetooth) throw new Error('This browser has no Web Bluetooth. Use Bluefy on iPad.');
  try {
    return await step(`Choose ${label}`, () => navigator.bluetooth.requestDevice({ filters: filtered, optionalServices }));
  } catch (e) {
    if (isCancel(e.original)) throw e;
    // Fall back to showing every nearby device, in case the browser doesn't support these filters.
    log(`Filtered search didn't work, showing all devices instead`);
    return step(`Choose ${label} (all devices)`, () => navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices }));
  }
}

class Emitter {
  constructor() { this.l = {}; }
  on(e, f) { (this.l[e] ||= new Set()).add(f); return () => this.l[e].delete(f); }
  emit(e, ...a) { this.l[e]?.forEach((f) => { try { f(...a); } catch (err) { console.error(err); } }); }
}

export const bleSupported = () => !!navigator.bluetooth;

// ---------- Shared by the treadmill and the trainer: reconnecting and the FTMS control point ----------

class FtmsMachine extends Emitter {
  constructor(label) {
    super();
    this.label = label;
    this.device = null;
    this.status = 'disconnected'; // disconnected | connecting | connected | reconnecting
    this.cp = null;
    this.hasControl = false;
    this.pending = null;
    this.queue = Promise.resolve();
    this.lastError = '';
  }

  get name() { return this.device?.name || this.label; }

  setStatus(s) { this.status = s; this.emit('status', s); }

  onDisconnect() {
    log(`${this.label} disconnected`);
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
    if (!this.hasControl) this.lastError = `${this.label} refused control (code ${r})`;
    return this.hasControl;
  }
}

// ---------- Treadmill ----------

export class Treadmill extends FtmsMachine {
  constructor() {
    super('Treadmill');
    this.data = { speed: null, distance: null, incline: null, hr: null, ts: 0 };
    this.inclineRange = { min: -3, max: 15, inc: 0.5 };
    this.targetIncline = null;
  }

  async pick() {
    this.manualDisconnect = false;
    this.device = await chooseDevice([{ services: [FTMS] }, { namePrefix: 'KICKR' }], [FTMS], 'treadmill');
    log(`Selected: ${this.device.name || '(no name)'} id=${this.device.id}`);
    this.device.addEventListener('gattserverdisconnected', () => this.onDisconnect());
    await this.connect();
  }

  async connect() {
    if (!this.device) return;
    this.setStatus(this.status === 'reconnecting' ? 'reconnecting' : 'connecting');
    const server = await step('Connect to treadmill', () => gattConnect(this.device));
    const svc = await step('Find fitness machine service (FTMS)', () => server.getPrimaryService(FTMS));
    const data = await step('Find treadmill data', () => svc.getCharacteristic(TREADMILL_DATA));
    this._onData ||= (e) => this.onData(e.target.value);
    data.removeEventListener('characteristicvaluechanged', this._onData);
    data.addEventListener('characteristicvaluechanged', this._onData);
    await step('Start treadmill data', () => data.startNotifications());
    try {
      const r = await (await svc.getCharacteristic(INCLINE_RANGE)).readValue();
      this.inclineRange = { min: r.getInt16(0, true) / 10, max: r.getInt16(2, true) / 10, inc: r.getUint16(4, true) / 10 || 0.5 };
      log(`Incline range ${this.inclineRange.min}% to ${this.inclineRange.max}% in ${this.inclineRange.inc}% steps`);
    } catch (e) { log('No incline range characteristic: ' + errText(e)); }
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
      log(this.hasControl ? 'Treadmill granted control (incline)' : 'Treadmill did not grant control: ' + this.lastError);
    } catch (err) {
      this.lastError = 'Incline control not available: ' + errText(err);
      log(this.lastError);
      this.cp = null;
    }
    this.retries = 0;
    this.setStatus('connected');
    if (this.targetIncline != null) this.setIncline(this.targetIncline).catch(() => {});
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

// ---------- Smart trainer (KICKR CORE) ----------
//
// setPower(watts) = ERG mode, setGrade(pct) = simulated slope. Only the latest request matters, so requests made
// while a write is in flight replace each other instead of queueing up.

export class Trainer extends FtmsMachine {
  constructor() {
    super('Trainer');
    this.data = { power: null, cadence: null, speed: null, hr: null, ts: 0 };
    this.mode = null; // 'ftms' | 'wahoo' | null (no control)
    this.powerRange = { min: 0, max: 2000 };
    this.desired = null; // { kind: 'power'|'grade', value }
    this.sent = null;
    this._gone = () => this.onDisconnect();
  }

  async pick() {
    this.manualDisconnect = false;
    const dev = await chooseDevice([{ services: [FTMS] }, { namePrefix: 'KICKR' }], [FTMS, CYCLING_POWER], 'bike trainer');
    log(`Selected: ${dev.name || '(no name)'} id=${dev.id}`);
    this.device?.removeEventListener('gattserverdisconnected', this._gone);
    this.device = dev;
    dev.addEventListener('gattserverdisconnected', this._gone);
    this.retries = 0;
    await this.connect();
  }

  async listen(ch, key, fn) {
    this[key] ||= (e) => fn.call(this, e.target.value);
    ch.removeEventListener('characteristicvaluechanged', this[key]);
    ch.addEventListener('characteristicvaluechanged', this[key]);
    await ch.startNotifications();
  }

  async connect() {
    if (!this.device) return;
    this.setStatus(this.status === 'reconnecting' ? 'reconnecting' : 'connecting');
    this.mode = null;
    this.cp = null;
    this.sent = null;
    this.hasControl = false;
    this.ftmsPower = this.ftmsCadence = false;
    this.lastCrank = null;
    const server = await step('Connect to trainer', () => gattConnect(this.device));
    const optional = async (name, fn) => { try { return await step(name, fn); } catch { return null; } };

    const ftms = await optional('Find fitness machine service (FTMS)', () => server.getPrimaryService(FTMS));
    const bikeData = ftms && (await optional('Find indoor bike data', () => ftms.getCharacteristic(INDOOR_BIKE_DATA)));
    const cps = await optional('Find cycling power service', () => server.getPrimaryService(CYCLING_POWER));
    if (!bikeData && !cps) {
      this.manualDisconnect = true;
      this.device.gatt.disconnect();
      throw new Error(`${this.name} doesn't report bike data. Is it the treadmill? Choose the KICKR CORE instead.`);
    }
    let listening = false;
    if (bikeData) listening = !!(await optional('Start indoor bike data', async () => { await this.listen(bikeData, '_onBike', this.onBikeData); return true; }));
    // Also listen to the power service: it carries cadence on trainers that leave it out of the FTMS data.
    if (cps) {
      const ok = await optional('Start cycling power data', async () => { await this.listen(await cps.getCharacteristic(POWER_MEASUREMENT), '_onPower', this.onPowerData); return true; });
      listening = listening || !!ok;
    }
    if (!listening) throw new Error('The trainer connected but would not send power data.');

    if (bikeData) {
      try {
        const r = await (await ftms.getCharacteristic(POWER_RANGE)).readValue();
        const min = r.getInt16(0, true), max = r.getInt16(2, true);
        if (max > min && max > 0) this.powerRange = { min: Math.max(0, min), max };
        log(`Power range ${this.powerRange.min} to ${this.powerRange.max} W`);
      } catch (e) { log('No power range characteristic: ' + errText(e)); }
      const ok = await optional('Take control (FTMS)', async () => {
        this.cp = await ftms.getCharacteristic(CONTROL_POINT);
        await this.listen(this.cp, '_onCp', this.onCpResponse);
        if (!(await this.requestControl())) throw new Error(this.lastError);
        log(`Start command: code ${await this.write([0x07])}`);
        return true;
      });
      if (ok) this.mode = 'ftms';
    }
    if (!this.mode && cps) {
      const ok = await optional('Take control (Wahoo)', async () => {
        this.cp = await cps.getCharacteristic(WAHOO_CONTROL);
        try { await this.listen(this.cp, '_onWahoo', () => {}); } catch (e) { log('No replies from Wahoo control: ' + errText(e)); }
        await this.rawWrite([0x20, 0xee, 0xfc]); // unlock
        return true;
      });
      if (ok) this.mode = 'wahoo';
    }
    if (!this.mode) {
      this.cp = null;
      this.lastError = 'The trainer is sending power but would not let the app control resistance.';
    }
    log(`Trainer control: ${this.mode || 'none'}`);
    this.retries = 0;
    this.setStatus('connected');
    this.pump();
  }

  // FTMS Indoor Bike Data (0x2AD2). Fields appear in a fixed order, gated by flag bits.
  onBikeData(dv) {
    const flags = dv.getUint16(0, true);
    let o = 2;
    const have = (n) => o + n <= dv.byteLength;
    const d = this.data;
    if (!(flags & 0x0001)) { if (have(2)) d.speed = dv.getUint16(o, true) / 100 / 3.6; o += 2; } // wheel speed
    if (flags & 0x0002) o += 2; // average speed
    if (flags & 0x0004) { if (have(2)) { d.cadence = Math.round(dv.getUint16(o, true) / 2); this.ftmsCadence = true; } o += 2; }
    if (flags & 0x0008) o += 2; // average cadence
    if (flags & 0x0010) o += 3; // distance
    if (flags & 0x0020) o += 2; // resistance level
    if (flags & 0x0040) { if (have(2)) { d.power = Math.max(0, dv.getInt16(o, true)); this.ftmsPower = true; d.ts = performance.now(); } o += 2; }
    if (flags & 0x0080) o += 2; // average power
    if (flags & 0x0100) o += 5; // energy
    if (flags & 0x0200 && have(1)) { const hr = dv.getUint8(o); if (hr) d.hr = hr; }
    this.emit('data', d);
  }

  // Cycling Power Measurement (0x2A63): fills in whatever the FTMS data doesn't carry.
  onPowerData(dv) {
    const flags = dv.getUint16(0, true);
    const d = this.data;
    if (!this.ftmsPower) { d.power = Math.max(0, dv.getInt16(2, true)); d.ts = performance.now(); }
    let o = 4;
    if (flags & 0x01) o += 1; // pedal balance
    if (flags & 0x04) o += 2; // accumulated torque
    if (flags & 0x10) o += 6; // wheel revolutions
    if (flags & 0x20 && !this.ftmsCadence && o + 4 <= dv.byteLength) {
      const revs = dv.getUint16(o, true), time = dv.getUint16(o + 2, true), now = performance.now();
      const last = this.lastCrank;
      if (!last) this.lastCrank = { revs, time, now };
      else if (time !== last.time) {
        const dr = (revs - last.revs) & 0xffff, dt = ((time - last.time) & 0xffff) / 1024;
        const rpm = Math.round((dr / dt) * 60);
        if (rpm < 250) d.cadence = rpm;
        this.lastCrank = { revs, time, now };
      } else if (now - last.now > 2500) d.cadence = 0; // no new crank turn: stopped pedalling
    }
    this.emit('data', d);
  }

  async rawWrite(bytes) {
    if (!this.cp) throw new Error('not connected');
    const v = new Uint8Array(bytes);
    if (this.cp.writeValueWithResponse) await this.cp.writeValueWithResponse(v);
    else await this.cp.writeValue(v);
  }

  setPower(watts) {
    const { min, max } = this.powerRange;
    return this.request({ kind: 'power', value: Math.round(Math.min(max, Math.max(min, watts))) });
  }
  setGrade(pct) { return this.request({ kind: 'grade', value: Math.round(Math.min(20, Math.max(-10, pct)) * 10) / 10 }); }

  request(want) {
    this.desired = want;
    return this.pump();
  }

  async pump() {
    if (this.pumping || !this.mode) return;
    this.pumping = true;
    try {
      while (this.mode && this.desired && !(this.sent && this.sent.kind === this.desired.kind && this.sent.value === this.desired.value)) {
        const cur = this.desired;
        const ok = await this.send(cur);
        if (ok) this.lastError = '';
        else log(`${cur.kind} ${cur.value}: ${this.lastError}`);
        this.sent = cur; // a refused value isn't retried until the target changes or the trainer reconnects
        this.emit('target', cur, ok);
      }
    } catch (e) {
      log(`Trainer write failed: ${errText(e)}`);
      this.sent = null;
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.pump(), 1000);
    } finally { this.pumping = false; }
  }

  async send({ kind, value }) {
    const le = (v) => [v & 0xff, (v >> 8) & 0xff];
    if (this.mode === 'wahoo') {
      if (kind === 'power') await this.rawWrite([0x42, ...le(value)]);
      else {
        // Simulation mode: 85 kg, rolling resistance 0.004, wind resistance 0.4; then the slope.
        if (this.sent?.kind !== 'grade') await this.rawWrite([0x43, ...le(8500), ...le(4), ...le(400)]);
        await this.rawWrite([0x46, ...le(Math.round(((value / 100 + 1) * 65535) / 2))]);
      }
      return true;
    }
    const bytes = kind === 'power' ? [0x05, ...le(value)] : [0x11, 0, 0, ...le(Math.round(value * 100)), 40, 51]; // no wind, slope, crr 0.004, cw 0.51
    let r = await this.write(bytes);
    if (r === 0x05 || r === 0x04) { // control lost or failed: ask for control and try once more
      await this.requestControl();
      r = await this.write(bytes);
    }
    if (r !== 1) this.lastError = r === -1 ? 'The trainer did not answer' : `The trainer refused the new target (code ${r})`;
    return r === 1;
  }

  onDisconnect() {
    this.mode = null;
    clearTimeout(this.retryTimer);
    super.onDisconnect();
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
    this.device = await chooseDevice([{ services: [HR_SERVICE] }], [HR_SERVICE], 'heart rate strap');
    log(`Selected: ${this.device.name || '(no name)'}`);
    this.device.addEventListener('gattserverdisconnected', () => this.onDisconnect());
    await this.connect();
  }
  async connect() {
    this.setStatus(this.status === 'reconnecting' ? 'reconnecting' : 'connecting');
    const server = await step('Connect to heart rate strap', () => gattConnect(this.device));
    const ch = await step('Find heart rate service', async () => (await server.getPrimaryService(HR_SERVICE)).getCharacteristic(HR_MEASUREMENT));
    this._onHr ||= (e) => {
      const dv = e.target.value;
      const flags = dv.getUint8(0);
      this.hr = flags & 1 ? dv.getUint16(1, true) : dv.getUint8(1);
      this.ts = performance.now();
      this.emit('hr', this.hr);
    };
    ch.removeEventListener('characteristicvaluechanged', this._onHr);
    ch.addEventListener('characteristicvaluechanged', this._onHr);
    await step('Start heart rate', () => ch.startNotifications());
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

export class SimTrainer extends Emitter {
  constructor() {
    super();
    this.status = 'disconnected';
    this.data = { power: 0, cadence: 0, speed: null, hr: null, ts: 0 };
    this.mode = 'sim';
    this.lastError = '';
    this.desired = { kind: 'grade', value: 0 };
    this.simCadence = 88; // rpm, from the simulator panel; 0 = stopped pedalling
    this.simEffort = 140; // watts the rider makes when there's no ERG target
  }
  get name() { return 'Simulated trainer'; }
  async pick() { this.connect(); }
  connect() {
    this.status = 'connected';
    this.emit('status', this.status);
    clearInterval(this.t);
    let p = 0;
    this.t = setInterval(() => {
      const d = this.data, pedalling = this.simCadence > 0;
      const goal = !pedalling ? 0 : this.desired.kind === 'power' ? this.desired.value : this.simEffort + this.desired.value * 15;
      p += (goal - p) * Math.min(1, 0.35 * (window.__simRate || 1));
      d.power = Math.max(0, Math.round(p + (pedalling ? (Math.random() - 0.5) * 8 : 0)));
      d.cadence = pedalling ? Math.round(this.simCadence + (Math.random() - 0.5) * 3) : 0;
      d.ts = performance.now();
      this.emit('data', d);
    }, 250);
  }
  disconnect() { clearInterval(this.t); this.status = 'disconnected'; this.emit('status', this.status); }
  async setPower(value) { this.desired = { kind: 'power', value: Math.round(value) }; }
  async setGrade(value) { this.desired = { kind: 'grade', value }; }
}

export class SimHeartRate extends Emitter {
  constructor(tm, bike) { super(); this.status = 'disconnected'; this.hr = null; this.tm = tm; this.bike = bike; this.ts = 0; }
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
      const target = 90 + v * 22 + inc * 2.5 + (this.bike?.data.power || 0) * 0.3;
      hr += (target - hr) * 0.05 * (window.__simRate || 1) ** 0.5 + (Math.random() - 0.5) * 1.2;
      this.hr = Math.round(hr);
      this.ts = performance.now();
      this.emit('hr', this.hr);
    }, 1000);
  }
  disconnect() { clearInterval(this.t); this.status = 'disconnected'; this.emit('status', this.status); }
}
