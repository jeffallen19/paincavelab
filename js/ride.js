// Bike screens: robo bike setup, the ride screen, and the ride summary/detail.
// `ui` is the set of helpers from app.js: { app, view, $, $$, toast, confirmBox, connectDevice, updatePills, stat, ... }

import { esc, fmtTime, fmtDist, distNum, distUnit, fmtDate, trimNum } from './util.js?v=0.5.0';
import { typeInfo, roboWorkout, flatten } from './workout.js?v=0.5.0';
import { POWER_ZONES, powerZone, profileSvg, KG_PER_LB, fmtWeight, rideStats } from './bike.js?v=0.5.0';
import { drawHr, drawRide, zoneOf } from './charts.js?v=0.5.0';

const OPEN_EST = 900; // seconds an open-ended step takes up on the graph until it runs longer

// ---------------- Rider profile (FTP and weight), on the start, robo and settings screens ----------------

export function profileFields(s, { ftp = true, weight = true } = {}) {
  const imp = s.units !== 'metric';
  return `<div class="row profile-fields">
    ${ftp ? `<label class="field">FTP (watts) <input id="p-ftp" inputmode="numeric" value="${s.ftp ?? ''}" placeholder="e.g. 220"></label>` : ''}
    ${weight ? `<label class="field">Weight (${imp ? 'lb' : 'kg'}) <input id="p-kg" inputmode="decimal" value="${fmtWeight(s.weightKg, imp)}" placeholder="${imp ? 'e.g. 165' : 'e.g. 75'}"></label>` : ''}
  </div>`;
}
export function bindProfile(ui, onChange) {
  const s = ui.app.settings;
  const bind = (id, ok, msg, set) => {
    const el = ui.$(id);
    if (!el) return;
    el.onchange = async () => {
      const v = parseFloat(el.value);
      if (!ok(v)) return ui.toast(msg);
      set(v);
      await ui.saveSettings(s);
      onChange?.();
    };
  };
  bind('#p-ftp', (v) => v >= 50 && v <= 600, 'Enter an FTP between 50 and 600 watts', (v) => (s.ftp = Math.round(v)));
  const imp = s.units !== 'metric';
  const kg = (v) => (imp ? v * KG_PER_LB : v);
  bind('#p-kg', (v) => kg(v) >= 30 && kg(v) <= 200, 'Check that weight', (v) => (s.weightKg = kg(v)));
}

// ---------------- Robo bike ----------------

export const ROBO_DEFAULT = { wkg: 2, warmMin: 10, warmFrom: 1, holdMin: 0, coolMin: 0 };

export async function viewRobo(ui) {
  const { app, view, $, $$ } = ui;
  const s = app.settings;
  const r = { ...ROBO_DEFAULT, ...((await ui.db.kvGet('robo')) || {}) };
  const rows = [
    ['wkg', 'Hold', 0.1, 0.5, 7, (v) => `${v.toFixed(1)} W/kg`],
    ['holdMin', 'For', 5, 0, 300, (v) => (v ? `${v} min` : 'Until I stop')],
    ['warmMin', 'Warm-up', 1, 0, 60, (v) => (v ? `${v} min` : 'None')],
    ['warmFrom', 'Warm-up starts at', 0.1, 0.3, 7, (v) => `${v.toFixed(1)} W/kg`],
    ['coolMin', 'Cool-down', 1, 0, 60, (v) => (v ? `${v} min` : 'None')],
  ];
  view.innerHTML = `
    <div class="page start">
      <div class="page-head"><h1>Robo bike</h1><button class="btn ghost" id="back">Back</button></div>
      <p class="muted">The trainer ramps you up through the warm-up, then holds you at your W/kg whatever your cadence.</p>
      <div class="choices">${rows.map(([k, label]) => `
        <div class="choice" data-k="${k}"><div><b>${label}</b> <span class="muted small" data-w></span></div>
          <div class="stepper"><button data-d="-1">−</button><span class="val"></span><button data-d="1">+</button></div></div>`).join('')}</div>
      <div id="est" class="summary"></div>
      ${profileFields(s, { ftp: false })}
      <h2>Devices</h2>
      ${ui.devicePills('bike')}
      <div class="row"><button class="btn huge" id="go">Start robo bike</button></div>
    </div>`;
  ui.bindPills('.devices-big');
  const render = () => {
    for (const [k, , , , , f] of rows) {
      const el = $(`.choice[data-k="${k}"]`);
      $('.val', el).textContent = f(r[k]);
      if (k === 'wkg' || k === 'warmFrom') $('[data-w]', el).textContent = s.weightKg ? `${Math.round(r[k] * s.weightKg)} W` : 'enter your weight below to see watts';
    }
    $('.choice[data-k="warmFrom"]').hidden = !r.warmMin;
    const mins = r.warmMin + r.holdMin + r.coolMin;
    $('#est').innerHTML = `${profileSvg(flatten(roboWorkout(r)), s, 'big')}<div class="small">${r.holdMin ? fmtTime(mins * 60) : `${mins ? fmtTime(mins * 60) + ' + ' : ''}hold until you ${r.coolMin ? 'tap Skip' : 'tap End'}`}</div>`;
  };
  render();
  bindProfile(ui, render);
  $$('.choice').forEach((el) => el.addEventListener('click', (e) => {
    const d = +e.target.closest('[data-d]')?.dataset.d;
    if (!d) return;
    const [k, , inc, min, max] = rows.find((x) => x[0] === el.dataset.k);
    r[k] = Math.round(Math.min(max, Math.max(min, r[k] + d * inc)) * 10) / 10;
    ui.db.kvSet('robo', r);
    render();
  }));
  $('#back').onclick = () => (location.hash = '#/workouts');
  $('#go').onclick = () => { const w = roboWorkout(r); ui.launch(w, flatten(w)); };
}

