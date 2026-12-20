'use strict';
// Trusted Chromium mouse/keyboard input for embedded browser guests (<webview> and
// WebContentsView). Runs in the Electron main process so events arrive with
// isTrusted: true, CSS :hover/:active, setPointerCapture, Tab focus traversal,
// native editing, zoom-accurate coordinates, and cross-origin iframe targeting.

const { clipboard, BrowserWindow } = require('electron');
const { compileStroke } = require('./draw-path');

const IS_MAC = process.platform === 'darwin';

const BUTTON_TO_MOD = { left: 'leftButtonDown', middle: 'middleButtonDown', right: 'rightButtonDown' };
const MOD_KEYS = { control: 'Control', shift: 'Shift', alt: 'Alt', meta: 'Meta' };

const MOD_ALIASES = {
  ctrl: 'control', control: 'control', ctl: 'control',
  shift: 'shift',
  alt: 'alt', option: 'alt', opt: 'alt',
  meta: 'meta', cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', os: 'meta',
  mod: IS_MAC ? 'meta' : 'control', cmdorctrl: IS_MAC ? 'meta' : 'control', commandorcontrol: IS_MAC ? 'meta' : 'control',
};

const SPECIAL_KEYS = {
  enter: 'Return', return: 'Return',
  esc: 'Escape', escape: 'Escape',
  tab: 'Tab',
  backspace: 'Backspace', bksp: 'Backspace',
  delete: 'Delete', del: 'Delete',
  insert: 'Insert', ins: 'Insert',
  space: 'Space', spacebar: 'Space', ' ': 'Space',
  arrowup: 'Up', up: 'Up',
  arrowdown: 'Down', down: 'Down',
  arrowleft: 'Left', left: 'Left',
  arrowright: 'Right', right: 'Right',
  home: 'Home', end: 'End',
  pageup: 'PageUp', pgup: 'PageUp',
  pagedown: 'PageDown', pgdn: 'PageDown',
  capslock: 'CapsLock', numlock: 'NumLock', scrolllock: 'ScrollLock',
  printscreen: 'PrintScreen', pause: 'Pause', contextmenu: 'ContextMenu',
  control: 'Control', ctrl: 'Control',
  shift: 'Shift',
  alt: 'Alt', option: 'Alt',
  meta: 'Meta', cmd: 'Meta', command: 'Meta', super: 'Meta',
  plus: '+', minus: '-',
};

const SHIFT_BASE = {
  '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
};

const guestStates = new WeakMap(); // webContents -> { x, y, buttons: Set, mods: Set, keys: Set, activeCount: number, suppressUntil: number }

function getState(wc) {
  let st = guestStates.get(wc);
  if (!st) {
    st = { x: 0, y: 0, moved: false, buttons: new Set(), mods: new Set(), keys: new Set(), activeCount: 0, suppressUntil: 0, agentBlocked: false, syntheticDepth: 0, abortAt: 0, ups: 0, lastType: '' };
    guestStates.set(wc, st);
    wc.once?.('destroyed', () => guestStates.delete(wc));
  }
  return st;
}

function isAgentInputActive(wc) {
  const st = wc && guestStates.get(wc);
  return !!(st && (st.activeCount > 0 || st.suppressUntil > Date.now()));
}

// True only synchronously inside our own sendInputEvent call. The main process's
// before-input-event guard uses this to tell the agent's synthetic keys apart
// from the user's physical keys (indistinguishable by isAgentInputActive alone,
// which also spans the sleeps between synthetic events).
function isSyntheticDispatch(wc) {
  const st = wc && guestStates.get(wc);
  return !!(st && st.syntheticDepth > 0);
}

// Blocked workflow (agent driving, user locked out of the page) as pushed by the
// renderer. While blocked, the user's physical keyboard must never reach the
// guest and agent input must not keep the guest's OS focus (injected clicks grab
// it, merging the user's typing into the page). See main.js before-input-event.
function isAgentBlocked(wc) {
  const st = wc && guestStates.get(wc);
  return !!(st && st.agentBlocked);
}

function setAgentBlocked(wc, blocked) {
  if (!wc || wc.isDestroyed?.()) return;
  getState(wc).agentBlocked = !!blocked;
}

function normalizeButton(raw) {
  const b = String(raw || 'left').toLowerCase();
  if (b === 'left' || b === 'right' || b === 'middle') return b;
  throw new Error('button must be "left", "right", or "middle"');
}

function normalizeMod(raw) {
  return MOD_ALIASES[String(raw || '').trim().toLowerCase()] || null;
}

function normalizeMods(list) {
  const out = new Set();
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const m = normalizeMod(item);
    if (m) out.add(m);
  }
  return out;
}

// Keys that aren't modifiers but can be held too: Space (pan), letters and arrows (games, tool keys).
function heldKey(raw, where) {
  const known = /^([ -~]|f([1-9]|1\d|2[0-4]))$/i.test(raw) || SPECIAL_KEYS[String(raw).toLowerCase()];
  if (!known) throw new Error(`Unknown key "${raw}" in ${where}`);
  return resolveKey(raw);
}

