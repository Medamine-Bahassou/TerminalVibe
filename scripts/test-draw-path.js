#!/usr/bin/env node
// Loop-test for the drag stroke compiler (electron/draw-path.js + its inline
// twin in browser-act.js). Pure Node: no Electron, no network.
//
// Simulates an Excalidraw-style freedraw pen receiving agent drag points:
//   emission  -> (t,x,y) events at the strategy's pacing
//   delivery  -> renderer coalescing: one pointermove kept per 16ms frame
//   render    -> Chaikin smoothing passes (pen smoothing eats corners,
//                overshoots sparse points) — measured against ideal geometry
// Agent points mimic the observed failures from a real "paint a house with
// the pen" request: bulging straight walls, missed corners (roof detached
// from walls), unclosed windows, overshoot hooks at stroke ends.
//
// Sweeps compiler parameters (eps / spacing / pace) and asserts the shipped
// defaults: near-perfect for corner-specified strokes (the instructed
// workflow), and materially better than legacy 1-segment-per-leg emission
// for noisy hand-estimated strokes. Also asserts the browser-act.js inline
// copy compiles identically (keep-in-sync guard).
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compileStroke, COMPILE_DEFAULTS } = require('../electron/draw-path');

const FRAME_MS = 16;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const P = (x, y) => ({ x, y });

// ---------- geometry ----------
function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}
function polyDist(p, poly) {
  let m = Infinity;
  for (let i = 1; i < poly.length; i++) m = Math.min(m, segDist(p, poly[i - 1], poly[i]));
  return m;
}
function samplesAlong(poly, step = 3) {
  const out = [];
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    const len = dist(a, b), n = Math.max(1, Math.round(len / step));
    for (let k = 0; k < n; k++) out.push(P(a.x + (b.x - a.x) * (k / n), a.y + (b.y - a.y) * (k / n)));
  }
  out.push(poly[poly.length - 1]);
  return out;
}
function chaikin(points, passes = 2) {
  // A freedraw stroke is an OPEN polyline: pen-down/pen-up endpoints are
  // preserved even for shapes meant to be closed (closure = last point
  // returning to the first). Smoothing cuts interior corners.
  let pts = points;
  for (let pass = 0; pass < passes; pass++) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      out.push(P(a.x * 0.75 + b.x * 0.25, a.y * 0.75 + b.y * 0.25));
      out.push(P(a.x * 0.25 + b.x * 0.75, a.y * 0.25 + b.y * 0.75));
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

// ---------- pen simulation ----------
function coalesce(events) {
  // Renderer coalescing: pointerdown (first event) always delivered; moves
  // then collapse to the last per 16ms frame; pen-up point always delivered.
  if (!events.length) return [];
  const kept = [events[0]];
  let bucket = Math.floor(events[0].t / FRAME_MS);
  for (let i = 1; i < events.length; i++) {
    const e = events[i], b = Math.floor(e.t / FRAME_MS);
    if (b !== bucket) { kept.push(e); bucket = b; }
    else if (kept.length > 1) kept[kept.length - 1] = e;
    else kept.push(e);
  }
  if (kept[kept.length - 1] !== events[events.length - 1]) kept.push(events[events.length - 1]);
  return kept.map(e => P(e.x, e.y));
}
function legacyEmit(points) {
  // Current shipped default for points[]: 1 segment per leg, 18ms/leg (browser-input).
  const evs = points.map((p, i) => ({ t: i * 18, x: p.x, y: p.y }));
  return evs;
}
function compiledEmit(points, opts) {
  const c = compileStroke(points, opts);
  const per = c.points.length > 1 ? c.durationMs / (c.points.length - 1) : 0;
  return c.points.map((p, i) => ({ t: i * per, x: p.x, y: p.y }));
}
function renderStroke(events) {
  const delivered = coalesce(events);
  return delivered.length >= 2 ? chaikin(delivered, 2) : delivered;
}
function scoreStroke(rendered, ideal) {
  const dev = Math.max(...samplesAlong(rendered).map(p => polyDist(p, ideal)));
  const closed = dist(ideal[0], ideal[ideal.length - 1]) < 1e-6;
  const miss = Math.max(...ideal.map(c => polyDist(c, rendered)));
  const gap = closed ? dist(rendered[0], rendered[rendered.length - 1]) : 0;
  return { dev, miss, gap, score: dev + miss + gap };
}

// ---------- ideal house geometry + agent-estimated points ----------
// Outline: one closed pentagon stroke — exactly the workflow the tool guide
// instructs (shared corner coordinates, return to start).
const idealOutline = [P(300, 520), P(300, 310), P(450, 200), P(600, 310), P(600, 520), P(300, 520)];
const idealWindow = [P(340, 350), P(410, 350), P(410, 420), P(340, 420), P(340, 350)];
const idealCrossV = [P(375, 350), P(375, 420)];
const idealCrossH = [P(340, 385), P(410, 385)];
const idealDoor = [P(435, 445), P(505, 445), P(505, 520), P(435, 520), P(435, 445)];
const idealSun = [];
for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI * 2; idealSun.push(P(820 + 45 * Math.cos(a), 140 + 45 * Math.sin(a))); }

