'use strict';
// Geometry checks for Excalidraw drawings. Delivered input says nothing about what was drawn: an agent that
// reused coordinates after a zoom got ok:true for arrows running through labels. delegate-mcp.js refuses bad
// strokes before they are sent (preflight) and reports the real scene after each call (checkScene).
// ponytail: Excalidraw only; another canvas app needs its own SCENE_EXPR returning the same shape.

// Runs in the page. The live scene comes from the React instance: localStorage is debounced and paused while the
// tab is hidden, so it is only the fallback. null = not an Excalidraw page.
const SCENE_EXPR = `(async () => {
  const root = document.querySelector('.excalidraw');
  if (!root) return null;
  await new Promise(r => setTimeout(r, 60));
  let els, st;
  const key = Object.keys(root).find(k => k.startsWith('__reactFiber$'));
  for (let f = key && root[key]; f; f = f.return) {
    const n = f.stateNode;
    if (n && n.scene && typeof n.scene.getNonDeletedElements === 'function' && n.state) { els = n.scene.getNonDeletedElements(); st = n.state; break; }
  }
  if (!els) try { els = JSON.parse(localStorage.getItem('excalidraw')); st = JSON.parse(localStorage.getItem('excalidraw-state')); } catch {}
  if (!Array.isArray(els) || !st) return null;
  const c = (root.querySelector('canvas') || root).getBoundingClientRect();
  return { view: { zoom: (st.zoom && st.zoom.value) || 1, scrollX: st.scrollX || 0, scrollY: st.scrollY || 0, left: c.left, top: c.top, w: innerWidth, h: innerHeight },
    elements: els.filter(e => !e.isDeleted).slice(0, 400).map(e => ({ id: e.id, type: e.type, x: e.x, y: e.y, width: e.width, height: e.height,
      points: e.type === 'arrow' || e.type === 'line' ? e.points : undefined, text: e.text && e.text.slice(0, 80), containerId: e.containerId || undefined,
      from: e.startBinding && e.startBinding.elementId, to: e.endBinding && e.endBinding.elementId })) };
})()`;

const SHAPES = new Set(['rectangle', 'diamond', 'ellipse', 'image']);
const MIN_ARROW = 24;  // shorter reads as a bare arrowhead
const MAX_INSIDE = 10; // how far a connector may reach into a box
const MAX_GAP = 24;    // how far an arrow end may stop from what it points at