// Parse a single key ("Enter", "a", "ArrowLeft", "+"), a chord ("Ctrl+Shift+z", "Mod+a", "Ctrl++"),
// or keys held together ("w+d", "Space+ArrowRight"): everything before the last key is held around it.
function parseKeySpec(rawKey, extraMods) {
  const s = String(rawKey ?? '');
  const mods = normalizeMods(extraMods);
  if (!s) throw new Error('key is required');
  if (s.endsWith('+') && s !== '+' && !s.endsWith('++')) {
    throw new Error(`Invalid trailing "+" in key "${s}" — use "${s}+" or "Plus"`);
  }
  let parts;
  if (s === '+') {
    parts = ['+'];
  } else if (s.endsWith('++')) {
    parts = [...s.slice(0, -2).split('+').filter(Boolean), '+'];
  } else if (s.includes('+')) {
    parts = s.split('+').map(p => (p === ' ' ? ' ' : p.trim())).filter(Boolean);
  } else {
    parts = [s];
  }
  if (!parts.length) throw new Error('key is required');
  const mainRaw = parts.pop();
  const held = splitHeld(extraMods).held;
  for (const p of parts) {
    const m = normalizeMod(p);
    if (m) mods.add(m);
    else held.push(heldKey(p, `key "${s}"`));
  }
  let main = resolveKey(mainRaw);
  if (main.modName && held.length) { mods.add(main.modName); main = held.pop(); } // "w+Shift" is "Shift+w"
  return { ...main, mods, held };
}

// `modifiers` may name ordinary keys as well (["Space"] for Space+drag): split the two kinds.
function splitHeld(list) {
  const mods = [], held = [];
  for (const item of Array.isArray(list) ? list : []) (normalizeMod(item) ? mods : held).push(item);
  return { mods, held: held.map(k => heldKey(k, 'modifiers')) };
}

function resolveKey(raw) {
  const key = String(raw);
  const low = key.toLowerCase();
  if (SPECIAL_KEYS[low]) {
    const keyCode = SPECIAL_KEYS[low];
    const modName = Object.keys(MOD_KEYS).find(k => MOD_KEYS[k] === keyCode) || null;
    const text = keyCode === 'Space' ? ' ' : keyCode === 'Return' ? 'Return' : null;
    return { keyCode, text, shifted: false, modName, unicode: false };
  }
  if (/^f([1-9]|1\d|2[0-4])$/.test(low)) {
    return { keyCode: low.toUpperCase(), text: null, shifted: false, modName: null, unicode: false };
  }
  if (key.length === 1) {
    const code = key.charCodeAt(0);
    if (code >= 65 && code <= 90) return { keyCode: key.toLowerCase(), text: key, shifted: true, modName: null, unicode: false };
    if (SHIFT_BASE[key]) return { keyCode: SHIFT_BASE[key], text: key, shifted: true, modName: null, unicode: false };
    if (code >= 32 && code <= 126) return { keyCode: key, text: key, shifted: false, modName: null, unicode: false };
    return { keyCode: key, text: key, shifted: false, modName: null, unicode: true };
  }
  // Single non-BMP glyph (e.g. emoji)
  if ([...key].length === 1) {
    return { keyCode: key, text: key, shifted: false, modName: null, unicode: true };
  }
  return { keyCode: key, text: null, shifted: false, modName: null, unicode: false };
}

function buildModifiers(st, extraMods, excludeButton) {
  const set = new Set(st.mods);
  if (extraMods) for (const m of extraMods) set.add(m);
  for (const b of st.buttons) {
    if (b !== excludeButton && BUTTON_TO_MOD[b]) set.add(BUTTON_TO_MOD[b]);
  }
  return [...set];
}

function zoomOf(wc) {
  try {
    const z = typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    return Number.isFinite(z) && z > 0 ? z : 1;
  } catch { return 1; }
}

function pt(wc, st, rawX, rawY, z) {
  const scale = z || zoomOf(wc);
  const cx = Number.isFinite(rawX) ? rawX : st.x;
  const cy = Number.isFinite(rawY) ? rawY : st.y;
  st.x = cx;
  st.y = cy;
  st.moved = true;
  return { x: Math.round(cx * scale), y: Math.round(cy * scale) };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function inspectActiveField(wc, selectAll = false) {
  if (typeof wc.executeJavaScript !== 'function') return { password: false, selected: false };
  try {
    return await wc.executeJavaScript(`(() => {
      let el = document.activeElement;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      const password = !!(el && el.tagName === 'INPUT' && el.type === 'password');
      if (password || !${!!selectAll} || !el) return { password, selected: false };
      if (el.isContentEditable) return { password: false, selected: !!document.execCommand?.('selectAll', false, null) };
      if (typeof el.select === 'function') { try { el.select(); return { password: false, selected: true }; } catch {} }
      return { password: false, selected: false };
    })()`);
  } catch { return { password: false, selected: false }; }
}

function snapshotClipboard() {
  try {
    const formats = clipboard.availableFormats();
    if (!formats.length) return { empty: true };
    const snap = {};
    if (formats.some(f => f.startsWith('text/plain'))) snap.text = clipboard.readText();
    if (formats.includes('text/html')) snap.html = clipboard.readHTML();
    if (formats.includes('text/rtf')) snap.rtf = clipboard.readRTF();
    if (formats.some(f => f.startsWith('image/'))) {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) snap.image = img;
    }
    return snap;
  } catch { return null; }
}

function restoreClipboard(snap) {
  if (!snap) return;
  try {
    if (snap.empty) { clipboard.clear(); return; }
    if (Object.keys(snap).length) clipboard.write(snap);
  } catch {}
}

