// Minimal FIT activity encoder: file_id, events, 1 Hz records, one lap per workout step, session, activity.
// Upload the result to Strava or Garmin Connect as a treadmill run or an indoor ride.

import { typeInfo } from './workout.js?v=0.7.0';
import { rideStats } from './bike.js?v=0.7.0';

const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in unix seconds
const fitTime = (ms) => Math.round(ms / 1000) - FIT_EPOCH;

// Base types: [code, size]
const T = {
  enum: [0x00, 1], uint8: [0x02, 1], sint16: [0x83, 2], uint16: [0x84, 2], uint32: [0x86, 4], uint32z: [0x8c, 4],
};
const INVALID = { enum: 0xff, uint8: 0xff, sint16: 0x7fff, uint16: 0xffff, uint32: 0xffffffff, uint32z: 0 };

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
function crc16(bytes, crc = 0) {
  for (const b of bytes) {
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf];
    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
  }
  return crc;
}

// Message definitions: global number + fields [name, fieldNum, type]
const MSG = {
  file_id: { num: 0, fields: [['type', 0, 'enum'], ['manufacturer', 1, 'uint16'], ['product', 2, 'uint16'],
    ['serial_number', 3, 'uint32z'], ['time_created', 4, 'uint32']] },
  event: { num: 21, fields: [['timestamp', 253, 'uint32'], ['event', 0, 'enum'], ['event_type', 1, 'enum']] },
  record: { num: 20, fields: [['timestamp', 253, 'uint32'], ['distance', 5, 'uint32'], ['speed', 6, 'uint16'],
    ['heart_rate', 3, 'uint8'], ['altitude', 2, 'uint16'], ['grade', 9, 'sint16'], ['cadence', 4, 'uint8'], ['power', 7, 'uint16']] },
  lap: { num: 19, fields: [['timestamp', 253, 'uint32'], ['message_index', 254, 'uint16'], ['event', 0, 'enum'],
    ['event_type', 1, 'enum'], ['start_time', 2, 'uint32'], ['total_elapsed_time', 7, 'uint32'],
    ['total_timer_time', 8, 'uint32'], ['total_distance', 9, 'uint32'], ['avg_speed', 13, 'uint16'],
    ['max_speed', 14, 'uint16'], ['avg_heart_rate', 15, 'uint8'], ['max_heart_rate', 16, 'uint8'],
    ['total_ascent', 21, 'uint16'], ['intensity', 23, 'enum'], ['lap_trigger', 24, 'enum'], ['sport', 25, 'enum'],
    ['sub_sport', 39, 'enum'], ['avg_cadence', 17, 'uint8'], ['avg_power', 19, 'uint16'], ['max_power', 20, 'uint16'],
    ['normalized_power', 33, 'uint16'], ['total_work', 41, 'uint32']] },
  session: { num: 18, fields: [['timestamp', 253, 'uint32'], ['message_index', 254, 'uint16'], ['event', 0, 'enum'],
    ['event_type', 1, 'enum'], ['start_time', 2, 'uint32'], ['sport', 5, 'enum'], ['sub_sport', 6, 'enum'],
    ['total_elapsed_time', 7, 'uint32'], ['total_timer_time', 8, 'uint32'], ['total_distance', 9, 'uint32'],
    ['avg_speed', 14, 'uint16'], ['max_speed', 15, 'uint16'], ['avg_heart_rate', 16, 'uint8'],
    ['max_heart_rate', 17, 'uint8'], ['total_ascent', 22, 'uint16'], ['first_lap_index', 25, 'uint16'],
    ['num_laps', 26, 'uint16'], ['trigger', 28, 'enum'], ['avg_cadence', 18, 'uint8'], ['avg_power', 20, 'uint16'],
    ['max_power', 21, 'uint16'], ['normalized_power', 34, 'uint16'], ['training_stress_score', 35, 'uint16'],
    ['intensity_factor', 36, 'uint16'], ['threshold_power', 45, 'uint16'], ['total_work', 48, 'uint32']] },
  activity: { num: 34, fields: [['timestamp', 253, 'uint32'], ['total_timer_time', 0, 'uint32'],
    ['num_sessions', 1, 'uint16'], ['type', 2, 'enum'], ['event', 3, 'enum'], ['event_type', 4, 'enum'],
    ['local_timestamp', 5, 'uint32']] },
};

class Writer {
  constructor() { this.buf = new Uint8Array(1 << 16); this.len = 0; this.local = {}; this.nextLocal = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }
  u8(v) { this.ensure(1); this.buf[this.len++] = v & 0xff; }
  num(v, size) { for (let i = 0; i < size; i++) this.u8(Number((BigInt.asUintN(size * 8, BigInt(Math.trunc(v))) >> BigInt(8 * i)) & 0xffn)); }

  write(name, values) {
    const def = MSG[name];
    let lt = this.local[name];
    if (lt == null) {
      lt = this.local[name] = this.nextLocal++;
      this.u8(0x40 | lt);
      this.u8(0); this.u8(0); // reserved, little endian
      this.num(def.num, 2);
      this.u8(def.fields.length);
      for (const [, fnum, type] of def.fields) { this.u8(fnum); this.u8(T[type][1]); this.u8(T[type][0]); }
    }
    this.u8(lt);
    for (const [fname, , type] of def.fields) {
      let v = values[fname];
      if (v == null || !isFinite(v)) v = INVALID[type];
      this.num(v, T[type][1]);
    }
  }