const box = e => ({ x1: Math.min(e.x, e.x + e.width), y1: Math.min(e.y, e.y + e.height), x2: Math.max(e.x, e.x + e.width), y2: Math.max(e.y, e.y + e.height) });
const contains = (a, b) => a.x1 <= b.x1 && a.y1 <= b.y1 && a.x2 >= b.x2 && a.y2 >= b.y2;
const overlap = (a, b) => Math.min(Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1), Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
const distance = (p, b) => Math.hypot(Math.max(b.x1 - p.x, 0, p.x - b.x2), Math.max(b.y1 - p.y, 0, p.y - b.y2));
// Length of the segment p→q inside the box (Liang–Barsky).
function lengthInside(p, q, b) {
  const dx = q.x - p.x, dy = q.y - p.y;
  let t0 = 0, t1 = 1;
  for (const [d, n] of [[-dx, p.x - b.x1], [dx, b.x2 - p.x], [-dy, p.y - b.y1], [dy, b.y2 - p.y]]) {
    if (d === 0) { if (n < 0) return 0; } else if (d < 0) t0 = Math.max(t0, n / d); else t1 = Math.min(t1, n / d);
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}
const pathOf = e => (e.points || []).map(p => ({ x: e.x + (Array.isArray(p) ? p[0] : p.x), y: e.y + (Array.isArray(p) ? p[1] : p.y) }));
const pathInside = (path, b) => path.slice(1).reduce((sum, q, i) => sum + lengthInside(path[i], q, b), 0);

function checkScene(elements) {
  const problems = [];
  const texts = elements.filter(e => e.type === 'text');
  const shapes = elements.filter(e => SHAPES.has(e.type));
  const linear = elements.filter(e => e.type === 'arrow' || e.type === 'line');
  const labelOf = new Map(texts.filter(t => t.containerId).map(t => [t.containerId, t]));
  const name = e => { const t = e.type === 'text' ? e.text : labelOf.get(e.id)?.text; return t ? `"${t.split('\n')[0].slice(0, 30)}"` : `${e.type} ${e.id.slice(0, 6)}`; };
  const add = (id, text) => problems.push({ id, text });
  // A box around other boxes is a group: arrows and shapes may live in it.
  const groups = new Set(shapes.filter(a => shapes.some(b => a !== b && contains(box(a), box(b)))).map(a => a.id));

  shapes.forEach((a, i) => {
    for (const b of shapes.slice(i + 1)) {
      // Unlabelled shapes may be parts of a picture, where overlapping is normal.
      if (!labelOf.has(a.id) && !labelOf.has(b.id)) continue;
      if (overlap(box(a), box(b)) > 4 && !contains(box(a), box(b)) && !contains(box(b), box(a))) add(b.id, `boxes ${name(a)} and ${name(b)} overlap`);
    }
    const label = labelOf.get(a.id);
    if (label && (label.width > Math.abs(a.width) + 2 || label.height > Math.abs(a.height) + 2)) add(a.id, `text of ${name(a)} overflows its box`);
  });
  texts.forEach((t, i) => {
    for (const o of texts.slice(i + 1)) if (overlap(box(t), box(o)) > 4) add(o.id, `texts ${name(t)} and ${name(o)} overlap`);
    if (t.containerId) return;
    for (const s of shapes) if (overlap(box(t), box(s)) > 4 && !contains(box(s), box(t)) && !contains(box(t), box(s))) add(t.id, `text ${name(t)} sticks out of ${name(s)}`);
  });

  const pairs = new Set();
  for (const a of linear) {
    const path = pathOf(a);
    if (path.length < 2) continue;
    const start = path[0], end = path[path.length - 1];
    const struck = texts.filter(t => t.containerId !== a.id && pathInside(path, box(t)) > 4);
    for (const t of struck) add(a.id, `${a.type} ${a.id.slice(0, 6)} runs through the text ${name(t)}`);
    if (a.type === 'line') continue;
    // A joint between connector pieces counts as attached.
    const joins = p => linear.some(o => o !== a && pathOf(o).some(q => Math.hypot(p.x - q.x, p.y - q.y) < MAX_GAP / 2));
    const ends = [[start, a.from], [end, a.to]].map(([p, id]) => shapes.find(s => s.id === id)
      || [...shapes.filter(s => !groups.has(s.id)), ...texts.filter(t => !t.containerId)].map(e => [distance(p, box(e)), e]).filter(([d]) => d <= MAX_GAP).sort((x, y) => x[0] - y[0])[0]?.[1]);
    const label = `arrow ${a.id.slice(0, 6)} (${ends[0] ? name(ends[0]) : 'nothing'} → ${ends[1] ? name(ends[1]) : 'nothing'})`;
    const length = path.slice(1).reduce((n, q, i) => n + Math.hypot(q.x - path[i].x, q.y - path[i].y), 0);
    if (length < MIN_ARROW) add(a.id, `${label} is only ${Math.round(length)} units long, a bare arrowhead: widen the gap between the boxes`);
    for (const s of shapes) {
      if (groups.has(s.id)) continue;
      if (!struck.includes(labelOf.get(s.id)) && pathInside(path, box(s)) > MAX_INSIDE) add(a.id, `${label} runs inside ${name(s)}: end it on the border`);
    }
    if (!ends[0] && !joins(start)) add(a.id, `${label} starts at nothing`);
    if (!ends[1] && !joins(end)) add(a.id, `${label} points at nothing`);
    if (ends[0] && ends[0] === ends[1]) add(a.id, `${label} starts and ends at the same box`);
    else if (ends[0] && ends[1]) {
      const pair = ends[0].id + '>' + ends[1].id;
      if (pairs.has(pair)) add(a.id, `${label} is a duplicate: delete one`);
      pairs.add(pair);
    }
  }
  return problems;
}

const toScene = (p, v) => ({ x: (p.x - v.left) / v.zoom - v.scrollX, y: (p.y - v.top) / v.zoom - v.scrollY });
// What the agent reads after a call: where everything is NOW in act coordinates, and what is wrong.
function describeScene({ view: v, elements }) {
  const rect = e => { const b = box(e); return [(b.x1 + v.scrollX) * v.zoom + v.left, (b.y1 + v.scrollY) * v.zoom + v.top, (b.x2 - b.x1) * v.zoom, (b.y2 - b.y1) * v.zoom].map(Math.round); };
  const labels = new Map(elements.filter(e => e.containerId).map(e => [e.containerId, e.text]));
  const listed = elements.filter(e => !e.containerId);
  const problems = checkScene(elements).map(p => p.text);
  const off = listed.filter(e => { const [x, y, w, h] = rect(e); return x < 0 || y < 0 || x + w > v.w || y + h > v.h; }).length;
  return {
    problems: problems.slice(0, 20), ...(problems.length > 20 ? { moreProblems: problems.length - 20 } : {}),
    zoom: Math.round(v.zoom * 100) / 100, ...(off ? { partlyOffScreen: off } : {}),
    elements: listed.slice(0, 60).map(e => `${e.id.slice(0, 6)} ${e.type} [${rect(e).join(',')}]${labels.get(e.id) || e.text ? ' ' + JSON.stringify((labels.get(e.id) || e.text).split('\n')[0].slice(0, 40)) : ''}`),
    ...(listed.length > 60 ? { moreElements: listed.length - 60 } : {}),
  };
}

const TOOLS = { r: 'rectangle', 2: 'rectangle', d: 'diamond', 3: 'diamond', o: 'ellipse', 4: 'ellipse', a: 'arrow', 5: 'arrow', l: 'line', 6: 'line', p: 'freedraw', 7: 'freedraw', x: 'freedraw' };
const isPoint = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const strokeOf = s => Array.isArray(s.points) && s.points.length > 1 ? s.points : s.target && s.to ? [s.target, s.to] : null;
// Walks a batch before it is sent. Returns the reason to refuse it, or null.
function preflight(steps, scene) {
  let tool = null, moved = null, known = true;
  const drawn = [...scene.elements];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] || {}, at = `step ${i}`;
    const keys = String(s.key ?? (Array.isArray(s.keys) ? s.keys.join('+') : '')).toLowerCase();
    if (moved && (isPoint(s.target) || strokeOf(s)?.some(isPoint))) {
      return `${at} uses x/y coordinates after ${moved} moved the view in the same batch, so they point at the wrong place. Send the view change alone, then take new coordinates from the drawing.elements it returns.`;
    }
    if (s.action === 'wheel' || s.action === 'scroll' || s.action === 'zoom' || /^shift\+[123!@#]$|^(mod|ctrl|control|meta|cmd)\+(shift\+)?(\+|-|=|0|plus|minus)$/.test(keys)) { moved = keys || s.action; continue; }
    if (['press', 'key', 'hotkey'].includes(s.action)) {
      if (TOOLS[keys]) tool = TOOLS[keys];
      else if (['escape', 'v', '1', 'h', 't', '8'].includes(keys)) tool = null;
      else if (/^(delete|backspace)$|\+/.test(keys)) known = false; // the scene changes in a way not modelled here
      continue;
    }
    if (s.action === 'click' && (s.target?.text || s.target?.ref)) { known = false; continue; }
    if (s.action !== 'drag') continue;
    const pts = strokeOf(s);
    if (!tool || !pts?.every(isPoint)) { known = false; continue; }
    const path = pts.map(p => toScene(p, scene.view)), first = path[0], last = path[path.length - 1];
    const el = { id: `step${i}`, type: tool, x: first.x, y: first.y, width: last.x - first.x, height: last.y - first.y };
    if (tool === 'arrow' || tool === 'line') {
      // A drag makes a two-point connector: the waypoints of points[] are lost and it cuts straight across.
      if (tool === 'arrow' && path.length > 2) return `${at}: dragging an arrow through waypoints draws one straight arrow from the first to the last point. Use a straight arrow in a clear gap, or click each corner with the arrow tool and press Enter.`;
      el.points = [{ x: 0, y: 0 }, { x: el.width, y: el.height }];
      const bad = known && checkScene([...drawn, el]).filter(p => p.id === el.id);
      if (bad?.length) return `${at}: ${bad.map(p => p.text).join('; ')}. Start and end on facing borders, through empty space only.`;
    }
    drawn.push(el);
    tool = null; // back to the selection tool after one shape
  }
  return null;
}

module.exports = { SCENE_EXPR, checkScene, describeScene, preflight };