// Serialize clipboard save/restore so concurrent pastes never clobber the user's clipboard.
let pasteChain = Promise.resolve();
function withClipboardPaste(text, fn) {
  const next = pasteChain.then(async () => {
    const prev = snapshotClipboard();
    try {
      clipboard.writeText(text);
      await fn();
      await sleep(25);
    } finally {
      restoreClipboard(prev);
    }
  });
  pasteChain = next.catch(() => {});
  return next;
}

function send(wc, event) {
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page was closed during input');
  const st = getState(wc);
  st.syntheticDepth++;
  st.lastType = event.type;
  if (event.type === 'mouseUp' || event.type === 'keyUp') st.ups++;
  try { wc.sendInputEvent(event); } finally { st.syntheticDepth--; }
}

// Chromium hands a page one move per frame, so the shorter ramped strokes only keep their
// corners on a page that paints often (about 12+ fps). A slow or silent page gets even spacing.
async function paintsFast(wc) {
  let timer;
  try {
    return await Promise.race([
      wc.executeJavaScript('document.hidden?false:new Promise(r=>requestAnimationFrame(a=>requestAnimationFrame(b=>r(b-a<60))))'),
      new Promise(resolve => { timer = setTimeout(resolve, 100, false); }),
    ]) === true;
  } catch { return false; } finally { clearTimeout(timer); }
}

async function moveAlong(wc, st, fromX, fromY, toX, toY, segments, durationMs, extraMods, z, emit, label) {
  const n = Math.max(1, Math.min(200, Math.round(Number(segments)) || 1));
  const dur = Math.max(0, Math.min(5000, Number(durationMs) || 0));
  const mods = buildModifiers(st, extraMods);
  const stream = !!(emit && dur > 0 && n > 1);
  let lastEmit = 0, pendingPts = [];
  const moveStart = Date.now();
  // Deadline pacing (not per-step sleep): Windows timers quantize to ~15.6ms, so sleeping
  // `delay` per step stretches a 60ms move to ~95ms cumulatively; sleeping until each
  // step's deadline lets later steps catch up without drifting.
  const paceTo = async i => {
    if (dur <= 0 || i >= n) return;
    const wait = moveStart + dur * i / n - Date.now();
    if (wait > 0) await sleep(wait);
  };
  if (stream) {
    lastEmit = Date.now();
    emit({ kind: 'moveStart', x: fromX, y: fromY, zoom: z, label });
  }
  for (let i = 1; i <= n; i++) {
    if (st.abortAt > (st.runStartedAt || 0)) throw new Error('Aborted (actAbort/stop requested)');
    const nx = fromX + (toX - fromX) * (i / n);
    const ny = fromY + (toY - fromY) * (i / n);
    const { x, y } = pt(wc, st, nx, ny, z);
    send(wc, { type: 'mouseMove', x, y, modifiers: mods });
    if (stream) {
      pendingPts.push({ x: st.x, y: st.y });
      const now = Date.now();
      if (i < n && (dur / n >= 12 || now - lastEmit >= 12)) {
        lastEmit = now;
        emit({ kind: 'moveStep', x: st.x, y: st.y, zoom: z, pts: pendingPts });
        pendingPts = [];
      }
    }
    await paceTo(i);
  }
  if (stream) {
    emit({ kind: 'moveEnd', x: st.x, y: st.y, zoom: z, pts: pendingPts, label });
  } else if (emit) {
    emit({ kind: 'move', x: st.x, y: st.y, zoom: z, label });
  }
}

// Chromium keeps zoom per host name, ports aside: zooming a 127.0.0.1 page would zoom a TerminalVibe
// that is itself served from there (dev mode; the packaged app is a file).
function sharesAppZoom(wc) {
  try {
    const host = u => new URL(u).hostname;
    const app = wc.hostWebContents && host(wc.hostWebContents.getURL());
    return !!app && app === host(wc.getURL());
  } catch { return false; }
}

async function setPageZoom(wc, level) {
  if (Math.abs(level - wc.getZoomLevel()) < 0.001) return;
  const width = () => wc.executeJavaScript('innerWidth').catch(() => 0);
  const before = await width();
  wc.setZoomLevel(level);
  // The tab's zoom indicator hears about it, like the user's own zoom (main.js zoomBy).
  const host = wc.hostWebContents;
  if (host && !host.isDestroyed()) host.send('browser:zoomed', wc.id, level);
  // Coordinates read next must be the new layout's.
  for (let i = 0; i < 25 && await width() === before; i++) await sleep(8);
}
const zoomStep = (wc, steps) => Math.max(-5, Math.min(5, wc.getZoomLevel() + steps * 0.5)); // Chrome's steps: factor 1.2^level

async function withTempMods(wc, st, extraMods, fn) {
  const added = [];
  for (const m of extraMods) {
    if (!st.mods.has(m)) {
      st.mods.add(m);
      added.push(m);
      send(wc, { type: 'keyDown', keyCode: MOD_KEYS[m], modifiers: [...st.mods] });
    }
  }
  try {
    return await fn();
  } finally {
    for (let i = added.length - 1; i >= 0; i--) {
      const m = added[i];
      st.mods.delete(m);
      if (!wc.isDestroyed?.()) send(wc, { type: 'keyUp', keyCode: MOD_KEYS[m], modifiers: [...st.mods] });
    }
  }
}