// What an LLM actually emitted in the failure screenshot: noisy intermediates
// on straight walls (right wall bulges ~14px), TL corner cut (roof detached),
// end overshoot hook on the base, window not closed, scribbled cross.
const noisyOutline = [P(297, 525), P(299, 445), P(301, 368), P(307, 322), P(358, 270), P(449, 206),
  P(544, 264), P(601, 314), P(612, 392), P(614, 458), P(605, 521), P(520, 512), P(418, 529), P(332, 515), P(287, 535), P(298, 522)];
const noisyWindow = [P(341, 352), P(376, 348), P(409, 355), P(406, 388), P(412, 419), P(374, 424), P(344, 414), P(350, 396)];
const noisyCrossV = [P(373, 349), P(380, 382), P(371, 421)];
const noisyCrossH = [P(339, 388), P(372, 379), P(411, 387)];
const noisyDoor = [P(437, 447), P(468, 442), P(503, 449), P(501, 486), P(507, 519), P(466, 524), P(438, 516), P(441, 482)];
const noisySun = [];
for (let i = 0; i < 9; i++) { const a = (i / 8) * Math.PI * 2 + 0.35; noisySun.push(P(820 + 45 * Math.cos(a) + ((i * 37) % 11) - 5, 140 + 45 * Math.sin(a) + ((i * 53) % 9) - 4)); }
noisySun.push(P(noisySun[0].x + 9, noisySun[0].y + 6));

const cornerStrokes = [ // instructed workflow: corners only / endpoints only
  { name: 'outline-corners', ideal: idealOutline, raw: idealOutline },
  { name: 'window-corners', ideal: idealWindow, raw: idealWindow },
  { name: 'crossV-ends', ideal: idealCrossV, raw: idealCrossV },
  { name: 'crossH-ends', ideal: idealCrossH, raw: idealCrossH },
  { name: 'door-corners', ideal: idealDoor, raw: idealDoor },
];
const noisyStrokes = [
  { name: 'outline-noisy', ideal: idealOutline, raw: noisyOutline },
  { name: 'window-noisy', ideal: idealWindow, raw: noisyWindow },
  { name: 'crossV-noisy', ideal: idealCrossV, raw: noisyCrossV },
  { name: 'crossH-noisy', ideal: idealCrossH, raw: noisyCrossH },
  { name: 'door-noisy', ideal: idealDoor, raw: noisyDoor },
  { name: 'sun-noisy', ideal: idealSun, raw: noisySun },
];

// Guided workflow, imprecise hand: corners only (straight legs never get
// invented intermediates), closed shapes return to the exact start point,
// but every coordinate is still estimated ±3-6px and closure lands 4-6px
// off. This is the realistic target the compiler + guidance must nail.
const j = (p, dx, dy) => P(p.x + dx, p.y + dy);
const guidedOutline = [j(idealOutline[0], 3, -4), j(idealOutline[1], -4, 3), j(idealOutline[2], 5, 4), j(idealOutline[3], -3, -5), j(idealOutline[4], 4, 3), j(idealOutline[0], 6, -1)];
const guidedWindow = [j(idealWindow[0], -3, 4), j(idealWindow[1], 4, -3), j(idealWindow[2], -4, -4), j(idealWindow[3], 3, 5), j(idealWindow[0], 1, 7)];
const guidedDoor = [j(idealDoor[0], 4, 3), j(idealDoor[1], -5, -3), j(idealDoor[2], 3, -4), j(idealDoor[3], -4, 4), j(idealDoor[0], -2, -5)];
const guidedStrokes = [
  { name: 'outline-guided', ideal: idealOutline, raw: guidedOutline },
  { name: 'window-guided', ideal: idealWindow, raw: guidedWindow },
  { name: 'door-guided', ideal: idealDoor, raw: guidedDoor },
  { name: 'crossV-ends', ideal: idealCrossV, raw: [j(idealCrossV[0], 3, -3), j(idealCrossV[1], -4, 3)] },
];

