'use strict';
// browser_run: a script the agent writes, running inside the page with a `tv` object that sees painted frames and
// sends trusted input. One tool call per move is far too slow for anything that moves by itself (games, canvas apps,
// simulations), and page JS alone can neither read a WebGL canvas (its buffer is cleared once painted) nor send
// input the page trusts. Here the loop "look, decide, act" closes in milliseconds instead of in model turns.
//
// The script talks to this process without any bridge exposed to the page: each tv.* call is queued in the page, and
// the loop below collects the queue through executeJavaScript and answers with the next one.

const { runBrowserInput, releaseAll, abortInput, holdPageFocus, holdFrames, abortedSince, parseKeySpec, unfreeze } = require('./browser-input');

const MAX_CODE = 100000, MAX_LOGS = 300, MAX_CELLS = 16384, MAX_FRAME_CELLS = 2000000;
const FROZEN_AFTER = 10000; // ms without any sign of life from the page
const clamp = (v, lo, hi, dflt) => Number.isFinite(Number(v)) && v !== null && v !== '' && v !== undefined ? Math.max(lo, Math.min(hi, Number(v))) : dflt;

// ── Reading pixels ──
// Average colour of the middle of every cell of a cols×rows grid laid over a BGRA bitmap. Only the middle counts
// (sample = the share of the cell's width and height), so grid lines and bevels don't tint it.
function sampleGrid(bitmap, width, height, cols, rows, sample = 0.5) {
  const out = Buffer.alloc(cols * rows * 3);
  const cw = width / cols, ch = height / rows, inset = (1 - sample) / 2;
  for (let r = 0, o = 0; r < rows; r++) {
    const y0 = Math.min(height - 1, Math.floor((r + inset) * ch)), y1 = Math.max(y0 + 1, Math.min(height, Math.ceil((r + 1 - inset) * ch)));
    for (let c = 0; c < cols; c++, o += 3) {
      const x0 = Math.min(width - 1, Math.floor((c + inset) * cw)), x1 = Math.max(x0 + 1, Math.min(width, Math.ceil((c + 1 - inset) * cw)));
      let R = 0, G = 0, B = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0, i = (y * width + x0) * 4; x < x1; x++, i += 4) { B += bitmap[i]; G += bitmap[i + 1]; R += bitmap[i + 2]; n++; }
      out[o] = Math.round(R / n); out[o + 1] = Math.round(G / n); out[o + 2] = Math.round(B / n);
    }
  }
  return out;
}

// The same grid as text a model can read: one character per cell, '.' for the most common colour, then A, B, C…
// Colours closer than `tolerance` on every channel share a character.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function gridText(rgb, cols, rows, tolerance = 28) {
  const groups = [], cell = new Array(cols * rows);
  for (let i = 0; i < cell.length; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    let best = null, bestD = Infinity;
    for (const k of groups) {
      const d = Math.max(Math.abs(k.r - r), Math.abs(k.g - g), Math.abs(k.b - b));
      if (d < bestD) { best = k; bestD = d; }
    }
    if (!best || (bestD > tolerance && groups.length <= LETTERS.length)) groups.push(best = { r, g, b, n: 0 });
    best.n++; cell[i] = best;
  }
  const hex = k => '#' + [k.r, k.g, k.b].map(v => v.toString(16).padStart(2, '0')).join('');
  groups.sort((a, b) => b.n - a.n).forEach((k, i) => { k.ch = i ? LETTERS[i - 1] : '.'; });
  return {
    palette: Object.fromEntries(groups.map(k => [k.ch, hex(k)])),
    rows: Array.from({ length: rows }, (_, r) => cell.slice(r * cols, (r + 1) * cols).map(k => k.ch).join('')),
  };
}

function gridSpec(raw, where, max = MAX_CELLS) {
  const cols = Number(raw?.cols), rows = Number(raw?.rows);
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols * rows > max) {
    throw new Error(`${where} needs whole numbers cols and rows (at most ${max} cells in all)`);
  }
  return { cols, rows, sample: clamp(raw.sample, 0.05, 1, 0.5) };
}