function holdKey(wc, st, spec) {
  const mods = buildModifiers(st, spec.shifted ? ['shift'] : null);
  if (st.keys.has(spec.keyCode)) mods.push('isAutoRepeat');
  st.keys.add(spec.keyCode);
  send(wc, { type: 'keyDown', keyCode: spec.keyCode, modifiers: mods });
  const hasShortcut = st.mods.has('control') || st.mods.has('alt') || st.mods.has('meta');
  if (spec.text && !spec.unicode && !hasShortcut) send(wc, { type: 'char', keyCode: spec.text, modifiers: mods });
}

function dropKey(wc, st, spec) {
  st.keys.delete(spec.keyCode);
  if (!wc.isDestroyed?.()) send(wc, { type: 'keyUp', keyCode: spec.keyCode, modifiers: buildModifiers(st, spec.shifted ? ['shift'] : null) });
}

// Hold ordinary keys around an action; keys the agent already holds stay down after it.
async function withHeldKeys(wc, st, keys, fn) {
  const added = [];
  try {
    for (const k of keys) {
      if (st.keys.has(k.keyCode)) continue;
      added.push(k);
      holdKey(wc, st, k);
    }
    return await fn();
  } finally {
    // An abort in the meantime has released them already.
    for (const k of added.reverse()) if (st.keys.has(k.keyCode)) dropKey(wc, st, k);
  }
}

async function sendSingleKey(wc, st, spec, holdMs = 0) {
  if (spec.unicode && !spec.mods.size) {
    await wc.insertText(spec.text);
    return;
  }
  const combinedMods = new Set(spec.mods);
  if (spec.shifted) combinedMods.add('shift');
  await withTempMods(wc, st, combinedMods, async () => {
    const mods = buildModifiers(st);
    const hasShortcut = st.mods.has('control') || st.mods.has('alt') || st.mods.has('meta');
    if (spec.modName && combinedMods.has(spec.modName)) {
      // Modifier itself was just pressed by withTempMods; just hold if requested.
      if (holdMs > 0) await sleep(holdMs);
      return;
    }
    send(wc, { type: 'keyDown', keyCode: spec.keyCode, modifiers: mods });
    if (spec.text && !hasShortcut) {
      send(wc, { type: 'char', keyCode: spec.text, modifiers: mods });
    }
    if (holdMs > 0) await sleep(holdMs);
    send(wc, { type: 'keyUp', keyCode: spec.keyCode, modifiers: mods });
  });
}

async function releaseAll(wc) {
  const st = getState(wc);
  if (wc.isDestroyed?.()) {
    st.buttons.clear(); st.keys.clear(); st.mods.clear();
    return;
  }
  const { x, y } = pt(wc, st, st.x, st.y);
  for (const b of [...st.buttons]) {
    st.buttons.delete(b);
    try { send(wc, { type: 'mouseUp', x, y, button: b, clickCount: 1, modifiers: buildModifiers(st) }); } catch {}
  }
  for (const k of [...st.keys]) {
    st.keys.delete(k);
    try { send(wc, { type: 'keyUp', keyCode: k, modifiers: buildModifiers(st) }); } catch {}
  }
  for (const m of [...st.mods]) {
    st.mods.delete(m);
    try { send(wc, { type: 'keyUp', keyCode: MOD_KEYS[m], modifiers: buildModifiers(st) }); } catch {}
  }
}

// Only paste needs the guest's real WebContents focus (wc.paste() acts on the
// focused element). sendInputEvent keys and wc.insertText() land in the guest's
// active element without it — verified empirically — so keyboard ops must NOT
// call this: focusing the guest steals OS focus from the user's own pane and
// routes their physical typing into the page, merged with the agent's input.
function ensureFocus(wc, op) {
  if (op.focus === false) return;
  try { if (typeof wc.isFocused === 'function' && wc.isFocused()) return; } catch {}
  wc.focus?.();
}

// Chromium drops a page nobody sees to about 5 frames a second, so a stroke would reach it as two or
// three moves. It doesn't do that to a page whose frames are being captured: capture during the stroke.
async function withFrames(wc, fn) {
  try { wc.beginFrameSubscription(false, () => {}); } catch { return fn(); }
  try { return await fn(); } finally { if (!wc.isDestroyed()) wc.endFrameSubscription(); }
}