function runSet(strokes, emitFn, label) {
  const rows = strokes.map(s => {
    const rendered = renderStroke(emitFn(s.raw));
    return { name: s.name, ...scoreStroke(rendered, s.ideal) };
  });
  const total = rows.reduce((a, r) => a + r.score, 0);
  console.log(`  ${label}: total=${total.toFixed(1)}` + rows.map(r => ` ${r.name}=${r.score.toFixed(1)}(dev${r.dev.toFixed(1)}/miss${r.miss.toFixed(1)}/gap${r.gap.toFixed(1)})`).join(''));
  return { rows, total };
}

console.log('stroke-compiler loop-test (simulated pen: 16ms coalescing + smoothing)');
const legacyCorners = runSet(cornerStrokes, legacyEmit, 'LEGACY  corners-only points');
const legacyNoisy = runSet(noisyStrokes, legacyEmit, 'LEGACY  noisy LLM points');
const legacyGuided = runSet(guidedStrokes, legacyEmit, 'LEGACY  guided imprecise corners');
const compiledCorners = runSet(cornerStrokes, pts => compiledEmit(pts), 'COMPILED corners-only (defaults)');
const compiledNoisy = runSet(noisyStrokes, pts => compiledEmit(pts), 'COMPILED noisy LLM points (defaults)');
const compiledGuided = runSet(guidedStrokes, pts => compiledEmit(pts), 'COMPILED guided imprecise corners (defaults)');

// Parameter sweep on the guided workflow (what we instruct agents to emit):
// find the cheapest pacing/spacing that keeps error near zero.
console.log('  sweep (guided workflow):');
const sweepRows = [];
for (const eps of [0, 1.5, 2.5, 4]) {
  for (const spacing of [3, 4, 5, 6, 8, 10]) {
    for (const paceMs of [4, 6, 8, 12, 16]) {
      const r = runSetQuiet(guidedStrokes, eps, spacing, paceMs);
      // Estimated wall time to draw the whole guided house at this pacing.
      const dur = guidedStrokes.reduce((a, s) => a + compileStroke(s.raw, { eps, spacing, paceMs }).durationMs, 0);
      sweepRows.push({ eps, spacing, paceMs, total: r.total, dur });
    }
  }
}
function runSetQuiet(strokes, eps, spacing, paceMs) {
  let total = 0;
  for (const s of strokes) total += scoreStroke(renderStroke(compiledEmit(s.raw, { eps, spacing, paceMs })), s.ideal).score;
  return { total };
}
sweepRows.sort((a, b) => a.total - b.total);
for (const r of sweepRows.slice(0, 5)) console.log(`    eps=${r.eps} spacing=${r.spacing} pace=${r.paceMs}ms total=${r.total.toFixed(1)} houseTime=${(r.dur / 1000).toFixed(1)}s`);
const best = sweepRows[0];
const bestFast = sweepRows.find(r => r.dur <= 6000) || best;
console.log(`  best sweep: eps=${best.eps} spacing=${best.spacing} paceMs=${best.paceMs} total=${best.total.toFixed(1)}; best <=6s house: eps=${bestFast.eps} spacing=${bestFast.spacing} pace=${bestFast.paceMs} total=${bestFast.total.toFixed(1)}`);
console.log(`  shipped defaults: eps=${COMPILE_DEFAULTS.eps} paceMs=${COMPILE_DEFAULTS.paceMs} (spacing adaptive 4-7px)`);

// Assertions: shipped compiler + instructed workflow near-perfect; compiler
// never makes even unguided noisy input worse; guided input crushes legacy.
for (const r of compiledCorners.rows) {
  assert(r.score <= 8, `compiled corners ${r.name} score ${r.score.toFixed(1)} > 8 (dev ${r.dev.toFixed(1)}, miss ${r.miss.toFixed(1)}, gap ${r.gap.toFixed(1)})`);
}
assert(compiledCorners.total < legacyCorners.total * 0.3,
  `compiled corners total ${compiledCorners.total.toFixed(1)} not < 30% of legacy ${legacyCorners.total.toFixed(1)}`);
assert(compiledGuided.total < legacyGuided.total * 0.6,
  `compiled guided total ${compiledGuided.total.toFixed(1)} not < 60% of legacy ${legacyGuided.total.toFixed(1)} (closure snap + corner preservation)`);
assert(compiledNoisy.total <= legacyNoisy.total * 1.05,
  `compiled noisy total ${compiledNoisy.total.toFixed(1)} worse than legacy ${legacyNoisy.total.toFixed(1)} (compiler must not invent shape)`);