  finish() {
    const data = this.buf.subarray(0, this.len);
    const header = new Uint8Array(14);
    const dv = new DataView(header.buffer);
    header[0] = 14; header[1] = 0x20; dv.setUint16(2, 2132, true); dv.setUint32(4, data.length, true);
    header.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"
    dv.setUint16(12, crc16(header.subarray(0, 12)), true);
    const out = new Uint8Array(14 + data.length + 2);
    out.set(header, 0); out.set(data, 14);
    const crc = crc16(out.subarray(0, 14 + data.length));
    out[out.length - 2] = crc & 0xff; out[out.length - 1] = crc >> 8;
    return out;
  }
}

// [sport, sub_sport]
const SPORTS = { run: [1, 1], bike: [2, 6] }; // running/treadmill, cycling/indoor_cycling

function powerFields(run, samples) {
  if (run.sport !== 'bike') return {};
  const st = rideStats(samples, run.ftp);
  return { avg_cadence: st.avgCad, avg_power: st.avgPower, max_power: st.maxPower, normalized_power: st.np, total_work: st.kj * 1000 };
}

function statsFor(samples) {
  const v = samples.map((s) => s.v).filter((x) => x != null);
  const h = samples.map((s) => s.hr).filter(Boolean);
  return {
    maxSpeed: v.length ? Math.max(...v) : null,
    avgHr: h.length ? Math.round(h.reduce((a, b) => a + b, 0) / h.length) : null,
    maxHr: h.length ? Math.max(...h) : null,
  };
}

export function encodeRun(run) {
  const w = new Writer();
  const [sport, sub_sport] = SPORTS[run.sport || 'run'];
  const start = run.startedAt;
  const end = run.endedAt;
  const s0 = run.samples;
  // Timestamps: each sample carries its own wall clock time.
  w.write('file_id', { type: 4, manufacturer: 255, product: 1, serial_number: 12345, time_created: fitTime(start) });
  w.write('event', { timestamp: fitTime(start), event: 0, event_type: 0 });

  // Records, interleaved with timer stop/start for pauses.
  const pauses = (run.pauses || []).filter((p) => p.end).slice();
  let pi = 0;
  let lastTs = 0;
  for (const s of s0) {
    while (pi < pauses.length && pauses[pi].start <= s.ts) {
      w.write('event', { timestamp: fitTime(pauses[pi].start), event: 0, event_type: 4 });
      w.write('event', { timestamp: fitTime(pauses[pi].end), event: 0, event_type: 0 });
      pi++;
    }
    const ts = Math.max(lastTs, fitTime(s.ts));
    lastTs = ts;
    w.write('record', {
      timestamp: ts,
      distance: s.d != null ? Math.round(s.d * 100) : null,
      speed: s.v != null ? Math.round(s.v * 1000) : null,
      heart_rate: s.hr || null,
      altitude: s.alt != null ? Math.round((s.alt + 500) * 5) : null,
      grade: s.inc != null ? Math.round(s.inc * 100) : null,
      cadence: s.cad,
      power: s.w,
    });
  }

  // Laps: one per executed step.
  run.laps.forEach((lap, i) => {
    const ls = s0.filter((s) => s.t > lap.startT && s.t <= lap.endT);
    const st = statsFor(ls);
    const timer = lap.endT - lap.startT;
    const dist = lap.endD - lap.startD;
    const climb = lap.climb != null ? lap.climb : ls.length > 1 ? Math.max(0, ls[ls.length - 1].alt - (s0[Math.max(0, ls[0].t - 1)]?.alt ?? 0)) : 0;
    w.write('lap', {
      timestamp: fitTime(lap.endTs), message_index: i, event: 9, event_type: 1,
      start_time: fitTime(lap.startTs),
      total_elapsed_time: Math.round(((lap.endTs - lap.startTs) / 1000) * 1000),
      total_timer_time: Math.round(timer * 1000),
      total_distance: Math.round(dist * 100),
      avg_speed: timer > 0 ? Math.round((dist / timer) * 1000) : null,
      max_speed: st.maxSpeed != null ? Math.round(st.maxSpeed * 1000) : null,
      avg_heart_rate: st.avgHr, max_heart_rate: st.maxHr,
      total_ascent: Math.round(climb),
      intensity: typeInfo(lap.type).intensity,
      lap_trigger: lap.skipped ? 0 : (lap.measure === 'distance' ? 2 : 1), // manual / distance / time
      sport, sub_sport, ...powerFields(run, ls),
    });
  });

  w.write('event', { timestamp: fitTime(end), event: 0, event_type: 4 });
  const st = statsFor(s0);
  w.write('session', {
    timestamp: fitTime(end), message_index: 0, event: 8, event_type: 1, start_time: fitTime(start),
    sport, sub_sport, ...powerFields(run, s0),
    training_stress_score: run.tss != null ? run.tss * 10 : null,
    intensity_factor: run.IF ? Math.round(run.IF * 1000) : null,
    threshold_power: run.sport === 'bike' ? run.ftp : null,
    total_elapsed_time: Math.round(((end - start) / 1000) * 1000),
    total_timer_time: Math.round(run.activeSec * 1000),
    total_distance: Math.round(run.distance * 100),
    avg_speed: run.activeSec ? Math.round((run.distance / run.activeSec) * 1000) : null,
    max_speed: st.maxSpeed != null ? Math.round(st.maxSpeed * 1000) : null,
    avg_heart_rate: st.avgHr, max_heart_rate: st.maxHr,
    total_ascent: Math.round(run.climb || 0),
    first_lap_index: 0, num_laps: run.laps.length, trigger: 0,
  });
  const tzOffset = -new Date(end).getTimezoneOffset() * 60;
  w.write('activity', {
    timestamp: fitTime(end), total_timer_time: Math.round(run.activeSec * 1000), num_sessions: 1, type: 0,
    event: 26, event_type: 1, local_timestamp: fitTime(end) + tzOffset,
  });
  return w.finish();
}