async function execSingleOp(wc, st, op, z, onEvent) {
  if (op.op === 'drag' && op.unseen) return withFrames(wc, () => execSingleOp(wc, st, { ...op, unseen: false }, z, onEvent));
  const kind = op?.op;
  if (Array.isArray(op?.modifiers) && !['press', 'keyDown', 'keyUp'].includes(kind)) {
    const { mods, held } = splitHeld(op.modifiers);
    if (held.length) return withTempMods(wc, st, normalizeMods(mods), () => withHeldKeys(wc, st, held, () => execSingleOp(wc, st, { ...op, modifiers: undefined }, z, onEvent)));
  }
  // Mid-op abort checks (drag segments, type chars, press repeats, moves):
  // an actAbort stamped after this run started stops at the next iteration.
  const checkAbort = () => { if (st.abortAt > (st.runStartedAt || 0)) throw new Error('Aborted (actAbort/stop requested)'); };
  const emit = typeof onEvent === 'function' && !op?.silentCursor ? onEvent : null;
  if (kind === 'sleep') {
    const ms = Math.max(0, Math.min(10000, Number(op.ms) || 0));
    if (emit && op.label) emit({ kind: 'wait', zoom: z, label: op.label });
    if (ms > 0) await sleep(ms);
    return { ok: true, waitedMs: ms };
  }
  if (kind === 'releaseAll') {
    await releaseAll(wc);
    if (emit) emit({ kind: 'release', zoom: z, label: op.label });
    return { ok: true };
  }
  if (kind === 'zoom') {
    if (sharesAppZoom(wc)) throw new Error('Zooming this address would zoom TerminalVibe too (both are on it in dev mode); open the page by another name, such as localhost instead of 127.0.0.1');
    await setPageZoom(wc, op.zoom === 'reset' ? 0 : op.zoom === 'in' ? zoomStep(wc, 1) : op.zoom === 'out' ? zoomStep(wc, -1) : Math.log(op.zoom / 100) / Math.log(1.2));
    return { ok: true };
  }
  if (kind === 'move') {
    const hasFrom = Number.isFinite(op.fromX) && Number.isFinite(op.fromY);
    const sx = hasFrom ? op.fromX : st.x;
    const sy = hasFrom ? op.fromY : st.y;
    const segs = op.fast ? 1 : (Number.isFinite(op.segments) ? op.segments : 1);
    const dur = op.fast ? 0 : (Number.isFinite(op.durationMs) ? op.durationMs : 0);
    const mods = normalizeMods(op.modifiers);
    await moveAlong(wc, st, sx, sy, op.x, op.y, segs, dur, mods, z, emit, op.label);
    st.moved = true;
    return { ok: true, x: st.x, y: st.y };
  }
  if (kind === 'mouseDown') {
    const button = normalizeButton(op.button);
    const clickCount = Math.max(1, Math.min(3, Math.round(Number(op.clickCount)) || 1));
    const mods = normalizeMods(op.modifiers);
    const alreadyThere = Number.isFinite(op.x) && Number.isFinite(op.y) && st.x === op.x && st.y === op.y && st.moved;
    const { x, y } = pt(wc, st, op.x, op.y, z);
    // Always hover first (even at the cached position): the page may have
    // scrolled or lost hover state since the last move. The dwell only buys
    // wall-clock for hover handlers — skip it when a move to this exact point
    // already went out in this batch/session (FIFO ordering is unchanged).
    send(wc, { type: 'mouseMove', x, y, modifiers: buildModifiers(st, mods) });
    if (!op.fast && !alreadyThere) await sleep(12);
    st.buttons.add(button);
    send(wc, { type: 'mouseDown', x, y, button, clickCount, modifiers: buildModifiers(st, mods) });
    if (emit) emit({ kind: 'mouseDown', x: st.x, y: st.y, zoom: z, button, label: op.label });
    if (button === 'right') st.suppressUntil = Math.max(st.suppressUntil, Date.now() + 500);
    return { ok: true, x: st.x, y: st.y, button, buttons: [...st.buttons] };
  }
  if (kind === 'mouseUp') {
    const button = normalizeButton(op.button);
    const clickCount = Math.max(1, Math.min(3, Math.round(Number(op.clickCount)) || 1));
    const mods = normalizeMods(op.modifiers);
    const { x, y } = pt(wc, st, op.x, op.y, z);
    // Move to the release point first (button still held): apps tracking a
    // drag from pointermoves must see the path to the up position — jumping
    // straight to mouseUp loses the final segment.
    send(wc, { type: 'mouseMove', x, y, modifiers: buildModifiers(st, mods) });
    st.buttons.delete(button);
    send(wc, { type: 'mouseUp', x, y, button, clickCount, modifiers: buildModifiers(st, mods) });
    if (emit) emit({ kind: 'mouseUp', x: st.x, y: st.y, zoom: z, button, label: op.label });
    return { ok: true, x: st.x, y: st.y, button, buttons: [...st.buttons] };
  }
  if (kind === 'click') {
    const button = normalizeButton(op.button);
    const clickCount = Math.max(1, Math.min(3, Math.round(Number(op.clickCount)) || 1));
    const holdMs = Math.max(0, Math.min(5000, Number(op.holdMs) || 0));
    const mods = normalizeMods(op.modifiers);
    const { x, y } = pt(wc, st, op.x, op.y, z);
    await withTempMods(wc, st, mods, async () => {
      send(wc, { type: 'mouseMove', x, y, modifiers: buildModifiers(st) });
      for (let c = 1; c <= clickCount; c++) {
        st.buttons.add(button);
        send(wc, { type: 'mouseDown', x, y, button, clickCount: c, modifiers: buildModifiers(st) });
        if (holdMs > 0) await sleep(holdMs);
        st.buttons.delete(button);
        send(wc, { type: 'mouseUp', x, y, button, clickCount: c, modifiers: buildModifiers(st) });
      }
    });
    if (emit) emit({ kind: 'click', x: st.x, y: st.y, zoom: z, button, clickCount, label: op.label });
    if (button === 'right') st.suppressUntil = Math.max(st.suppressUntil, Date.now() + 500);
    return { ok: true, x: st.x, y: st.y, button, clickCount };
  }
  if (kind === 'drag') {
    const button = normalizeButton(op.button);
    const mods = normalizeMods(op.modifiers);
    let points = Array.isArray(op.points) && op.points.length >= 2
      ? op.points
      : [{ x: op.fromX, y: op.fromY }, { x: op.toX, y: op.toY }];
    // Default drawing path (no explicit segments/durationMs): run the stroke
    // compiler (electron/draw-path.js) — RDP-simplify jitter, snap closures,
    // resample evenly, pace so the receiving app gets every move. Explicit
    // segments/durationMs keep the legacy interpolation exactly.
    let compiledDurationMs = null;
    let compiledStrokeInfo = null;
    if (op.segments === undefined && op.durationMs === undefined && !op.fast) {
      const compiled = compileStroke(points, { even: !(await paintsFast(wc)) });
      if (compiled.points.length >= 2) {
        points = compiled.points; compiledDurationMs = compiled.durationMs;
        compiledStrokeInfo = {
          count: compiled.points.length, spacing: compiled.spacing, simplified: compiled.simplified,
          snappedClosed: compiled.snappedClosed === true, durationMs: compiled.durationMs, emittedPoints: compiled.points,
        };
      }
    }
    const totalSegs = op.fast
      ? points.length - 1
      : compiledDurationMs !== null
        ? points.length - 1
        : Math.max(1, Math.min(200, Math.round(Number(op.segments)) || (points.length === 2 ? 12 : points.length - 1)));
    const durationMs = op.fast
      ? 0
      : compiledDurationMs !== null
        ? compiledDurationMs
        : op.durationMs === undefined && points.length > 2
          ? Math.min(280, (points.length - 1) * 18)
          : Math.max(0, Math.min(5000, Number(op.durationMs) || 0));
    const legs = points.length - 1;
    const segsPerLeg = points.length === 2 ? totalSegs : Math.max(1, Math.round(totalSegs / legs));
    const totalSteps = segsPerLeg * legs;
    const delay = totalSteps > 0 ? durationMs / totalSteps : 0;
    const liveStream = !!(emit && durationMs > 0);
    await withTempMods(wc, st, mods, async () => {
      const alreadyAtStart = st.moved && st.x === points[0].x && st.y === points[0].y;
      const start = pt(wc, st, points[0].x, points[0].y, z);
      send(wc, { type: 'mouseMove', x: start.x, y: start.y, modifiers: buildModifiers(st) });
      // Hover dwell: tools that activate on hover/focus (and a just-switched
      // tool awaiting its first pointerdown) miss same-tick down+move drags.
      // Turbo (fast) drags skip it: discrete down/move/up events are enough
      // (e.g. chess/board pieces, where click-click is preferred anyway).
      // Also skipped when the pointer already sits at the start point — the
      // hover move is already queued ahead of this pointerdown (FIFO).
      if (!op.fast && !alreadyAtStart) await sleep(16);
      st.buttons.add(button);
      send(wc, { type: 'mouseDown', x: start.x, y: start.y, button, clickCount: 1, modifiers: buildModifiers(st) });
      let lastEmit = 0, pendingPts = [];
      if (liveStream) {
        lastEmit = Date.now();
        emit({ kind: 'dragStart', x: st.x, y: st.y, zoom: z, button, label: op.label });
      }
      const dragMods = buildModifiers(st);
      let dragStartAt = Date.now();
      let stepIdx = 0;
      for (let leg = 0; leg < legs; leg++) {
        const a = points[leg], b = points[leg + 1];
        for (let i = 1; i <= segsPerLeg; i++) {
          checkAbort();
          const nx = a.x + (b.x - a.x) * (i / segsPerLeg);
          const ny = a.y + (b.y - a.y) * (i / segsPerLeg);
          const p = pt(wc, st, nx, ny, z);
          send(wc, { type: 'mouseMove', x: p.x, y: p.y, modifiers: dragMods });
          stepIdx++;
          if (liveStream) {
            pendingPts.push({ x: st.x, y: st.y });
            const now = Date.now();
            if (stepIdx < totalSteps && (delay >= 12 || now - lastEmit >= 12)) {
              lastEmit = now;
              emit({ kind: 'dragMove', x: st.x, y: st.y, zoom: z, pts: pendingPts });
              pendingPts = [];
            }
          }
          if (stepIdx < totalSteps) {
            if (compiledDurationMs !== null) {
              // Per-step sleep with a 16ms floor (no catch-up bursts): at the
              // compiler's 8ms pace the guest coalesces moves within a frame
              // and intermediate pointermove events are LOST (verified: right-
              // drag held moves dropped at 8ms pacing in hidden windows).
              // 16ms ≈ one frame guarantees delivery; duration runs ~2x the
              // compiler's nominal pace — reliability over nominal speed.
              await sleep(Math.max(16, delay));
            } else if (durationMs > 0) {
              const wait = dragStartAt + durationMs * stepIdx / totalSteps - Date.now();
              if (wait > 0) await sleep(wait);
            }
          }
        }
      }
      const last = points[points.length - 1];
      const end = pt(wc, st, last.x, last.y, z);
      st.buttons.delete(button);
      send(wc, { type: 'mouseUp', x: end.x, y: end.y, button, clickCount: 1, modifiers: buildModifiers(st) });
      if (liveStream) {
        emit({ kind: 'dragEnd', x: st.x, y: st.y, zoom: z, button, pts: pendingPts, label: op.label });
      } else if (emit) {
        emit({ kind: 'dragEnd', x: st.x, y: st.y, zoom: z, button, pts: points, instant: true, label: op.label });
      }
    });
    if (button === 'right') st.suppressUntil = Math.max(st.suppressUntil, Date.now() + 500);
    return {
      ok: true, x: st.x, y: st.y, button,
      stroke: compiledStrokeInfo || { count: points.length, segments: totalSteps, legacy: true, ...(op.fast ? { fast: true } : {}) },
    };
  }
  if (kind === 'wheel') {
    const mods = normalizeMods(op.modifiers);
    const { x, y } = pt(wc, st, op.x, op.y, z);
    const dx = Number.isFinite(op.dx) ? op.dx : 0;
    const dy = Number.isFinite(op.dy) ? op.dy : 0;
    const steps = Math.max(1, Math.min(40, Math.round(Number(op.steps)) || 1));
    const sdx = dx / steps, sdy = dy / steps;
    if (emit) emit({ kind: 'wheel', x: st.x, y: st.y, zoom: z, dx, dy, label: op.label });
    await withTempMods(wc, st, mods, async () => {
      const activeMods = buildModifiers(st);
      send(wc, { type: 'mouseMove', x, y, modifiers: activeMods });
      for (let i = 0; i < steps; i++) {
        // Electron's mouseWheel uses opposite sign to DOM WheelEvent (negative deltaY = scroll down).
        send(wc, {
          type: 'mouseWheel', x, y,
          deltaX: Math.round(-sdx), deltaY: Math.round(-sdy),
          wheelTicksX: -sdx / 100, wheelTicksY: -sdy / 100,
          canScroll: true, hasPreciseScrollingDeltas: true,
          modifiers: activeMods,
        });
        if (!op.fast && i < steps - 1) await sleep(12);
      }
    });
    return { ok: true, x: st.x, y: st.y };
  }
  if (kind === 'keyDown') {
    const spec = parseKeySpec(op.key, op.modifiers);
    if (emit) emit({ kind: 'key', action: 'keyDown', key: op.key, x: op.x, y: op.y, zoom: z, label: op.label });
    if (spec.modName) {
      st.mods.add(spec.modName);
      send(wc, { type: 'keyDown', keyCode: spec.keyCode, modifiers: buildModifiers(st) });
    } else {
      for (const m of spec.mods) {
        if (!st.mods.has(m)) {
          st.mods.add(m);
          send(wc, { type: 'keyDown', keyCode: MOD_KEYS[m], modifiers: buildModifiers(st) });
        }
      }
      for (const k of [...spec.held, spec]) holdKey(wc, st, k);
    }
    return { ok: true, keyCode: spec.keyCode, heldMods: [...st.mods], heldKeys: [...st.keys] };
  }
  if (kind === 'keyUp') {
    const spec = parseKeySpec(op.key, op.modifiers);
    if (emit) emit({ kind: 'key', action: 'keyUp', key: op.key, x: op.x, y: op.y, zoom: z, label: op.label });
    if (spec.modName) {
      st.mods.delete(spec.modName);
      send(wc, { type: 'keyUp', keyCode: spec.keyCode, modifiers: buildModifiers(st) });
    } else {
      for (const k of [spec, ...spec.held.reverse()]) dropKey(wc, st, k);
      for (const m of spec.mods) {
        st.mods.delete(m);
        send(wc, { type: 'keyUp', keyCode: MOD_KEYS[m], modifiers: buildModifiers(st) });
      }
    }
    return { ok: true, keyCode: spec.keyCode, heldMods: [...st.mods], heldKeys: [...st.keys] };
  }
  if (kind === 'press') {
    const spec = parseKeySpec(op.key, op.modifiers);
    const repeat = Math.max(1, Math.min(50, Math.round(Number(op.repeat)) || 1));
    const holdMs = Math.max(0, Math.min(5000, Number(op.holdMs) || 0));
    if (emit) emit({ kind: 'key', action: 'press', key: op.key, x: op.x, y: op.y, zoom: z, label: op.label });
    const pressAll = async () => {
      for (let i = 0; i < repeat; i++) {
        checkAbort();
        await sendSingleKey(wc, st, spec, holdMs);
        if (!op.fast && holdMs > 0 && i < repeat - 1) await sleep(2);
      }
    };
    if (spec.held.length) await withTempMods(wc, st, spec.mods, () => withHeldKeys(wc, st, spec.held, pressAll));
    else await pressAll();
    return { ok: true, keyCode: spec.keyCode, repeat };
  }
  if (kind === 'type') {
    const text = String(op.text ?? '');
    const clear = op.clear === true;
    // Turbo (fast) typing is instant: per-character delayMs and the
    // select-all settle dwells are skipped (insertText path is atomic).
    const delayMs = op.fast ? 0 : Math.max(0, Math.min(200, Number(op.delayMs) || 0));
    let preSelected = !!op.preSelected;
    if (!op.preChecked || (clear && !preSelected)) {
      const info = await inspectActiveField(wc, clear && !preSelected);
      if (info.password) throw new Error('Refusing to type into a password field; the user enters credentials themselves');
      if (info.selected) preSelected = true;
    }
    if (emit) emit({ kind: 'type', action: 'type', x: op.x, y: op.y, zoom: z, label: op.label });
    if (clear) {
      if (!preSelected) {
        await sendSingleKey(wc, st, { keyCode: 'a', text: 'a', shifted: false, modName: null, unicode: false, mods: new Set([IS_MAC ? 'meta' : 'control']) }, 0);
        if (!op.fast) await sleep(14);
      }
      if (text.length === 0) {
        send(wc, { type: 'keyDown', keyCode: 'Backspace', modifiers: buildModifiers(st) });
        send(wc, { type: 'keyUp', keyCode: 'Backspace', modifiers: buildModifiers(st) });
        if (!op.fast) await sleep(10);
      }
    }
    if (text.length > 0) {
      if (delayMs > 0) {
        const chars = [...text];
        for (let i = 0; i < chars.length; i++) {
          checkAbort();
          const ch = chars[i];
          if (ch === '\n') await sendSingleKey(wc, st, resolveKey('Enter'), 0);
          else if (ch === '\t') await sendSingleKey(wc, st, resolveKey('Tab'), 0);
          else await sendSingleKey(wc, st, resolveKey(ch), 0);
          if (i < chars.length - 1) await sleep(delayMs);
        }
      } else {
        await wc.insertText(text);
      }
    }
    if (op.submit) {
      await sendSingleKey(wc, st, resolveKey('Enter'), 0);
    }
    return { ok: true, usedInputRouter: clear && (!preSelected || text.length === 0 || delayMs > 0) || delayMs > 0 || !!op.submit };
  }
  if (kind === 'paste') {
    if (!op.preChecked && (await inspectActiveField(wc, false)).password) {
      throw new Error('Refusing to paste into a password field; the user enters credentials themselves');
    }
    ensureFocus(wc, op);
    if (emit) emit({ kind: 'type', action: 'paste', x: op.x, y: op.y, zoom: z, label: op.label });
    const text = String(op.text ?? '');
    await withClipboardPaste(text, () => { wc.paste?.(); });
    return { ok: true };
  }
  throw new Error(`Unknown browser input op: ${kind}`);
}