// The painted page (or a CSS-pixel rect of it) as raw pixels: every canvas, video and cross-origin frame included.
async function captureRect(wc, rect) {
  const zoom = wc.getZoomFactor?.() || 1;
  let clip;
  if (rect) {
    const n = ['x', 'y', 'width', 'height'].map(k => Number(rect[k]));
    if (n.some(v => !Number.isFinite(v)) || n[2] < 1 || n[3] < 1) throw new Error('rect must be {x, y, width, height} in CSS pixels');
    const x = Math.max(0, Math.round(n[0] * zoom)), y = Math.max(0, Math.round(n[1] * zoom));
    clip = { x, y, width: Math.max(1, Math.round((n[0] + n[2]) * zoom) - x), height: Math.max(1, Math.round((n[1] + n[3]) * zoom) - y) };
  }
  let timer;
  for (let attempt = 0; ; attempt++) {
    let img = null, error = null;
    try {
      img = await Promise.race([clip ? wc.capturePage(clip) : wc.capturePage(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('No frame within 3s')), 3000); })]);
    } catch (err) { error = err; } finally { clearTimeout(timer); }
    if (img && !img.isEmpty()) return img;
    if (attempt >= 3) throw error || new Error('The page has no painted frame there (is the rect inside the viewport?)');
    await new Promise(r => setTimeout(r, 30 * (attempt + 1)));
  }
}
async function readGrid(wc, raw, where = 'grid', max) {
  const px = raw.cols === undefined && raw.rows === undefined && max; // no grid asked for: one cell per CSS pixel
  if (!px) gridSpec(raw, where, max);
  const img = await captureRect(wc, raw.rect);
  const { width, height } = img.getSize(), zoom = wc.getZoomFactor?.() || 1;
  const spec = gridSpec(px ? { cols: Math.round(raw.rect?.width ?? width / zoom), rows: Math.round(raw.rect?.height ?? height / zoom), sample: 1 } : raw, where, max);
  return { ...spec, rgb: sampleGrid(img.toBitmap(), width, height, spec.cols, spec.rows, spec.sample) };
}

// Where a board of cols×rows square cells is in an RGB picture: the rectangle whose four sides are edges along most of
// their length, the more of its inner lines too the better. Null when nothing looks like one. Runs in the page (stringified).
function findBoard(px, w, h, cols, rows, minCell = 6) {
  const edge = (i, j) => Math.max(Math.abs(px[i] - px[j]), Math.abs(px[i + 1] - px[j + 1]), Math.abs(px[i + 2] - px[j + 2])) > 24;
  // Running counts of edge pixels down every column border and along every row border: any side is one subtraction.
  const V = new Uint16Array(w * (h + 1)), H = new Uint16Array(h * (w + 1));
  for (let x = 1; x < w; x++) for (let y = 0, o = x * (h + 1); y < h; y++) V[o + y + 1] = V[o + y] + edge((y * w + x) * 3, (y * w + x - 1) * 3);
  for (let y = 1; y < h; y++) for (let x = 0, o = y * (w + 1); x < w; x++) H[o + x + 1] = H[o + x] + edge((y * w + x) * 3, ((y - 1) * w + x) * 3);
  const v = (x, y, n) => (V[x * (h + 1) + y + n] - V[x * (h + 1) + y]) / n, hz = (y, x, n) => (H[y * (w + 1) + x + n] - H[y * (w + 1) + x]) / n;
  const min = 0.55;
  let best = null;
  for (let W = Math.ceil(cols * minCell); W < w - 1; W++) {
    const T = Math.round(W * rows / cols);
    if (T > h - 2) break;
    const ok = x => V[x * (h + 1) + h] >= T * min;
    for (let x = 1; x + W < w; x++) {
      if (!ok(x) || !ok(x + W)) continue;
      for (let y = 1; y + T < h; y++) {
        const l = v(x, y, T); if (l < min) continue;
        const r = v(x + W, y, T); if (r < min) continue;
        const t = hz(y, x, W); if (t < min) continue;
        const b = hz(y + T, x, W); if (b < min) continue;
        let inner = 0;
        for (let c = 1; c < cols; c++) inner += v(Math.round(x + c * W / cols), y, T);
        for (let c = 1; c < rows; c++) inner += hz(Math.round(y + c * T / rows), x, W);
        const sides = l * r * t * b, score = sides + inner / Math.max(1, cols + rows - 2);
        if (!best || score > best.score) best = { x, y, width: W, height: T, cell: W / cols, sides, score };
      }
    }
  }
  return best && (best.sides > 0.5 || best.score > 0.8) ? best : null;
}

