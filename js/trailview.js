// Trail run screens: the card, the start screen and the run screen. `ui` is the set of helpers from app.js.

import {
  esc, fmtTime, fmtDist, distNum, distUnit, fmtPace, paceUnit, fmtSpeed, speedUnit, fmtElev, trimNum, clamp,
  M_PER_MI, M_PER_KM,
} from './util.js?v=0.7.2';
import { trailStats, trailSteps, hills, hillColor, bands, BANDS, KINDS, gradeBetween, elevAt, timeAt } from './trail.js?v=0.7.2';
import { drawHr, zoneOf } from './charts.js?v=0.7.2';

const trailDate = (t) => (t.start ? new Date(t.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const pct = (g) => `${g < 0 && Math.round(g) ? '−' : ''}${Math.abs(Math.round(g))}%`;

// Elevation drawing, colored by steepness. `from`/`to` (meters) dim what won't be run; `pos` marks the runner.
export function trailSvg(trail, { from = 0, to = trail.distance, pos = null, cls = '' } = {}) {
  const W = 1000, H = 100;
  const lo = Math.min(...trail.elev), hi = Math.max(...trail.elev);
  const span = Math.max(hi - lo, 30); // keep a flat run looking flat
  const x = (d) => +((d / trail.distance) * W).toFixed(1), y = (d) => +(H - 6 - ((elevAt(trail, d) - lo) / span) * (H - 14)).toFixed(1);
  const dx = Math.max(trail.gap, trail.distance / 500);
  const areas = bands(trail).map((h) => {
    let p = `M${x(h.from)} ${H}L${x(h.from)} ${y(h.from)}`;
    for (let d = h.from + dx; d < h.to; d += dx) p += `L${x(d)} ${y(d)}`;
    return `<path d="${p}L${x(h.to)} ${y(h.to)}L${x(h.to)} ${H}Z" fill="${h.color}"/>`;
  }).join('');
  const shade = (a, b) => (b > a ? `<rect x="${x(a)}" y="0" width="${x(b) - x(a)}" height="${H}" class="off"/>` : '');
  return `<svg class="trail-svg ${cls}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${areas}${shade(0, from)}${shade(to, trail.distance)}
    ${pos == null ? '' : `<line class="here" x1="${x(pos)}" x2="${x(pos)}" y1="0" y2="${H}" vector-effect="non-scaling-stroke"/>`}</svg>`;
}

const key = `<div class="legend small trail-key">${BANDS.map((b) => `<span><i style="background:${b.color}"></i>${b.label}</span>`).join('')}</div>`;

export function trailCard(w, s) {
  const t = w.trail, st = trailStats(t);
  return `<div class="card wcard" data-id="${esc(w.id)}">
    <div class="wcard-main" data-act="start">
      <h3>${esc(w.name)} <span class="tag">trail</span></h3>
      ${trailSvg(t)}
      <p class="small">${fmtDist(t.distance, s, 1)} · ${fmtElev(st.gain, s)} of climbing${st.sec ? ` · ${fmtTime(st.sec)} on the trail` : ''}${t.start ? ` · ${trailDate(t)}` : ''}</p>
    </div>
    <div class="wcard-actions">
      <button class="btn" data-act="start">Start</button>
      <button class="btn ghost danger-text" data-act="del">Delete</button>
    </div>
  </div>`;
}

export async function viewTrailStart(ui, w) {
  const { app, view, $, $$, db } = ui, s = app.settings, t = w.trail;
  const size = s.units === 'metric' ? M_PER_KM : M_PER_MI;
  const inc = size / 2;
  const saved = (await db.kvGet('choices:' + w.id)) || {};
  const plan = { from: saved.from ?? 0, to: saved.to ?? t.distance, scale: saved.scale ?? 1 };

  view.innerHTML = `
    <div class="page start">
      <div class="page-head"><input class="title-input" id="tname" maxlength="80" value="${esc(w.name)}" aria-label="Name"><button class="btn ghost" id="back">Back</button></div>
      <div class="summary"><div id="prof"></div><div class="small" id="est"></div></div>
      <div class="choices">
        ${[['from', 'Start at'], ['to', 'Finish at'], ['scale', 'Hill strength', 'Lower makes every climb and descent gentler']].map(([k, label, hint]) => `
          <div class="choice" data-k="${k}"><div><b>${label}</b>${hint ? ` <span class="muted small">${hint}</span>` : ''}</div>
            <div class="stepper"><button data-d="-1" aria-label="${label}, less">−</button><span class="val"></span><button data-d="1" aria-label="${label}, more">+</button></div></div>`).join('')}
      </div>
      <h2>Devices</h2>
      ${ui.devicePills('run')}
      <p class="muted small">You control speed on the treadmill. The app changes the incline to follow the trail, a few seconds ahead of you, and it keeps changing during the run. Start the belt whenever you're ready.</p>
      <div class="row"><button class="btn huge" id="go">Start trail run</button></div>
    </div>`;
  ui.bindPills('.devices-big');

  const render = () => {
    const range = app.tm.inclineRange;
    const st = trailStats(t, { ...plan, range });
    $('#prof').innerHTML = trailSvg(t, { ...plan, cls: 'big' }) + key;
    $('[data-k="from"] .val').textContent = fmtDist(plan.from, s, 1);
    $('[data-k="to"] .val').textContent = fmtDist(plan.to, s, 1);
    $('[data-k="scale"] .val').textContent = `${Math.round(plan.scale * 100)}%`;
    $('#est').innerHTML = `<b>${fmtDist(plan.to - plan.from, s, 1)}</b> · trail climb ${fmtElev(st.gain, s)}, treadmill ${fmtElev(st.deckGain, s)}
      · steepest climb ${pct(st.steepest)}${st.sec ? ` · you ran this part in ${fmtTime(st.sec)}` : ''}
      <br><span class="muted">The treadmill goes from ${trimNum(range.min)}% to ${trimNum(range.max)}%. Anything steeper runs at that limit.</span>`;
  };
  render();
  app.cleanup.push(app.tm.on('status', render)); // the real range arrives on connecting

  $$('.choice').forEach((el) => el.addEventListener('click', (e) => {
    const d = +e.target.closest('[data-d]')?.dataset.d;
    if (!d) return;
    const k = el.dataset.k;
    if (k === 'scale') plan.scale = clamp(Math.round((plan.scale + d * 0.05) * 100) / 100, 0.3, 1);
    else {
      // Move between half miles (or km). The far end of the trail counts as a stop too.
      const next = (d > 0 ? Math.floor(plan[k] / inc + 1.001) : Math.ceil(plan[k] / inc - 1.001)) * inc;
      const v = clamp(next, 0, t.distance);
      if (k === 'from' ? plan.to - v < 200 : v - plan.from < 200) return;
      plan[k] = v;
    }
    render();
  }));
  $('#tname').onchange = async (e) => {
    const name = e.target.value.trim();
    if (!name) { e.target.value = w.name; return; }
    w.name = name;
    await db.update('workouts', w.id, (cur) => (cur ? { ...cur, name, updated: Date.now() } : undefined));
    ui.toast('Saved');
  };
  $('#back').onclick = () => (location.hash = '#/workouts');
  $('#go').onclick = async () => {
    await db.kvSet('choices:' + w.id, plan);
    await ui.launch({ ...w, plan }, trailSteps(t, plan, s));
  };
}

// The run screen. Returns the function that refreshes it.
export function viewTrailRun(ui) {
  const { app, view, $, $$ } = ui;
  const eng = app.engine, s = app.settings, t = eng.trail, plan = eng.plan;
  view.innerHTML = `
    <div class="run trail">
      <div class="run-top">
        <div class="rt-name">${esc(eng.workout.name)}</div>
        <div class="row tight">
          <button class="pill" data-dev="tm"><span class="dot"></span><span class="lbl"></span></button>
          <button class="pill" data-dev="hr"><span class="dot"></span><span class="lbl"></span></button>
        </div>
        <div class="row tight">
          <button class="btn ghost" id="skip"></button>
          <button class="btn" id="pause">Pause</button>
          <button class="btn ghost danger-text" id="end">End</button>
        </div>
      </div>
      <div class="run-main">
        <div class="cur">
          <div class="cur-ctx" id="ctx"></div>
          <div class="cur-name" id="cname"></div>
          <div class="cur-rem"><span id="rem"></span><small> ${distUnit(s)} left</small></div>
          <div class="bar"><i id="prog"></i></div>
          <div class="cur-target" id="ctarget"></div>
          <div class="next" id="next"></div>
        </div>
        <div class="tiles">
          <div class="tile"><label>Pace</label><div class="v" id="pace"></div><span class="u" id="paceu"></span></div>
          <div class="tile"><label>Speed</label><div class="v" id="speed"></div><span class="u">${speedUnit(s)}</span></div>
          <div class="tile inc-tile"><label>Incline</label><div class="v" id="inc"></div><span class="u" id="incu"></span>
            <div class="nudge"><button data-n="-0.5" aria-label="Less incline">−</button><button data-n="0.5" aria-label="More incline">+</button></div></div>
          <div class="tile hr-tile" id="hrtile"><label>Heart rate <span id="zone"></span></label><div class="v" id="hrv"></div><span class="u">bpm</span></div>
          <div class="tile"><label>Distance</label><div class="v" id="dist"></div><span class="u" id="distu"></span></div>
          <div class="tile"><label>Time</label><div class="v" id="elapsed"></div><span class="u" id="left"></span></div>
        </div>
      </div>
      <div class="graph elev" id="elev"></div>
      <div class="graph hr"><canvas id="hrc"></canvas></div>
      ${app.sim ? `<div class="simbar">Simulator: speed <input type="range" id="simv" min="0" max="7" step="0.1" value="${app.tm.simSpeed}"> <span id="simvl"></span>
        · rate <select id="simr">${[1, 5, 20, 60].map((r) => `<option ${r === (window.__simRate || 1) ? 'selected' : ''}>${r}</option>`).join('')}</select>×</div>` : ''}
    </div>`;
  ui.bindPills('.run');
  $('#pause').onclick = () => (eng.state === 'running' ? eng.pause() : eng.resume());
  $('#skip').onclick = () => eng.skip();
  $('#end').onclick = async () => { if (await ui.confirmBox('End the run now and save it?', 'End & save', false)) eng.stop(); };
  $$('.nudge button').forEach((b) => (b.onclick = () => eng.nudgeIncline(+b.dataset.n)));
  if (app.sim) {
    const upd = () => { app.tm.simSpeed = +$('#simv').value; $('#simvl').textContent = `${fmtSpeed(app.tm.simSpeed, s)} ${speedUnit(s)}`; };
    $('#simv').oninput = upd; upd();
    $('#simr').onchange = (e) => (window.__simRate = +e.target.value);
  }

  // Draw the trail once, then only move the marker.
  $('#elev').innerHTML = key + trailSvg(t, { ...plan, pos: plan.from });
  const here = $('#elev .here');
  const list = hills(t);
  const trailSec = trailStats(t, plan).sec;

  return () => {
    const st = eng.step;
    if (!st) return;
    const d = app.tm.data || {}, pos = eng.pos, grade = eng.trailGrade;
    let i = list.findIndex((h) => pos < h.to);
    if (i < 0) i = list.length - 1;
    const hill = list[i], next = list[i + 1];
    const look = KINDS[hill.kind];
    $('.cur').style.setProperty('--c', hillColor(t, hill));
    $('#ctx').textContent = `${st.name} of ${eng.steps.length}`;
    $('#cname').textContent = hill.kind === 'flat' ? look : `${look} ${pct(gradeBetween(t, hill.from, hill.to))}`;
    $('#rem').textContent = distNum(eng.left, s);
    $('#prog').style.width = `${(((pos - plan.from) / (plan.to - plan.from)) * 100).toFixed(1)}%`;
    const then = t.time ? 50 / Math.max(1, timeAt(t, pos + 25) - timeAt(t, pos - 25)) : null;
    $('#ctarget').textContent = `Trail here ${pct(grade)}`
      + (hill.kind === 'flat' ? '' : ` · ${look.toLowerCase()} ends in ${fmtDist(Math.min(hill.to, plan.to) - pos, s)}`);
    $('#next').innerHTML = next && next.from < plan.to
      ? `Next: <span class="sw" style="background:${hillColor(t, next)}"></span><b>${KINDS[next.kind]}</b> · ${fmtDist(Math.min(next.to, plan.to) - next.from, s)}${next.kind === 'flat' ? '' : ` at ${pct(gradeBetween(t, next.from, next.to))}`}`
      : 'Last stretch';
    $('#skip').textContent = eng.nextStep ? `Skip ${s.units === 'metric' ? 'km' : 'mile'} ⏭` : 'Finish ⏭';

    $('#pace').textContent = fmtPace(d.speed, s);
    $('#paceu').textContent = paceUnit(s) + (then && pos > 25 && pos < t.distance - 25 ? ` · ${fmtPace(then, s)} on the trail` : '');
    $('#speed').textContent = fmtSpeed(d.speed ?? 0, s);
    $('#inc').textContent = (d.incline ?? eng.currentIncline).toFixed(1);
    $('#incu').textContent = `%${eng.adj ? ` · ${eng.adj > 0 ? '+' : '−'}${Math.abs(eng.adj)} from you` : plan.scale < 1 ? ` · hills at ${Math.round(plan.scale * 100)}%` : ''}`;
    const hr = eng.heartRate(), z = zoneOf(hr, s.hrZones);
    $('#hrv').textContent = hr ?? '--';
    $('#zone').textContent = z >= 0 ? s.hrZones[z].name : '';
    $('#hrtile').style.setProperty('--zc', z >= 0 ? s.hrZones[z].color : 'transparent');
    $('#dist').textContent = distNum(eng.dist, s);
    $('#distu').textContent = `${distUnit(s)} · climbed ${fmtElev(eng.climb, s)}`;
    $('#elapsed').textContent = fmtTime(eng.t);
    const ahead = eng.ahead();
    $('#left').textContent = ahead == null || eng.dist < 50 ? '' : `${fmtTime(Math.abs(ahead))} ${ahead >= 0 ? 'ahead of' : 'behind'} your trail run`;
    $('#pause').textContent = eng.state === 'paused' ? 'Resume' : 'Pause';
    $('#pause').classList.toggle('pulse', eng.state === 'paused');
    document.body.classList.toggle('paused', eng.state === 'paused');

    const x = (pos / t.distance) * 1000;
    here.setAttribute('x1', x); here.setAttribute('x2', x);
    // Until there's enough running to go by, guess the finish from the original time.
    const v = eng.dist > 200 ? eng.dist / eng.t : trailSec ? (plan.to - plan.from) / trailSec : 2.7;
    drawHr($('#hrc'), { samples: eng.samples, xMax: eng.t + eng.left / Math.max(v, 0.5), zones: s.hrZones, maxHr: s.maxHr, compact: true, now: eng.t });
  };
}