const inputQueues = new WeakMap(); // webContents -> tail promise: one input stream per guest, in call order
async function runBrowserInput(wc, op, onEvent) {
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page is not ready');
  const prev = inputQueues.get(wc) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const st = getState(wc);
    st.ups = 0; st.lastType = '';
    const res = await runBrowserInputNow(wc, op, onEvent);
    // What the page still has to handle (browser-act.js __tvSettle): releases it can
    // count, and whether the run ended on an event Chromium holds back until a frame.
    return { ...res, ups: st.ups, frame: !/Up$/.test(st.lastType) };
  });
  inputQueues.set(wc, run);
  return run;
}

// DeskDive-style instant stop at the input layer: flag + release held inputs
// NOW; the running batch checks the flag between ops and stops. Timestamped so
// an abort racing just ahead of a batch start doesn't kill the next batch.
function abortInput(wc) {
  if (!wc || wc.isDestroyed?.()) return;
  const st = getState(wc);
  st.abortAt = Date.now();
  releaseAll(wc).catch(() => {});
}

async function runBrowserInputNow(wc, op, onEvent) {
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page is not ready');
  const st = getState(wc);
  const runStartedAt = Date.now();
  st.runStartedAt = runStartedAt;
  st.activeCount++;
  // Keep native context-menu suppression briefly past the call (right-click context-menu fires asynchronously).
  st.suppressUntil = Math.max(st.suppressUntil, Date.now() + 250);
  try {
    if (op?.op === 'batch') {
      const ops = op.ops;
      if (!Array.isArray(ops) || ops.length < 1 || ops.length > 250) {
        throw new Error('batch ops must be an array of 1–250 operations');
      }
      const results = [];
      for (let i = 0; i < ops.length; i++) {
        if (st.abortAt > runStartedAt) throw new Error(`[batch:${i}] Aborted (actAbort/stop requested)`);
        const sub = ops[i];
        if (!sub || sub.op === 'batch') throw new Error(`Invalid or nested op at batch[${i}]`);
        try {
          results.push(await execSingleOp(wc, st, sub, zoomOf(wc), onEvent));
        } catch (err) {
          err.batchIndex = i;
          if (!/^\[batch:\d+\]/.test(String(err.message || ''))) err.message = `[batch:${i}] ${err.message}`;
          throw err;
        }
      }
      return { ok: true, count: results.length, zoom: zoomOf(wc), x: st.x, y: st.y, results };
    }
    const res = await execSingleOp(wc, st, op, zoomOf(wc), onEvent);
    return { ...res, zoom: zoomOf(wc) };
  } finally {
    st.activeCount = Math.max(0, st.activeCount - 1);
    st.suppressUntil = Math.max(st.suppressUntil, Date.now() + 80);
    // Blocked workflow: injected clicks/paste grab the guest's OS focus, which
    // would route the user's physical typing into the page. Hand focus back to
    // the host renderer after every op (the renderer's surface blur + refocus
    // is the stronger half for <webview> guests; this covers view guests).
    if (st.agentBlocked && !wc.isDestroyed?.()) {
      try {
        const host = wc.hostWebContents && !wc.hostWebContents.isDestroyed() ? wc.hostWebContents : null;
        if (host) host.focus();
        else BrowserWindow?.fromWebContents?.(wc)?.webContents?.focus?.();
      } catch {}
    }
  }
}

module.exports = { runBrowserInput, sharesAppZoom, releaseAll, abortInput, isAgentInputActive, isSyntheticDispatch, isAgentBlocked, setAgentBlocked, parseKeySpec, resolveKey };