for (const r of compiledCorners.rows.filter(r => r.name.includes('corners'))) {
  assert(r.gap <= 1, `closed stroke ${r.name} gap ${r.gap.toFixed(2)} > 1px`);
}

// Compiler unit checks.
const closed = compileStroke([P(0, 0), P(50, 3), P(100, 0), P(100, 100), P(0, 100), P(3, 4)]);
assert(Math.hypot(closed.points[0].x - closed.points[closed.points.length - 1].x,
  closed.points[0].y - closed.points[closed.points.length - 1].y) < 1e-9, 'closure snap failed');
assert(closed.simplified <= 6, `closed square should simplify to ~its corners, kept ${closed.simplified} pts`);
const jitterLine = compileStroke([P(0, 0), P(25, 1), P(50, -1), P(75, 1), P(100, 0)]);
assert(jitterLine.simplified === 2, `RDP should collapse sub-eps jitter on a straight line to endpoints, kept ${jitterLine.simplified}`);
const ends = compileStroke(idealOutline);
assert(dist(ends.points[0], idealOutline[0]) < 1e-9 && dist(ends.points[ends.points.length - 1], idealOutline[0]) < 1e-9, 'endpoints must be exact');
assert(ends.points.length > 40 && ends.points.length <= COMPILE_DEFAULTS.maxPoints, `dense resample expected, got ${ends.points.length}`);
// Size-scaled closure snap: tiny OPEN strokes must keep their exact endpoints
// (a flat 12px snap folded 10px bird arcs back to their start).
const tinyArc = compileStroke([P(300, 200), P(303, 196), P(306, 195), P(308, 198)]);
assert(tinyArc.snappedClosed === false, 'tiny open arc must not be closure-snapped');
assert(dist(tinyArc.points[tinyArc.points.length - 1], P(308, 198)) < 1e-9, 'tiny arc endpoint must be preserved verbatim');
const openU = compileStroke([P(300, 200), P(300, 230), P(311, 230), P(311, 200)]);
assert(openU.snappedClosed === false && dist(openU.points[openU.points.length - 1], P(311, 200)) < 1e-9, 'open U must not be closed diagonally');
assert(closed.snappedClosed === true, 'large closed loop should still snap shut');
const longLine = compileStroke([P(0, 0), P(3000, 0)]);
assert(longLine.points.length <= COMPILE_DEFAULTS.maxPoints, 'maxPoints cap violated on long line');
console.log(`  unit: closure snap + RDP + exact endpoints + caps ok (long 3000px line -> ${longLine.points.length} pts, ${longLine.durationMs}ms)`);

// Keep-in-sync: browser-act.js inline twin must compile identically.
const actSrc = fs.readFileSync(path.join(__dirname, '..', 'browser-act.js'), 'utf8');
const startMark = '/* __tvCompileStrokeStart */', endMark = '/* __tvCompileStrokeEnd */';
const si = actSrc.indexOf(startMark), ei = actSrc.indexOf(endMark);
assert(si >= 0 && ei > si, 'browser-act.js compileStroke markers missing');
const twinSrc = actSrc.slice(si + startMark.length, ei);
const twin = new Function(`${twinSrc}\nreturn { compileStrokeTV };`)().compileStrokeTV;
assert.equal(typeof twin, 'function', 'browser-act twin compileStrokeTV not found between markers');
const rand = (n) => Array.from({ length: n }, () => [P(300 + (Math.random() - 0.5) * 400, 300 + (Math.random() - 0.5) * 400)]);
for (const raw of [idealOutline, noisyOutline, noisyWindow, rand(30), rand(3)]) {
  const a = compileStroke(raw).points.map(p => [p.x.toFixed(3), p.y.toFixed(3)].join(','));
  const b = twin(raw).points.map(p => [p.x.toFixed(3), p.y.toFixed(3)].join(','));
  assert.deepEqual(b, a, 'browser-act twin diverges from electron/draw-path compiler');
}
console.log('  sync: browser-act.js inline compiler matches electron/draw-path.js exactly');

console.log(`PASS: draw-path loop-test (legacy noisy total ${legacyNoisy.total.toFixed(1)} -> compiled ${compiledNoisy.total.toFixed(1)}; corners legacy ${legacyCorners.total.toFixed(1)} -> compiled ${compiledCorners.total.toFixed(1)}; guided legacy ${legacyGuided.total.toFixed(1)} -> compiled ${compiledGuided.total.toFixed(1)})`);
