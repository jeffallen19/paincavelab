// Reads a recorded activity (.fit, .gpx or .tcx, also gzipped or zipped) into a list of track points.
//
// readTrack(file) -> { name, start, points: [{ t, d, e }] }
//   t  unix seconds (null if the file has no times), d  meters from the start, e  elevation in meters (null if missing)

const FIT_EPOCH = 631065600;

export async function readTrack(file) {
  let name = file.name || 'Trail run';
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) ({ name, bytes } = await unzip(bytes));
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) { bytes = await inflate(bytes, 'gzip'); name = name.replace(/\.gz$/i, ''); }
  const fromFile = name.replace(/^.*\//, '').replace(/\.\w+$/, '').replace(/_/g, ' ').trim();

  let track;
  if (String.fromCharCode(...bytes.subarray(8, 12)) === '.FIT') track = parseFit(bytes);
  else {
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes).trim(), 'application/xml');
    const root = doc.documentElement?.localName;
    if (root === 'gpx') track = parseGpx(doc);
    else if (root === 'TrainingCenterDatabase') track = parseTcx(doc);
    else throw new Error('This isn\'t a .fit, .gpx or .tcx file.');
  }
  const points = withDistance(track.points);
  if (points.length < 2) throw new Error('This file has no distance or GPS track in it.');
  return { name: track.name || fromFile || 'Trail run', start: track.start || null, points };
}

async function inflate(bytes, format) {
  if (typeof DecompressionStream === 'undefined') throw new Error('Unzip the file first, then import what\'s inside.');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format))).arrayBuffer());
}

// The first activity file inside a zip.
async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This zip file is damaged.');
  let o = dv.getUint32(end + 16, true);
  for (let i = dv.getUint16(end + 10, true); i > 0; i--) {
    const method = dv.getUint16(o + 10, true), size = dv.getUint32(o + 20, true), nameLen = dv.getUint16(o + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(o + 46, o + 46 + nameLen));
    if (/\.(fit|gpx|tcx)(\.gz)?$/i.test(name) && !/(^|\/)(\._|__MACOSX)/.test(name)) {
      const local = dv.getUint32(o + 42, true);
      const from = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = bytes.subarray(from, from + size);
      return { name, bytes: method === 0 ? data : await inflate(data, 'deflate-raw') };
    }
    o += 46 + nameLen + dv.getUint16(o + 30, true) + dv.getUint16(o + 32, true);
  }
  throw new Error('There\'s no .fit, .gpx or .tcx file in this zip.');
}

// ---------------- Formats ----------------

const tags = (el, name) => [...el.getElementsByTagNameNS('*', name)];
const child = (el, name) => [...el.children].find((c) => c.localName === name)?.textContent.trim();
const num = (s) => (s == null || s === '' || !isFinite(+s) ? null : +s);
const secs = (s) => { const ms = Date.parse(s); return isNaN(ms) ? null : ms / 1000; };

function parseGpx(doc) {
  let els = tags(doc, 'trkpt');
  if (!els.length) els = tags(doc, 'rtept');
  const points = els.map((p) => ({ lat: num(p.getAttribute('lat')), lon: num(p.getAttribute('lon')), e: num(child(p, 'ele')), t: secs(child(p, 'time')), d: null }));
  const trk = tags(doc, 'trk')[0] || tags(doc, 'rte')[0];
  return { name: trk && child(trk, 'name'), start: startOf(points), points };
}

function parseTcx(doc) {
  const points = tags(doc, 'Trackpoint').map((p) => {
    const pos = [...p.children].find((c) => c.localName === 'Position');
    return {
      t: secs(child(p, 'Time')), d: num(child(p, 'DistanceMeters')), e: num(child(p, 'AltitudeMeters')),
      lat: pos ? num(child(pos, 'LatitudeDegrees')) : null, lon: pos ? num(child(pos, 'LongitudeDegrees')) : null,
    };
  });
  return { start: startOf(points), points };
}