// ---------------- Ride screen ----------------

export function viewRide(ui) {
  const { app, view, $, $$ } = ui;
  const eng = app.engine, s = app.settings, prof = eng.profile;
  view.innerHTML = `
    <div class="run ride">
      <div class="run-top">
        <div class="rt-name">${esc(eng.workout.name)}</div>
        <div class="row tight">
          <button class="pill" data-dev="bike"><span class="dot"></span><span class="lbl"></span></button>
          <button class="pill" data-dev="hr"><span class="dot"></span><span class="lbl"></span></button>
        </div>
        <div class="row tight">
          <button class="btn ghost" id="erg"></button>
          <button class="btn ghost" id="extend">+ Extend</button>
          <button class="btn ghost" id="skip">Skip ⏭</button>
          <button class="btn" id="pause">Pause</button>
          <button class="btn ghost danger-text" id="end">End</button>
        </div>
      </div>
      <div class="run-main">
        <div class="cur">
          <div class="cur-ctx" id="ctx"></div>
          <div class="cur-name" id="cname"></div>
          <div class="cur-rem"><span id="rem"></span><small id="remu"></small></div>
          <div class="bar"><i id="prog"></i></div>
          <div class="cur-target" id="ctarget"></div>
          <div class="next" id="next"></div>
        </div>
        <div class="tiles">
          <div class="tile hr-tile" id="pwtile"><label>Power <span class="z" id="pz"></span></label><div class="v" id="pw"></div><span class="u">watts</span></div>
          <div class="tile inc-tile"><label id="tlabel">Target</label>
            <div class="v" id="tw"></div><span class="u" id="tu"></span>
            <div class="nudge"><button data-n="-1">−</button><button data-n="1">+</button></div>
          </div>
          <div class="tile"><label>Watts per kilo</label><div class="v" id="wkg"></div><span class="u">W/kg</span></div>
          <div class="tile"><label>Cadence</label><div class="v" id="cad"></div><span class="u" id="cadu">rpm</span></div>
          <div class="tile hr-tile" id="hrtile"><label>Heart rate <span class="z" id="zone"></span></label><div class="v" id="hrv"></div><span class="u">bpm</span></div>
          <div class="tile"><label>Time</label><div class="v" id="elapsed"></div><span class="u" id="left"></span></div>
        </div>
      </div>
      <div class="graph power"><canvas id="pwc"></canvas></div>
      <div class="graph hr"><canvas id="hrc"></canvas></div>
      ${app.sim ? `<div class="simbar">Simulator: cadence <input type="range" id="simc" min="0" max="120" value="${app.bike.simCadence}">
        effort without ERG <input type="range" id="sime" min="0" max="400" value="${app.bike.simEffort}">
        · rate <select id="simr">${[1, 5, 20, 60].map((r) => `<option ${r === (window.__simRate || 1) ? 'selected' : ''}>${r}</option>`).join('')}</select>×</div>` : ''}
    </div>`;
  ui.bindPills('.run');

  $('#pause').onclick = () => (eng.state === 'running' ? eng.pause() : eng.resume());
  $('#skip').onclick = () => eng.skip();
  $('#extend').onclick = () => { eng.extend(); ui.toast('Step extended'); };
  $('#erg').onclick = () => eng.toggleErg();
  $('#end').onclick = async () => { if (await ui.confirmBox('End the ride now and save it?', 'End & save', false)) eng.stop(); };
  $$('.nudge button').forEach((b) => (b.onclick = () => eng.nudge(+b.dataset.n)));
  if (app.sim) {
    $('#simc').oninput = (e) => (app.bike.simCadence = +e.target.value);
    $('#sime').oninput = (e) => (app.bike.simEffort = +e.target.value);
    $('#simr').onchange = (e) => (window.__simRate = +e.target.value);
  }

  // Where each step sits in time: finished steps as ridden, the rest as planned.
  const segments = () => {
    let t = 0;
    return eng.steps.map((st, i) => {
      const lap = eng.laps.find((l) => l.idx === i);
      let dur = st.measure === 'open' ? OPEN_EST : st.amount;
      if (lap) dur = lap.endT - lap.startT;
      else if (i === eng.stepIdx) dur = Math.max(eng.stepT, st.measure === 'open' ? OPEN_EST : eng.target);
      const seg = { t0: t, t1: t + dur, w0: lap ? lap.w0 : eng.wattsAt(st, 0), w1: lap ? lap.w1 : eng.wattsAt(st, 1), done: i < eng.stepIdx };
      t += dur;
      return seg;
    });
  };
  const amt = (st) => (st.measure === 'open' ? 'open' : fmtTime(st.amount));
  const planText = (st) => {
    const a = eng.wattsAt(st, 0), b = eng.wattsAt(st, 1);
    return a == null ? 'no target' : a === b ? `${a} W` : `${a}→${b} W`;
  };

  const render = () => {
    const st = eng.step;
    if (!st) return;
    const { power, cadence } = eng.live();
    const target = eng.isErg ? eng.targetWatts : null;
    const tailW = eng.samples.slice(-3).map((x) => x.w).filter((w) => w != null);
    const w3 = eng.state === 'running' && tailW.length && power != null ? Math.round(tailW.reduce((a, b) => a + b, 0) / tailW.length) : power;

    $('.cur').style.setProperty('--c', target != null ? powerZone(target, prof.ftp).color : typeInfo(st.type).color);
    $('#ctx').textContent = st.context || (eng.steps.length > 1 ? `Step ${eng.stepIdx + 1} of ${eng.steps.length}` : '');
    $('#cname').textContent = st.name;
    const open = st.measure === 'open';
    $('#rem').textContent = open ? fmtTime(Math.floor(eng.stepT)) : fmtTime(Math.max(0, Math.ceil(eng.remaining)));
    $('#remu').textContent = open ? ' elapsed' : ' left';
    $('#prog').style.width = (eng.progress * 100).toFixed(1) + '%';
    $('#ctarget').textContent = `${open ? '' : `${amt(st)}${eng.extra ? ` (+${fmtTime(eng.extra)})` : ''} at `}${open && !st.power ? 'Ride as you like' : planText(st)}${open && st.power ? ' until you stop' : ''}${st.cadence ? ` · ${st.cadence} rpm` : ''}`;
    const nx = eng.nextStep;
    $('#next').innerHTML = nx ? `Next: <b>${esc(nx.name)}</b> · ${amt(nx)} · ${planText(nx)}` : 'Last step';
    $('#extend').style.visibility = open ? 'hidden' : '';
    $('#skip').textContent = nx ? 'Skip ⏭' : 'Finish ⏭';

    // Without an FTP there are no power zones to show.
    const pz = power != null && prof.ftp ? powerZone(w3, prof.ftp) : null;
    $('#pw').textContent = w3 ?? '--';
    $('#pz').textContent = pz ? pz.name : '';
    $('#pwtile').style.setProperty('--zc', pz ? pz.color : 'transparent');
    $('#wkg').textContent = w3 != null && prof.weightKg ? (w3 / prof.weightKg).toFixed(1) : '--';
    $('#cad').textContent = cadence ?? '--';
    $('#cadu').textContent = st.cadence ? `rpm · aim for ${st.cadence}` : 'rpm';

    $('#erg').textContent = `ERG ${eng.erg ? 'on' : 'off'}`;
    $('#erg').style.visibility = st.power ? '' : 'hidden';
    if (target != null) {
      $('#tlabel').textContent = 'Target';
      $('#tw').textContent = target;
      $('#tu').textContent = eng.coasting && eng.state === 'running' ? 'watts · starts when you pedal'
        : st.power.unit === 'wkg' ? `watts · ${(target / prof.weightKg).toFixed(1)} W/kg` : `watts · intensity ${Math.round(eng.bias * 100)}%`;
    } else {
      $('#tlabel').textContent = 'Slope';
      $('#tw').textContent = trimNum(eng.grade);
      $('#tu').textContent = '%';
    }

    const hr = eng.heartRate(), z = zoneOf(hr, s.hrZones);
    $('#hrv').textContent = hr ?? '--';
    $('#zone').textContent = z >= 0 ? s.hrZones[z].name : '';
    $('#hrtile').style.setProperty('--zc', z >= 0 ? s.hrZones[z].color : 'transparent');
    $('#elapsed').textContent = fmtTime(Math.floor(eng.t));
    const segs = segments(), total = segs[segs.length - 1].t1;
    const left = eng.steps.slice(eng.stepIdx).some((x) => x.measure === 'open') ? '' : ` · ${fmtTime(Math.max(0, total - eng.t))} left`;
    $('#left').textContent = `${distNum(eng.dist, s, 1)} ${distUnit(s)}${left}`;
    $('#pause').textContent = eng.state === 'paused' ? 'Resume' : 'Pause';
    $('#pause').classList.toggle('pulse', eng.state === 'paused');
    document.body.classList.toggle('paused', eng.state === 'paused');

    drawRide($('#pwc'), { samples: eng.samples, segments: segs, xMax: total, ftp: prof.ftp, now: eng.t });
    drawHr($('#hrc'), { samples: eng.samples, xMax: total, zones: s.hrZones, maxHr: s.maxHr, compact: true, now: eng.t });
  };
  return render;
}

