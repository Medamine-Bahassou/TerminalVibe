'use strict';
// Stroke compiler for agent drag-drawing (points[] freehand/polyline).
//
// Raw points come from an LLM estimating canvas coordinates: jitter on
// straight legs, corners missed by a few px, closed shapes that don't quite
// close. Emitting those points 1-per-leg (the old default) lets the target
// app's own pen smoothing bulge, cut corners and overshoot.
//
// compileStroke() turns raw points into a dense, evenly-spaced stroke:
//   1. Ramer-Douglas-Peucker simplification (removes jitter, keeps corners
//      and real curves; closed loops simplify per-chain so closure survives)
//   2. closure snap (near-closed paths close exactly)
//   3. arc-length resampling, dense at vertices and wider along straight legs,
//      vertices kept exact
//   4. a pacing budget so the receiving app actually gets the moves
//      (fast bursts get coalesced away by the renderer)
//
// Defaults were tuned by scripts/test-draw-path.js (simulated pen:
// 16ms-frame coalescing + smoothing). An identical copy of the compiler
// lives inside browser-act.js (the guest-serialized DOM fallback);
// test-draw-path.js asserts both copies produce identical output, so
// keep them in sync.

function distPt(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function rdpChain(points, eps) {
  const n = points.length;
  if (n <= 2 || !(eps > 0)) return points.slice();
  const keep = new Array(n).fill(false);
  keep[0] = keep[n - 1] = true;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    if (e <= s + 1) continue;
    const a = points[s], b = points[e];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1e-9;
    let maxD = -1, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const p = points[i];
      const d = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps) {
      keep[idx] = true;
      stack.push([s, idx], [idx, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyStroke(points, eps) {
  const n = points.length;
  if (n <= 2 || !(eps > 0)) return points.slice();
  if (distPt(points[0], points[n - 1]) > 0.75) return rdpChain(points, eps);
  // Closed loop: split at the point farthest from the start and simplify
  // each chain (RDP on the whole loop degenerates: start == end).
  let far = 0, farD = -1;
  for (let i = 1; i < n; i++) {
    const d = distPt(points[0], points[i]);
    if (d > farD) { farD = d; far = i; }
  }
  if (far === 0) return points.slice();
  const a = rdpChain(points.slice(0, far + 1), eps);
  const b = rdpChain(points.slice(far), eps);
  return a.concat(b.slice(1));
}

function pathLengthOf(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distPt(points[i - 1], points[i]);
  return total;
}

function resampleStroke(points, spacing, even = false) {
  if (points.length < 2) return points.slice();
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const len = distPt(a, b);
    if (len < 1e-9) continue;
    // Each move costs a frame, and pens only need density at the corners: steps
    // widen to 4x spacing in the middle of a long straight leg, like a hand does.
    const ramp = [];
    let mid = len;
    for (let s = spacing; !even && s < spacing * 4 && mid > s * 4; s *= 2) { ramp.push(s); mid -= s * 2; }
    const steps = Math.max(1, Math.round(mid / (spacing * 2 ** ramp.length)));
    const gaps = [...ramp, ...new Array(steps).fill(mid / steps), ...ramp.slice().reverse()];
    let at = 0;
    for (let k = 0; k < gaps.length; k++) {
      at += gaps[k];
      const t = at / len;
      out.push(k === gaps.length - 1 ? { x: b.x, y: b.y } : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

const COMPILE_DEFAULTS = {
  eps: 1.5,        // RDP tolerance px: below this a deviation is jitter, not shape
  paceMs: 8,       // ms budgeted per emitted move (renderer coalesces faster bursts)
  maxPoints: 420,  // hard cap on emitted moves per stroke
  minDurationMs: 90,
  maxDurationMs: 4500,
  closeSnapPx: 12, // endpoints this close are treated as an intended closure
};

function compileStroke(rawPoints, opts = {}) {
  const eps = opts.eps !== undefined ? opts.eps : COMPILE_DEFAULTS.eps;
  const paceMs = opts.paceMs !== undefined ? opts.paceMs : COMPILE_DEFAULTS.paceMs;
  const maxPoints = opts.maxPoints !== undefined ? opts.maxPoints : COMPILE_DEFAULTS.maxPoints;
  const closeSnapPx = opts.closeSnapPx !== undefined ? opts.closeSnapPx : COMPILE_DEFAULTS.closeSnapPx;

  const clean = [];
  for (const p of Array.isArray(rawPoints) ? rawPoints : []) {
    const x = Number(p?.x), y = Number(p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const pt = { x, y };
    if (!clean.length || distPt(clean[clean.length - 1], pt) >= 0.75) clean.push(pt);
  }
  if (clean.length < 2) return { points: clean, durationMs: 0, spacing: 0, simplified: clean.length, snappedClosed: false };

  // Closure snap before simplification so closed loops keep exact closure.
  // Radius scales with path size: a flat 12px snap folded tiny OPEN strokes
  // (bird arcs, small U shapes) whose endpoints legitimately sit ~10px apart.
  // Large loops still snap at up to closeSnapPx; exact returns (dist 0) always snap.
  let snappedClosed = false;
  if (clean.length >= 4) {
    let rawLen = 0;
    for (let i = 1; i < clean.length; i++) rawLen += distPt(clean[i - 1], clean[i]);
    const snapPx = Math.min(closeSnapPx, Math.max(2, rawLen * 0.03));
    if (distPt(clean[0], clean[clean.length - 1]) <= snapPx) {
      clean[clean.length - 1] = { x: clean[0].x, y: clean[0].y };
      snappedClosed = true;
    }
  }
  const simplified = simplifyStroke(clean, eps);
  const totalLen = pathLengthOf(simplified);
  let spacing = opts.spacing !== undefined
    ? Math.max(1, Number(opts.spacing) || COMPILE_DEFAULTS.eps)
    : Math.min(6.5, Math.max(4, totalLen / 300));
  if (!(spacing > 0)) spacing = 4;
  let points = resampleStroke(simplified, spacing, opts.even === true);
  while (points.length > maxPoints) {
    spacing *= 1.25;
    points = resampleStroke(simplified, spacing, opts.even === true);
  }
  const durationMs = opts.durationMs !== undefined
    ? Math.max(0, Math.min(COMPILE_DEFAULTS.maxDurationMs, Number(opts.durationMs) || 0))
    : Math.max(COMPILE_DEFAULTS.minDurationMs, Math.min(COMPILE_DEFAULTS.maxDurationMs, points.length * paceMs));
  return { points, durationMs, spacing, simplified: simplified.length, snappedClosed };
}

module.exports = { compileStroke, simplifyStroke, resampleStroke, pathLengthOf, COMPILE_DEFAULTS };