// ── The page side ──
// Runs in the page (stringified). `tv` is handed to the script and never put on window.
function pageRuntime(key, main, findBoard) {
  const queue = [], pending = new Map();
  let seq = 0, wake = null, stopped = null, inputSent = false, ups = 0, upsWanted = 0, upWake = null;
  const push = m => { queue.push(m); if (wake) { const w = wake; wake = null; w(queue.splice(0)); } };
  const sleepRaw = ms => new Promise(r => setTimeout(r, ms));
  const onUp = e => { if (e.isTrusted) { ups++; upWake?.(); } };
  for (const t of ['keyup', 'pointerup']) addEventListener(t, onUp, { capture: true, passive: true });
  const call = (op, args) => {
    if (stopped) return Promise.reject(new Error(stopped));
    return new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); push({ id, op, args }); });
  };
  // Input resolves once the page's own handlers have run (or after a short cap when the page hides the events).
  const input = async (op, args) => {
    const res = await call(op, args);
    inputSent = true;
    upsWanted += res?.ups || 0;
    if (ups < upsWanted) await Promise.race([new Promise(r => { upWake = () => { if (ups >= upsWanted) r(); }; }), sleepRaw(40)]);
    upWake = null; upsWanted = ups;
    await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
    return res?.value;
  };
  const point = (x, y) => {
    if (x && typeof x === 'object') {
      if (x.nodeType === 1) { const r = x.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
      return { x: x.x, y: x.y };
    }
    return { x, y };
  };
  const tv = {
    async frame(opts = {}) {
      // A frame taken right after input must already show it.
      if (inputSent) { inputSent = false; await Promise.race([new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))), sleepRaw(500)]); } // the cap is for a page that doesn't paint; a slow one needs the time
      const rect = opts.rect && opts.rect.nodeType === 1 ? (r => ({ x: r.x, y: r.y, width: r.width, height: r.height }))(opts.rect.getBoundingClientRect()) : opts.rect;
      const f = await call('frame', { ...opts, rect: rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
      const bin = atob(f.rgb), px = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) px[i] = bin.charCodeAt(i);
      const at = (c, r) => { const i = (r * f.cols + c) * 3; return [px[i], px[i + 1], px[i + 2]]; };
      return {
        cols: f.cols, rows: f.rows, rgb: px, at,
        hex: (c, r) => '#' + at(c, r).map(v => v.toString(16).padStart(2, '0')).join(''),
        // Brightest channel (0–255) and colourfulness (0–255): enough to tell a piece from a dark or grey background.
        max: (c, r) => Math.max(...at(c, r)),
        sat: (c, r) => { const p = at(c, r); return Math.max(...p) - Math.min(...p); },
        map: fn => Array.from({ length: f.rows }, (_, r) => Array.from({ length: f.cols }, (_, c) => fn(at(c, r), c, r))),
        get text() { if (!f.text) throw new Error('f.text is only there up to 16384 cells; use f.at for a picture this big'); return f.text.rows; },
        palette: f.text?.palette,
      };
    },
    // The rect of a board of cols×rows square cells, in CSS pixels, ready for tv.frame({rect, cols, rows}); null if none is seen.
    async findGrid({ cols, rows, rect, minCell } = {}) {
      if (!(cols > 0 && rows > 0)) throw new Error('tv.findGrid needs cols and rows');
      const f = await tv.frame({ rect }), b = findBoard(f.rgb, f.cols, f.rows, cols, rows, minCell);
      const o = rect?.nodeType === 1 ? rect.getBoundingClientRect() : rect;
      return b && { x: b.x + Math.max(0, o?.x || 0), y: b.y + Math.max(0, o?.y || 0), width: b.width, height: b.height, cell: b.cell, score: Math.round(b.score * 100) / 100 };
    },
    press: (key, opts) => input('press', { ...opts, keys: Array.isArray(key) ? key : [key] }),
    down: key => input('down', { key }),
    up: key => input('up', { key }),
    type: text => input('type', { text: String(text) }),
    click: (x, y, opts) => input('click', { ...(x && typeof x === 'object' ? y : opts), ...point(x, y) }),
    move: (x, y) => input('move', point(x, y)),
    mouseDown: (x, y, opts) => input('mouseDown', { ...(x && typeof x === 'object' ? y : opts), ...point(x, y) }),
    mouseUp: (x, y, opts) => input('mouseUp', { ...(x && typeof x === 'object' ? y : opts), ...point(x, y) }),
    drag: (points, opts) => input('drag', { ...opts, points: Array.from(points || [], p => point(p)) }),
    wheel: (x, y, dx, dy) => input('wheel', { x, y, dx, dy }),
    sleep: async ms => { await sleepRaw(Math.max(0, ms || 0)); if (stopped) throw new Error(stopped); },
    async until(fn, opts = {}) {
      const end = performance.now() + (opts.timeoutMs ?? 5000);
      for (;;) {
        const v = await fn();
        if (v) return v;
        if (performance.now() >= end) return null;
        await tv.sleep(opts.everyMs ?? 16);
      }
    },
    log: (...a) => { push({ op: 'log', text: a.map(v => { if (typeof v === 'string') return v; try { return JSON.stringify(v); } catch { return String(v); } }).join(' ').slice(0, 1000) }); },
    get stopped() { return !!stopped; },
  };
  const settle = m => { for (const t of ['keyup', 'pointerup']) removeEventListener(t, onUp, { capture: true }); push(m); };
  const result = v => { if (v === undefined) return null; try { const s = JSON.stringify(v); return s === undefined ? String(v) : s.length > 50000 ? s.slice(0, 50000) + '…[truncated]' : JSON.parse(s); } catch { return String(v); } };
  Object.defineProperty(window, key, { configurable: true, enumerable: false, value: (replies, stop) => {
    if (stop && !stopped) { stopped = stop; for (const p of pending.values()) p.reject(new Error(stop)); pending.clear(); }
    for (const m of replies || []) { const p = pending.get(m.id); if (!p) continue; pending.delete(m.id); if (m.error) p.reject(new Error(m.error)); else p.resolve(m.value); }
    return queue.length ? queue.splice(0) : new Promise(r => { wake = r; });
  } });
  Promise.resolve().then(() => main(tv)).then(v => settle({ op: 'done', value: result(v) }), e => settle({ op: 'fail', error: String((e && e.stack) || e).slice(0, 2000) }));
}

