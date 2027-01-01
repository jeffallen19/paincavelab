// Workout model.
//
// Workout = { id, name, notes, blocks: Node[], created, updated }
// Node    = Step | Repeat
// Step    = { id, kind:'step', type, measure:'time'|'distance'|'open', value:{min,max}, unit:'mi'|'km'|'m'|null,
//             incline:number, label:string }
//   value is seconds for time, or a number in `unit` for distance. max == null (or == min) means no range.
// Bike workouts have `sport: 'bike'` (missing means run). Their steps are by time (or open) and carry:
//   power: { unit:'ftp'|'w'|'wkg', from, to|null }   `to` makes it a ramp; ignored for type 'freeride'
//   cadence: number|null                             suggested rpm, display only
// Repeat  = { id, kind:'repeat', count:{min,max}, children: Node[], between: Step|null, skipLast?: bool }
//   `between` is the recovery that runs after each rep, including the last one
//   (unless skipLast is set), e.g. "400 fast, 90 s jog" × 4.

import { uid, toMeters, fmtAmount, M_PER_MI, trimNum } from './util.js?v=0.7.2';

export const STEP_TYPES = [
  { id: 'warmup', name: 'Warm-up', color: '#5b8def', intensity: 2 },
  { id: 'easy', name: 'Easy', color: '#3fb6a8', intensity: 0 },
  { id: 'steady', name: 'Steady', color: '#e2c044', intensity: 0 },
  { id: 'tempo', name: 'Tempo', color: '#f08a3c', intensity: 0 },
  { id: 'fast', name: 'Fast', color: '#ef4b5f', intensity: 0 },
  { id: 'stride', name: 'Stride', color: '#c560e8', intensity: 0 },
  { id: 'recovery', name: 'Recovery jog', color: '#7f8ea3', intensity: 1 },
  { id: 'cooldown', name: 'Cool-down', color: '#5b8def', intensity: 3 },
];
// Bike step types. "freeride" has no power target (the trainer simulates a flat road or a slope).
export const BIKE_STEP_TYPES = [
  { id: 'bwarmup', name: 'Warm-up', color: '#5b8def', intensity: 2 },
  { id: 'bsteady', name: 'Steady', color: '#4cd07d', intensity: 0 },
  { id: 'binterval', name: 'Interval', color: '#ef4b5f', intensity: 0 },
  { id: 'brecovery', name: 'Recovery', color: '#7f8ea3', intensity: 1 },
  { id: 'freeride', name: 'Free ride', color: '#c560e8', intensity: 0 },
  { id: 'bcooldown', name: 'Cool-down', color: '#5b8def', intensity: 3 },
];
// A mile or km of a replayed trail run (trail.js). Not offered in the workout builder.
const TRAIL_TYPE = { id: 'trail', name: 'Trail', color: '#4cd07d', intensity: 0 };
export const typeInfo = (id) => (id === 'trail' ? TRAIL_TYPE : null) || STEP_TYPES.find((t) => t.id === id) || BIKE_STEP_TYPES.find((t) => t.id === id) || STEP_TYPES[1];
export const sportOf = (w) => w?.sport || 'run';

export function newStep(over = {}) {
  return {
    id: uid(),
    kind: 'step',
    type: 'easy',
    measure: 'distance',
    value: { min: 1, max: null },
    unit: 'mi',
    incline: 1,
    label: '',
    ...over,
  };
}

export function newRepeat(over = {}) {
  return {
    id: uid(),
    kind: 'repeat',
    count: { min: 4, max: null },
    children: [newStep({ type: 'fast', value: { min: 400, max: null }, unit: 'm' })],
    between: newStep({ type: 'recovery', measure: 'time', value: { min: 90, max: null }, unit: null }),
    ...over,
  };
}

export function newStrides() {
  return newRepeat({
    count: { min: 4, max: null },
    children: [newStep({ type: 'stride', measure: 'time', value: { min: 20, max: null }, unit: null, incline: 1 })],
    between: newStep({ type: 'easy', measure: 'time', value: { min: 40, max: null }, unit: null, incline: 1 }),
  });
}

export function newWorkout() {
  return {
    id: uid(),
    name: 'New workout',
    notes: '',
    blocks: [
      newStep({ type: 'warmup', value: { min: 1, max: null } }),
      newRepeat(),
      newStep({ type: 'cooldown', value: { min: 1, max: null } }),
    ],
    created: Date.now(),
    updated: Date.now(),
  };
}