const startOf = (points) => { const t = points.find((p) => p.t != null)?.t; return t == null ? null : t * 1000; };

// FIT: only the `record` messages (global number 20) matter here; everything else is stepped over.
function parseFit(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = Math.min(bytes.length, bytes[0] + dv.getUint32(4, true));
  const defs = {};
  const points = [];
  let o = bytes[0], lastTs = null;

  const read = (at, size, le) => {
    // Unsigned and signed values share their "missing" markers by size: all ones, or all ones but the sign bit.
    if (size === 1) { const v = dv.getUint8(at); return v === 0xff ? null : v; }
    if (size === 2) { const v = dv.getUint16(at, le); return v === 0xffff ? null : v; }
    if (size === 4) { const v = dv.getUint32(at, le); return v === 0xffffffff ? null : v; }
    return null;
  };
  const degrees = (at, le) => { const v = dv.getInt32(at, le); return v === 0x7fffffff ? null : (v * 180) / 2 ** 31; };

  try {
    while (o < end) {
      const head = bytes[o++];
      const compressed = !!(head & 0x80);
      const local = compressed ? (head >> 5) & 3 : head & 0x0f;
      if (!compressed && head & 0x40) { // definition
        const le = bytes[o + 1] === 0;
        const def = { le, global: dv.getUint16(o + 2, le), fields: [], size: 0 };
        let n = bytes[o + 4];
        o += 5;
        for (; n > 0; n--, o += 3) { def.fields.push({ num: bytes[o], size: bytes[o + 1], at: def.size }); def.size += bytes[o + 1]; }
        if (head & 0x20) for (n = bytes[o++]; n > 0; n--, o += 3) def.size += bytes[o + 1]; // developer fields
        defs[local] = def;
        continue;
      }
      const def = defs[local];
      if (!def) throw new Error('bad record');
      if (o + def.size > end) break; // cut off mid-record
      const f = {};
      for (const { num: n, size, at } of def.fields) {
        if (n === 253 && size === 4) f.ts = read(o + at, 4, def.le);
        if (def.global !== 20) continue;
        if (n === 0 && size === 4) f.lat = degrees(o + at, def.le);
        if (n === 1 && size === 4) f.lon = degrees(o + at, def.le);
        if (n === 2 && size === 2) f.alt = read(o + at, 2, def.le);
        if (n === 5 && size === 4) f.dist = read(o + at, 4, def.le);
        if (n === 78 && size === 4) f.alt2 = read(o + at, 4, def.le); // enhanced altitude
      }
      if (compressed && lastTs != null) lastTs += ((head & 0x1f) - (lastTs & 0x1f)) & 0x1f;
      else if (f.ts != null) lastTs = f.ts;
      if (def.global === 20) {
        const alt = f.alt2 ?? f.alt;
        points.push({ t: lastTs == null ? null : lastTs + FIT_EPOCH, d: f.dist == null ? null : f.dist / 100, e: alt == null ? null : alt / 5 - 500, lat: f.lat ?? null, lon: f.lon ?? null });
      }
      o += def.size;
    }
  } catch (e) {
    if (points.length < 2) throw new Error('This .fit file is damaged.');
  }
  return { start: startOf(points), points };
}

// ---------------- Distance ----------------

function haversine(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Use the watch's own distance where it recorded one, otherwise measure along the GPS track.
function withDistance(raw) {
  const own = raw.filter((p) => p.d != null);
  const useOwn = own.length > 1 && own[own.length - 1].d > own[0].d;
  const out = [];
  let d = 0, prev = null;
  for (const p of useOwn ? own : raw.filter((q) => q.lat != null && q.lon != null)) {
    if (useOwn) d = Math.max(d, p.d - own[0].d);
    else if (prev) d += haversine(prev, p);
    prev = p;
    out.push({ t: p.t, d, e: p.e });
  }
  return out;
}