function checkCode(code) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('code must be JavaScript: the body of an async function that gets `tv`');
  if (code.length > MAX_CODE) throw new Error(`code is too long (max ${MAX_CODE} characters)`);
  // Compiled here only for its error message; it runs in the page.
  try { new (require('vm').Script)(`(async(tv)=>{\n${code}\n})`, { filename: 'script.js', lineOffset: -1 }); }
  catch (err) { throw new Error(`The script does not parse: ${String(err.stack).split('\n').slice(0, 3).join(' ').trim()} ${err.message}`); }
  return code;
}

// ── The loop ──
const num = (v, name) => { if (!Number.isFinite(v)) throw new Error(`${name} must be a number`); return v; };
const at = a => ({ x: num(a.x, 'x'), y: num(a.y, 'y') });
const mouse = a => ({ ...at(a), ...(a.button !== undefined ? { button: a.button } : {}), ...(Array.isArray(a.modifiers) ? { modifiers: a.modifiers } : {}) });
// A tv.* input call as input-layer operations. Whitelisted field by field: the arguments come from the page.
const INPUT = {
  press: a => {
    if (!Array.isArray(a.keys) || !a.keys.length || a.keys.length > 200) throw new Error('press takes a key or a list of 1–200 keys');
    const gap = clamp(a.gapMs, 0, 1000, 0), holdMs = clamp(a.holdMs, 0, 5000, 0), repeat = clamp(a.repeat, 1, 50, 1);
    const ops = [];
    a.keys.forEach((k, i) => {
      const key = String(k); parseKeySpec(key); // an unknown key fails before anything is sent
      if (gap && i) ops.push({ op: 'sleep', ms: gap });
      ops.push({ op: 'press', key, holdMs, repeat, silentCursor: true });
    });
    return ops;
  },
  down: a => [{ op: 'keyDown', key: String(a.key), silentCursor: true }],
  up: a => [{ op: 'keyUp', key: String(a.key), silentCursor: true }],
  type: a => [{ op: 'type', text: String(a.text).slice(0, 10000) }],
  click: a => [{ op: 'click', ...mouse(a), clickCount: clamp(a.count, 1, 3, 1), holdMs: clamp(a.holdMs, 0, 5000, 0) }],
  move: a => [{ op: 'move', ...at(a) }],
  mouseDown: a => [{ op: 'mouseDown', ...mouse(a), fast: true }],
  mouseUp: a => [{ op: 'mouseUp', ...mouse(a) }],
  wheel: a => [{ op: 'wheel', ...at(a), dx: num(a.dx ?? 0, 'dx'), dy: num(a.dy ?? 0, 'dy') }],
  drag: a => {
    if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > 200) throw new Error('drag takes 2–200 points');
    return [{ op: 'drag', points: a.points.map(at), ...(a.button !== undefined ? { button: a.button } : {}), ...(a.durationMs !== undefined ? { durationMs: clamp(a.durationMs, 0, 5000, 0), segments: a.points.length - 1 } : {}), ...(a.fast === true ? { fast: true } : {}) }];
  },
};