// Jeff's example: 2-3 mi easy warm-up with a couple of strides, 2-3 x (4 x 400 fast w/ 90 s jog, 3 min between sets),
// 1-2 mi steady, 1-3 mi easy.
export function exampleWorkout() {
  return {
    id: uid(),
    name: '400s ladder session (example)',
    notes: '2–3 mi easy with strides, 2–3 × (4 × 400 fast / 90 s jog) with 3 min between sets, 1–2 mi steady, 1–3 mi easy.',
    blocks: [
      newStep({ type: 'warmup', value: { min: 2, max: 3 }, unit: 'mi', incline: 1 }),
      newRepeat({
        count: { min: 2, max: null },
        children: [newStep({ type: 'stride', measure: 'time', value: { min: 20, max: null }, unit: null, incline: 1 })],
        between: newStep({ type: 'easy', measure: 'time', value: { min: 60, max: null }, unit: null, incline: 1 }),
      }),
      newRepeat({
        count: { min: 2, max: 3 },
        children: [
          newRepeat({
            count: { min: 4, max: null },
            children: [newStep({ type: 'fast', value: { min: 400, max: null }, unit: 'm', incline: 1 })],
            between: newStep({ type: 'recovery', measure: 'time', value: { min: 90, max: null }, unit: null, incline: 1 }),
          }),
        ],
        between: newStep({ type: 'easy', measure: 'time', value: { min: 180, max: null }, unit: null, incline: 1 }),
      }),
      newStep({ type: 'steady', value: { min: 1, max: 2 }, unit: 'mi', incline: 1 }),
      newStep({ type: 'cooldown', value: { min: 1, max: 3 }, unit: 'mi', incline: 1 }),
    ],
    created: Date.now(),
    updated: Date.now(),
  };
}

export function freeRunWorkout() {
  return {
    id: 'free-run',
    name: 'Free run',
    notes: '',
    blocks: [newStep({ id: 'free', type: 'easy', measure: 'open', value: { min: 0, max: null }, unit: null, incline: 1 })],
  };
}

// ---- Bike ----
export function newBikeStep(over = {}) {
  return {
    id: uid(), kind: 'step', type: 'bsteady', measure: 'time', value: { min: 300, max: null }, unit: null,
    power: { unit: 'ftp', from: 70, to: null }, cadence: null, label: '', ...over,
  };
}
const bikeStep = (type, sec, from, to = null, over = {}) =>
  newBikeStep({ type, value: { min: sec, max: null }, power: { unit: 'ftp', from, to }, ...over });

export function newBikeRepeat(n = 4, work = bikeStep('binterval', 240, 100), rest = bikeStep('brecovery', 180, 50)) {
  return { id: uid(), kind: 'repeat', count: { min: n, max: null }, children: [work], between: rest };
}
export function newBikeWorkout(over = {}) {
  return {
    id: uid(), sport: 'bike', name: 'New bike workout', notes: '',
    blocks: [bikeStep('bwarmup', 600, 45, 75), newBikeRepeat(), bikeStep('bcooldown', 300, 60, 40)],
    created: Date.now(), updated: Date.now(), ...over,
  };
}
export function exampleBikeWorkouts() {
  return [
    newBikeWorkout({
      name: 'VO2 max 5 × 3 min (example)',
      blocks: [bikeStep('bwarmup', 600, 45, 75), newBikeRepeat(5, bikeStep('binterval', 180, 115, null, { cadence: 95 }), bikeStep('brecovery', 180, 50)), bikeStep('bcooldown', 480, 60, 40)],
    }),
    newBikeWorkout({
      name: 'Sweet spot 3 × 10 min (example)',
      blocks: [bikeStep('bwarmup', 600, 45, 75), newBikeRepeat(3, bikeStep('binterval', 600, 90, null, { cadence: 90 }), bikeStep('brecovery', 300, 55)), bikeStep('bcooldown', 300, 60, 40)],
    }),
  ];
}
export function freeRideWorkout() {
  return {
    id: 'free-ride', sport: 'bike', name: 'Free ride', notes: '',
    blocks: [newBikeStep({ id: 'free', type: 'freeride', measure: 'open', value: { min: 0, max: null } })],
  };
}
// Robo bike: ramp up to the target W/kg, hold it (for a set time, or until skipped/ended), optional cool-down.
// r = { wkg, warmMin, warmFrom, holdMin (0 = open), coolMin }
export function roboWorkout(r) {
  const wkg = (from, to = null) => ({ unit: 'wkg', from, to });
  const blocks = [];
  if (r.warmMin > 0) blocks.push(newBikeStep({ id: 'rw', type: 'bwarmup', value: { min: r.warmMin * 60, max: null }, power: wkg(r.warmFrom, r.wkg) }));
  blocks.push(newBikeStep({
    id: 'rh', label: 'Hold', power: wkg(r.wkg),
    ...(r.holdMin > 0 ? { value: { min: r.holdMin * 60, max: null } } : { measure: 'open', value: { min: 0, max: null } }),
  }));
  if (r.coolMin > 0) blocks.push(newBikeStep({ id: 'rc', type: 'bcooldown', value: { min: r.coolMin * 60, max: null }, power: wkg(r.wkg * 0.7, r.wkg * 0.4) }));
  return { id: 'robo', sport: 'bike', name: `Robo bike ${trimNum(r.wkg)} W/kg`, notes: '', blocks };
}

export const isRange = (v) => v && v.max != null && v.max !== '' && +v.max !== +v.min;

// Increment used for range choices and the Extend button.
export function stepIncrement(step) {
  if (step.measure === 'time') return step.value.min >= 600 ? 300 : 60;
  if (step.unit === 'mi') return 0.25;
  if (step.unit === 'km') return 0.5;
  return 100;
}