// ---------------- Summary and detail ----------------

export function rideStatTiles(ui, r) {
  const s = ui.app.settings, { stat } = ui;
  return [
    stat('Time', fmtTime(r.activeSec)),
    stat('Avg power', r.avgPower != null ? `${r.avgPower} W` : '--'),
    stat('Avg W/kg', r.avgPower != null && r.weightKg ? (r.avgPower / r.weightKg).toFixed(2) : '--'),
    stat('Normalized', r.np != null ? `${r.np} W` : '--'),
    stat('Max power', r.maxPower != null ? `${r.maxPower} W` : '--'),
    stat('Work', `${r.kj ?? 0} kJ`),
    stat('TSS', r.tss ?? '--'),
    stat('Avg cadence', r.avgCad ?? '--'),
    stat('Avg HR', r.avgHr ?? '--'),
    stat('Max HR', r.maxHr ?? '--'),
    stat('Distance (est.)', fmtDist(r.distance, s, 1)),
  ].join('');
}

export function viewRideDetail(ui, r) {
  const { app, view, $ } = ui;
  const s = app.settings;
  const laps = r.laps.map((l) => ({ ...l, t: l.endT - l.startT, ...rideStats(r.samples.filter((x) => x.t > l.startT && x.t <= l.endT), r.ftp) }));
  const plan = (l) => (l.w0 == null ? 'free' : l.w0 === l.w1 ? `${l.w0} W` : `${l.w0}→${l.w1} W`);
  view.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div><h1>${esc(r.name)}</h1><div class="muted">${fmtDate(r.startedAt)}</div></div>
        <div class="row">
          <button class="btn ghost" id="back">Back</button>
          <button class="btn ghost danger-text" id="del">Delete</button>
          <button class="btn" id="fit">Download .fit</button>
        </div>
      </div>
      <div class="stats">${rideStatTiles(ui, r)}</div>
      <h2>Power</h2>
      <div class="graph detail"><canvas id="pwc"></canvas></div>
      <div class="legend small"><span><i style="background:#fff"></i>Your power</span>${r.ftp ? POWER_ZONES.map((z) => `<span><i style="background:${z.color}"></i>${z.name} ${Math.round(z.min * r.ftp)}+ W</span>`).join('') : ''}</div>
      <h2>Heart rate</h2>
      <div class="graph detail"><canvas id="hrc"></canvas></div>
      <h2>Intervals</h2>
      <table class="tbl laps">
        <thead><tr><th>#</th><th>Step</th><th></th><th>Time</th><th>Target</th><th>Avg power</th><th>Max</th><th>Cadence</th><th>Avg HR</th><th>Max HR</th></tr></thead>
        <tbody>${laps.map((l, i) => `<tr>
          <td>${i + 1}</td><td><span class="sw" style="background:${typeInfo(l.type).color}"></span>${esc(l.name)}${l.skipped ? ' <span class="tag">cut short</span>' : ''}</td>
          <td class="muted small">${esc(l.context || '')}</td><td>${fmtTime(l.t)}</td><td>${plan(l)}</td>
          <td>${l.avgPower != null ? l.avgPower + ' W' : '--'}</td><td>${l.maxPower ?? '--'}</td><td>${l.avgCad ?? '--'}</td><td>${l.avgHr ?? '--'}</td><td>${l.maxHr ?? '--'}</td></tr>`).join('')}</tbody>
      </table>
    </div>`;
  return () => {
    drawRide($('#pwc'), { samples: r.samples, segments: r.laps.map((l) => ({ t0: l.startT, t1: l.endT, w0: l.w0, w1: l.w1, done: true })), xMax: r.activeSec, ftp: r.ftp });
    drawHr($('#hrc'), { samples: r.samples, xMax: r.activeSec, zones: s.hrZones, maxHr: s.maxHr });
  };
}