const runs = new Map(); // id -> run
const running = wc => [...runs.values()].find(r => r.wc === wc && r.status === 'running');

async function drive(run, emit) {
  const { wc, key } = run, deadline = run.startedAt + run.maxMs;
  const step = (replies, stop) => wc.executeJavaScript(`window[${JSON.stringify(key)}](${JSON.stringify(replies)},${JSON.stringify(stop || null)})`);
  const why = () => run.stopReason || (wc.isDestroyed() ? 'The page was closed' : Date.now() >= deadline ? `Reached maxMs (${run.maxMs})` : abortedSince(wc, run.startedAt) ? 'Stopped by the user or the agent' : null);
  let gone, onNav, onDead, stopAt = 0, heard = Date.now(), checking = false, last = 'none';
  const late = setTimeout(() => abortInput(wc), run.maxMs); // cuts short a long list of held keys too
  const lost = new Promise(resolve => { gone = resolve; onNav = () => gone('The page navigated away'); onDead = () => gone('The page was closed'); });
  wc.on('did-navigate', onNav); wc.on('destroyed', onDead); wc.on('render-process-gone', onDead);
  const finish = (status, extra) => Object.assign(run, { status, elapsedMs: Date.now() - run.startedAt }, extra);
  try {
    // The debugger must be in place before the script runs: a page already frozen can't be attached to, nor unfrozen.
    let wait;
    await Promise.race([wc.debugger.sendCommand('Runtime.evaluate', { expression: '0' }).catch(() => {}), lost, new Promise(r => { wait = setTimeout(r, 2000); })]).finally(() => clearTimeout(wait));
    wc.executeJavaScript(`(${pageRuntime.toString()})(${JSON.stringify(key)},async(tv)=>{\n${run.code}\n},${findBoard.toString()});0`, true).catch(err => gone(`The script could not start: ${err.message}`));
    let replies = [], reason = null, next = null;
    for (;;) {
      const stop = why();
      if (stop && !reason) { reason = stop; stopAt = Date.now(); next = null; }
      // Once told to stop, the script gets a moment to end (its tv calls throw); a script that never awaits can't be.
      if (reason && Date.now() - stopAt > 1000) return finish('stopped', { reason, ...(await unfreeze(wc) ? { frozen: 'The script was stuck in a loop that never awaits; it was killed and the page works again.' } : {}) });
      // Quiet for long: waiting for something, or stuck in a loop that never awaits? Only a frozen page doesn't answer.
      if (!reason && !checking && Date.now() - heard > 2000) {
        checking = true;
        const since = heard;
        unfreeze(wc, FROZEN_AFTER - 2000).then(killed => {
          checking = false; heard = Date.now();
          if (killed) run.frozen = `The script froze the page for ${Math.round((Date.now() - since) / 1000)}s without an await, so it was killed (the page works again). It got stuck after ${last}: look for a loop whose end condition is never met (a search that runs past the edge of the board, for example).`;
        });
      }
      if (run.frozen) return finish('failed', { error: run.frozen });
      next ??= step(replies, reason);
      replies = [];
      let timer;
      const got = await Promise.race([next.then(msgs => ({ msgs })), lost.then(g => ({ gone: g })), new Promise(r => { timer = setTimeout(r, 50, null); })]).finally(() => clearTimeout(timer));
      if (!got) continue; // nothing new yet: look at the stop conditions again
      if (got.gone) return finish('stopped', { reason: got.gone });
      next = null; heard = Date.now();
      for (const m of got.msgs || []) {
        if (m.op !== 'log') last = `tv.${m.op} call #${m.id}`;
        if (m.op === 'log') { run.logs.push(m.text); if (run.logs.length > MAX_LOGS) { run.logs.shift(); run.logsDropped++; } continue; }
        if (m.op === 'done') return finish(reason ? 'stopped' : 'done', { value: m.value, ...(reason ? { reason } : {}) });
        if (m.op === 'fail') return finish(reason ? 'stopped' : 'failed', reason ? { reason } : { error: m.error });
        try {
          const over = reason || why();
          if (over) throw new Error(over);
          if (m.op === 'frame') {
            const g = await readGrid(wc, m.args || {}, 'tv.frame', MAX_FRAME_CELLS);
            run.frames++;
            replies.push({ id: m.id, value: { cols: g.cols, rows: g.rows, rgb: g.rgb.toString('base64'), text: g.cols * g.rows <= MAX_CELLS ? gridText(g.rgb, g.cols, g.rows, clamp(m.args?.tolerance, 0, 255, 28)) : null } });
          } else if (Object.hasOwn(INPUT, m.op)) {
            const ops = INPUT[m.op](m.args || {});
            let ups = 0;
            for (let i = 0; i < ops.length; i += 250) ups += (await runBrowserInput(wc, { op: 'batch', ops: ops.slice(i, i + 250) }, emit)).ups || 0;
            run.inputs += ops.length;
            replies.push({ id: m.id, value: { ups } });
          } else throw new Error(`Unknown tv call: ${m.op}`);
        } catch (err) { replies.push({ id: m.id, error: err.message }); }
      }
    }
  } catch (err) {
    return finish('failed', { error: err.message });
  } finally {
    clearTimeout(late);
    run.code = null;
    wc.off?.('did-navigate', onNav); wc.off?.('destroyed', onDead); wc.off?.('render-process-gone', onDead);
    if (!wc.isDestroyed()) {
      wc.executeJavaScript(`delete window[${JSON.stringify(key)}];0`).catch(() => {});
      await releaseAll(wc).catch(() => {});
      if (!running(wc)) holdPageFocus(wc, false); // unless the next run has begun meanwhile
      holdFrames(wc, false);
    }
  }
}