// Every node with a range, in workout order, for the "choose your workout" screen.
export function collectRanges(blocks, out = []) {
  for (const n of blocks) {
    if (n.kind === 'repeat') {
      if (isRange(n.count)) out.push({ node: n, what: 'count', min: +n.count.min, max: +n.count.max, inc: 1 });
      collectRanges(n.children, out);
      if (n.between) collectRanges([n.between], out);
    } else if (isRange(n.value)) {
      const inc = stepIncrement(n);
      out.push({ node: n, what: 'value', min: +n.value.min, max: +n.value.max, inc });
    }
  }
  return out;
}

const P_UNIT = { ftp: '%', w: ' W', wkg: ' W/kg' };
export function fmtPower(p) {
  const ramp = p.to != null && +p.to !== +p.from;
  return `${trimNum(p.from)}${ramp ? `→${trimNum(p.to)}` : ''}${P_UNIT[p.unit]}`;
}

export function describeStep(s) {
  const t = typeInfo(s.type);
  const name = s.label || t.name;
  const pw = s.power && s.type !== 'freeride' ? ` @ ${fmtPower(s.power)}` : '';
  return `${name} · ${fmtAmount(s.measure, s.value, s.unit)}${pw}`;
}

export function describeNode(n) {
  if (n.kind === 'step') return describeStep(n);
  const c = isRange(n.count) ? `${n.count.min}–${n.count.max}` : n.count.min;
  const inner = n.children.map(describeNode).join(', ');
  const btw = n.between ? ` + ${describeStep(n.between)} after each${n.skipLast ? ' (not the last)' : ''}` : '';
  return `${c} × (${inner})${btw}`;
}

// Flatten a workout into an executable list of steps.
// choices: { [nodeId]: chosenValue } for ranges (falls back to min).
export function flatten(workout, choices = {}) {
  const out = [];
  const pick = (node, v) => {
    if (choices[node.id] != null) return +choices[node.id];
    return +v.min;
  };
  const emit = (s, ctx) => {
    const amount = s.measure === 'time' ? pick(s, s.value) : s.measure === 'distance' ? toMeters(pick(s, s.value), s.unit) : null;
    out.push({
      idx: out.length,
      nodeId: s.id,
      type: s.type,
      name: s.label || typeInfo(s.type).name,
      measure: s.measure,
      amount, // seconds or meters, null for open
      unit: s.unit,
      displayAmount: s.measure === 'distance' ? pick(s, s.value) : amount,
      incline: +s.incline || 0,
      context: ctx.map((c) => `${c.label} ${c.i}/${c.n}`).join(' · '),
      isBetween: !!s.__between,
      ...(s.power ? { power: s.type === 'freeride' ? null : { ...s.power }, cadence: s.cadence || null } : {}),
    });
  };
  const walk = (nodes, ctx, depth) => {
    for (const n of nodes) {
      if (n.kind === 'step') emit(n, ctx);
      else {
        const count = Math.max(1, Math.round(pick(n, n.count)));
        const label = depth === 0 && hasNestedRepeat(n) ? 'Set' : 'Rep';
        for (let i = 1; i <= count; i++) {
          const c2 = [...ctx, { label, i, n: count }];
          walk(n.children, c2, depth + 1);
          if (n.between && (i < count || !n.skipLast)) emit({ ...n.between, __between: true }, c2);
        }
      }
    }
  };
  walk(workout.blocks, [], 0);
  return out;
}

const hasNestedRepeat = (n) => n.children.some((c) => c.kind === 'repeat');

// Estimated duration of a flattened step, seconds.
export function estDuration(step, settings) {
  if (step.measure === 'time') return step.amount;
  if (step.measure === 'open') return 1800;
  const secPerMile = settings.estPace[step.type] || 540;
  return (step.amount / M_PER_MI) * secPerMile;
}

export function summarize(steps, settings) {
  let sec = 0, m = 0;
  for (const s of steps) {
    const d = estDuration(s, settings);
    sec += d;
    m += s.measure === 'distance' ? s.amount : (s.measure === 'time' ? (d / (settings.estPace[s.type] || 540)) * M_PER_MI : 0);
  }
  return { sec, m };
}

export function validateWorkout(w) {
  const errs = [];
  const check = (n) => {
    if (n.kind === 'step') {
      if (n.power && n.type !== 'freeride' && !(+n.power.from > 0)) errs.push(`${typeInfo(n.type).name}: enter a power target`);
      if (n.measure !== 'open' && !(+n.value.min > 0)) errs.push(`${typeInfo(n.type).name}: enter an amount`);
      if (isRange(n.value) && +n.value.max < +n.value.min) errs.push(`${typeInfo(n.type).name}: range max is below min`);
    } else {
      if (!(+n.count.min >= 1)) errs.push('Repeat: count must be at least 1');
      if (!n.children.length) errs.push('Repeat: add at least one step');
      n.children.forEach(check);
      if (n.between) check(n.between);
    }
  };
  if (!w.blocks.length) errs.push('Add at least one step');
  w.blocks.forEach(check);
  return errs;
}

export { trimNum };