function start(wc, { code, maxMs }, emit) {
  const other = running(wc);
  if (other) throw new Error(`Run ${other.id} is still going on this page. Wait for it with {runId:"${other.id}"}, or end it with {runId:"${other.id}", stop:true}.`);
  const id = 'run' + require('crypto').randomBytes(3).toString('hex');
  const run = { id, wc, key: '__tvRun_' + require('crypto').randomBytes(8).toString('hex'), code: checkCode(code), maxMs: clamp(maxMs, 100, 600000, 60000),
    startedAt: Date.now(), status: 'running', logs: [], logsDropped: 0, frames: 0, inputs: 0 };
  for (const [k, r] of runs) if (runs.size >= 20 && r.status !== 'running') runs.delete(k);
  runs.set(id, run);
  // The page must believe it has the focus for as long as the script plays, or games pause themselves.
  holdPageFocus(wc, true);
  // And keep painting when nobody looks at it: a pane off screen gets about two frames a second otherwise.
  holdFrames(wc, true);
  run.finished = drive(run, emit);
  return run;
}

function get(wc, id) {
  const run = runs.get(id);
  if (!run || run.wc !== wc) throw new Error(`No run "${id}" on this page`);
  return run;
}

function stop(wc, reason) {
  const run = running(wc);
  if (run) { run.stopReason = String(reason || 'Stopped').slice(0, 200); abortInput(wc); }
  return run;
}

// What the agent gets back: the outcome, and the log lines it hasn't seen yet.
async function report(run, waitMs) {
  let timer;
  await Promise.race([run.finished, new Promise(r => { timer = setTimeout(r, clamp(waitMs, 0, 80000, 25000)); })]);
  clearTimeout(timer);
  const logs = run.logs.splice(0), dropped = run.logsDropped;
  run.logsDropped = 0;
  return {
    runId: run.id, status: run.status, elapsedMs: run.elapsedMs ?? Date.now() - run.startedAt,
    ...(run.reason ? { reason: run.reason } : {}), ...(run.frozen && run.status === 'stopped' ? { frozen: run.frozen } : {}), ...(run.error ? { error: run.error } : {}),
    ...(run.status !== 'running' && run.value !== undefined ? { value: run.value } : {}),
    logs, ...(dropped ? { logsDropped: dropped } : {}), frames: run.frames, inputs: run.inputs,
    ...(run.status === 'running' ? { next: `Still running. Call browser_run {runId:"${run.id}"} to wait for more, or add stop:true to end it.` } : {}),
  };
}

module.exports = { start, get, stop, report, readGrid, findBoard, sampleGrid, gridText, gridSpec, checkCode };
