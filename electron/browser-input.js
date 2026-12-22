'use strict';
// Trusted Chromium mouse/keyboard input for embedded browser guests (<webview> and
// WebContentsView). Runs in the Electron main process so events arrive with
// isTrusted: true, CSS :hover/:active, setPointerCapture, Tab focus traversal,
// native editing, zoom-accurate coordinates, and cross-origin iframe targeting.

const { BrowserWindow } = require('electron');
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
    st = { x: 0, y: 0, moved: false, buttons: new Set(), mods: new Set(), keys: new Set(), activeCount: 0, suppressUntil: 0, agentBlocked: false, syntheticDepth: 0, abortAt: 0, ups: 0, lastType: '', foreign: null, foreignSent: [], frameSessions: null, frameHolds: 0 };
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
// Input is being sent right now (isAgentInputActive also covers a moment after it).
const isAgentInputRunning = wc => (guestStates.get(wc)?.activeCount || 0) > 0;
function isAgentBlocked(wc) {
  const st = wc && guestStates.get(wc);
  return !!(st && st.agentBlocked);
}

function setAgentBlocked(wc, blocked) {
  if (!wc || wc.isDestroyed?.()) return;
  const st = getState(wc);
  st.agentBlocked = !!blocked;
  keepPageFocused(wc, st.agentBlocked || !!st.focusHeld);
}

// A browser_run script needs the page to feel focused for as long as it plays, locked or not.
function holdPageFocus(wc, on) {
  if (!wc || wc.isDestroyed?.()) return;
  const st = getState(wc);
  st.focusHeld = !!on;
  keepPageFocused(wc, st.agentBlocked || st.focusHeld);
}

const abortedSince = (wc, time) => (guestStates.get(wc)?.abortAt || 0) > time;

// The keyboard stays with the user while the agent works, so the page really is unfocused: its menus would close
// and its fields blur after every agent click. Chromium's focus emulation lets the page believe it has the focus.
// It lasts as long as the debugger is attached, navigations included.
function keepPageFocused(wc, on) {
  const st = getState(wc), dbg = wc.debugger;
  if (!dbg || !!st.focusKept === on) return;
  st.focusKept = on;
  try {
    if (on && !dbg.isAttached()) dbg.attach('1.3');
    if (on) dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => { st.focusKept = false; });
    else if (dbg.isAttached()) dbg.detach();
  } catch { st.focusKept = false; } // the page works as before, without the emulation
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
  // Sent anyway, an unknown name presses nothing and still looks like a success.
  if (!main.text && !main.modName && !KNOWN_KEY.test(main.keyCode)) throw new Error(`Unknown key "${mainRaw}" (use names like Enter, ArrowLeft, Space, F2, or the character itself)`);
  if (main.modName && held.length) { mods.add(main.modName); main = held.pop(); } // "w+Shift" is "Shift+w"
  return { ...main, mods, held };
}

// `modifiers` may name ordinary keys as well (["Space"] for Space+drag): split the two kinds.
function splitHeld(list) {
  const mods = [], held = [];
  for (const item of Array.isArray(list) ? list : []) (normalizeMod(item) ? mods : held).push(item);
  return { mods, held: held.map(k => heldKey(k, 'modifiers')) };
}

const KNOWN_KEY = new RegExp(`^(${[...new Set(Object.values(SPECIAL_KEYS))].map(k => k.replace(/\W/g, '\\$&')).join('|')}|F\\d+|num(\\d|add|sub|mult|div|dec)|volume(up|down|mute)|media\\w+)$`, 'i');

function resolveKey(raw) {
  // KeyboardEvent.code names ("KeyZ", "Digit1") mean the key itself.
  const key = String(raw).replace(/^(?:Key([A-Z])|Digit(\d))$/, (_, letter, digit) => letter ? letter.toLowerCase() : digit);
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

// The page without query and hash: apps rewrite those while you draw or type, the layout stays.
function pageOf(wc) {
  try { return String(wc.getURL()).split(/[?#]/)[0]; } catch { return ''; }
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

// ── Frames from another site ──
// sendInputEvent only reaches the page's own process. A consent banner, card form or embedded login from another
// site runs in a process of its own: clicks and keys meant for it were lost without a trace, and insertText never
// returned. Such a frame gets its input through its own DevTools session instead, trusted just the same, and also
// while the pane is off screen (where Chromium's hit test no longer finds it).
function foreignFrames(wc) {
  try { const main = wc.mainFrame; return main.framesInSubtree.filter(f => f.processId !== main.processId); } catch { return []; }
}
// The foreign frame that has the page's focus, if one does. Asked of the page, frame by frame: Chromium's own
// focusedFrame is empty while the user is anywhere else in the app, and text sent to the page then crashes it.
async function foreignFocus(wc) {
  if (!foreignFrames(wc).length) return null;
  let frame = wc.mainFrame;
  try {
    for (let depth = 0; depth < 6; depth++) {
      let timer;
      const index = await Promise.race([frame.executeJavaScript(`(() => {
        let el = document.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
        return el && el.tagName === 'IFRAME' ? Array.prototype.indexOf.call(window, el.contentWindow) : -1;
      })()`), new Promise(resolve => { timer = setTimeout(resolve, 300, -1); })]).finally(() => clearTimeout(timer));
      if (!frame.frames[index]) break;
      frame = frame.frames[index];
    }
    return frame.processId !== wc.mainFrame.processId ? frame : null;
  } catch { return null; }
}
// The topmost frame of the process a frame runs in: the one with a session.
function processRoot(frame) {
  while (frame.parent && frame.parent.processId === frame.processId) frame = frame.parent;
  return frame;
}
// Goes down through the frames under a point. null = the page itself (or a frame that lives in its process).
async function foreignFrameAt(wc, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !foreignFrames(wc).length) return null;
  const ask = (frame, code) => { let timer; return Promise.race([frame.executeJavaScript(code), new Promise(resolve => { timer = setTimeout(resolve, 300, null); })]).finally(() => clearTimeout(timer)); };
  let frame = wc.mainFrame, root = null, dx = 0, dy = 0;
  try {
    for (let depth = 0; depth < 6; depth++) {
      const at = await ask(frame, `((x, y) => {
        let el = document.elementFromPoint(x, y);
        for (let n; el && el.shadowRoot && (n = el.shadowRoot.elementFromPoint(x, y)) && n !== el; ) el = n;
        if (!el || el.tagName !== 'IFRAME') return null;
        const r = el.getBoundingClientRect();
        return { index: Array.prototype.indexOf.call(window, el.contentWindow), x: r.left + el.clientLeft, y: r.top + el.clientTop };
      })(${x - dx}, ${y - dy})`);
      const child = at && frame.frames[at.index];
      if (!child) break;
      dx += at.x; dy += at.y;
      if (child.processId !== frame.processId) root = { frame: child, dx, dy };
      frame = child;
    }
  } catch { return null; }
  return root && root.frame.processId !== wc.mainFrame.processId ? { ...root, inner: frame } : null;
}
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] };
async function frameSession(wc, st, frame) {
  const dbg = wc.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  if (!st.frameSessions) {
    const sessions = st.frameSessions = new Map(); // session id -> the frame's key, once known
    const onMessage = (_e, method, params) => {
      if (method === 'Target.attachedToTarget') { sessions.set(params.sessionId, null); dbg.sendCommand('Target.setAutoAttach', AUTO_ATTACH, params.sessionId).catch(() => {}); }
      else if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
    };
    dbg.on('message', onMessage);
    dbg.once('detach', () => { dbg.off('message', onMessage); if (st.frameSessions === sessions) st.frameSessions = null; });
    await dbg.sendCommand('Target.setAutoAttach', AUTO_ATTACH);
  }
  const key = `${frame.processId}:${frame.routingId}`;
  // A session doesn't say which frame it is: leave a mark in the frame and see which session finds it.
  const mark = 'tv' + Math.random().toString(36).slice(2);
  let marked = false;
  for (const end = Date.now() + 3000; Date.now() < end && st.frameSessions; await sleep(10)) {
    for (const [id, known] of st.frameSessions) if (known === key) return id;
    if (!marked) { await frame.executeJavaScript(`window.__tvFrameMark=${JSON.stringify(mark)};0`); marked = true; }
    for (const [id, known] of [...st.frameSessions]) {
      if (known) continue;
      const res = await dbg.sendCommand('Runtime.evaluate', { expression: 'window.__tvFrameMark', returnByValue: true }, id).catch(() => null);
      if (res?.result?.value === mark) { st.frameSessions.set(id, key); frame.executeJavaScript('delete window.__tvFrameMark;0').catch(() => {}); return id; }
    }
  }
  return null;
}
// Chromium drops input to a cross-site frame that appeared or moved in the last half second (against clickjacking),
// and still reports it as sent. Nudge the pointer until the frame says it feels it, then do the real thing.
async function frameFeels(wc, route, x, y) {
  let felt = false;
  const listening = route.inner.executeJavaScript(`new Promise(resolve => {
    const end = v => { removeEventListener('pointermove', on, true); clearTimeout(timer); resolve(v); }, on = () => end(true), timer = setTimeout(end, 4000, false);
    addEventListener('pointermove', on, true);
  })`).catch(() => false).then(v => { felt = v === true; return 'over'; });
  for (let over = ''; !over; over = await Promise.race([listening, sleep(12)])) {
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - route.dx, y: y - route.dy }, route.session).catch(() => {});
  }
  return felt;
}
// Where the next events of this op go. Keys follow the focus, pointer events what is under the point.
async function routeOp(wc, st, op) {
  const kind = op.op;
  let route = null;
  if (['press', 'keyDown', 'keyUp', 'type', 'paste'].includes(kind)) {
    const focus = await foreignFocus(wc);
    if (focus) route = { frame: processRoot(focus), dx: 0, dy: 0 };
  } else if (['move', 'click', 'mouseDown', 'drag', 'wheel'].includes(kind)) {
    if (st.buttons.size) return; // a held button keeps its frame
    const p = kind === 'drag' ? (op.points?.[0] || { x: op.fromX, y: op.fromY }) : op;
    const x = Number.isFinite(p.x) ? p.x : st.x, y = Number.isFinite(p.y) ? p.y : st.y;
    route = await foreignFrameAt(wc, x, y);
    if (route) route.at = { x, y };
  } else return;
  st.foreign = null;
  if (!route) return;
  // Better an error than input that goes nowhere and reads as done.
  try { route.session = await frameSession(wc, st, route.frame); } catch {}
  if (!route.session || (route.at && !await frameFeels(wc, route, route.at.x, route.at.y))) throw new Error('The frame under this point takes no input yet (it may still be loading); wait a moment and retry');
  st.foreign = route;
}
const CDP_KEYS = { Return: ['Enter', 'Enter', 13], Escape: ['Escape', 'Escape', 27], Tab: ['Tab', 'Tab', 9], Backspace: ['Backspace', 'Backspace', 8],
  Delete: ['Delete', 'Delete', 46], Insert: ['Insert', 'Insert', 45], Space: [' ', 'Space', 32], Up: ['ArrowUp', 'ArrowUp', 38], Down: ['ArrowDown', 'ArrowDown', 40],
  Left: ['ArrowLeft', 'ArrowLeft', 37], Right: ['ArrowRight', 'ArrowRight', 39], Home: ['Home', 'Home', 36], End: ['End', 'End', 35],
  PageUp: ['PageUp', 'PageUp', 33], PageDown: ['PageDown', 'PageDown', 34], Control: ['Control', 'ControlLeft', 17], Shift: ['Shift', 'ShiftLeft', 16],
  Alt: ['Alt', 'AltLeft', 18], Meta: ['Meta', 'MetaLeft', 91] };
const CDP_PUNCT = { '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220],
  ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192] };
const SHIFTED = Object.fromEntries(Object.entries(SHIFT_BASE).map(([ch, base]) => [base, ch]));
// The sendInputEvent shape as a DevTools command. DevTools takes CSS pixels: the page zoom comes off again.
function cdpEvent(e, zoom, { dx, dy }) {
  const has = m => (e.modifiers || []).includes(m);
  const modifiers = (has('alt') ? 1 : 0) | (has('control') ? 2 : 0) | (has('meta') ? 4 : 0) | (has('shift') ? 8 : 0);
  if (/^mouse/.test(e.type)) {
    const buttons = (has('leftButtonDown') ? 1 : 0) | (has('rightButtonDown') ? 2 : 0) | (has('middleButtonDown') ? 4 : 0);
    const held = buttons & 1 ? 'left' : buttons & 2 ? 'right' : buttons & 4 ? 'middle' : 'none';
    return ['Input.dispatchMouseEvent', { x: e.x / zoom - dx, y: e.y / zoom - dy, modifiers, buttons, ...(
      e.type === 'mouseWheel' ? { type: 'mouseWheel', deltaX: -e.deltaX, deltaY: -e.deltaY }
        : e.type === 'mouseMove' ? { type: 'mouseMoved', button: held }
          : { type: e.type === 'mouseDown' ? 'mousePressed' : 'mouseReleased', button: e.button, clickCount: e.clickCount }) }];
  }
  if (e.type === 'char') return ['Input.dispatchKeyEvent', { type: 'char', modifiers, text: e.keyCode === 'Return' ? '\r' : has('shift') ? SHIFTED[e.keyCode] || e.keyCode.toUpperCase() : e.keyCode }];
  const k = e.keyCode, shift = has('shift');
  const [key, code, vk] = CDP_KEYS[k] || (/^[a-z]$/i.test(k) ? [shift ? k.toUpperCase() : k.toLowerCase(), 'Key' + k.toUpperCase(), k.toUpperCase().charCodeAt(0)]
    : /^\d$/.test(k) ? [shift ? SHIFTED[k] : k, 'Digit' + k, k.charCodeAt(0)] : /^F\d+$/.test(k) ? [k, k, 111 + Number(k.slice(1))]
      : CDP_PUNCT[k] ? [shift ? SHIFTED[k] : k, ...CDP_PUNCT[k]] : [k, '', 0]);
  return ['Input.dispatchKeyEvent', { type: e.type === 'keyDown' ? 'rawKeyDown' : 'keyUp', modifiers, key, code, windowsVirtualKeyCode: vk, ...(has('isAutoRepeat') ? { autoRepeat: true } : {}) }];
}
async function insertText(wc, text) {
  const st = getState(wc);
  if (st.foreign) return wc.debugger.sendCommand('Input.insertText', { text }, st.foreign.session);
  return wc.insertText(text);
}

async function inspectActiveField(wc, selectAll = false) {
  if (typeof wc.executeJavaScript !== 'function') return { password: false, selected: false };
  try {
    return await (await foreignFocus(wc) || wc).executeJavaScript(`(() => {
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

// Paste as the page sees it: a paste event carrying the text, then the text itself unless the page handled the
// event. wc.paste() would need the guest to hold the keyboard focus; without it, it pastes into whatever the user
// has focused in TerminalVibe, and it goes through the user's clipboard.
async function pasteText(wc, text) {
  const handled = await (await foreignFocus(wc) || wc).executeJavaScript(`(() => {
    let el = document.activeElement;
    for (let next; (next = el?.shadowRoot?.activeElement || (el?.tagName === 'IFRAME' && el.contentDocument?.activeElement)); ) el = next;
    if (!el) return false;
    const win = el.ownerDocument.defaultView, data = new win.DataTransfer();
    data.setData('text/plain', ${JSON.stringify(text)});
    return !el.dispatchEvent(new win.ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: data }));
  })()`);
  if (!handled && text) await insertText(wc, text);
}

function send(wc, event) {
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page was closed during input');
  const st = getState(wc);
  if (st.foreign) {
    // In order, and answered once the frame has handled it (so nothing is left for the page to settle).
    const [method, params] = cdpEvent(event, zoomOf(wc), st.foreign);
    st.foreignSent.push(wc.debugger.sendCommand(method, params, st.foreign.session).catch(() => {}));
    return;
  }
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
    await insertText(wc, spec.text);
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

// Chromium drops a page nobody sees to about 5 frames a second, so a stroke would reach it as two or
// three moves. It doesn't do that to a page whose frames are being captured: capture during the stroke.
function holdFrames(wc, on) {
  if (wc.isDestroyed?.()) return;
  const st = getState(wc), was = st.frameHolds;
  st.frameHolds = Math.max(0, was + (on ? 1 : -1));
  try {
    if (!was && st.frameHolds) wc.beginFrameSubscription(false, () => {});
    else if (was && !st.frameHolds) wc.endFrameSubscription();
  } catch {}
}
async function withFrames(wc, fn) {
  holdFrames(wc, true);
  try { return await fn(); } finally { holdFrames(wc, false); }
}

async function execSingleOp(wc, st, op, z, onEvent) {
  await routeOp(wc, st, op || {});
  try { return await execRoutedOp(wc, st, op, z, onEvent); }
  finally { if (st.foreignSent.length) await Promise.race([Promise.all(st.foreignSent.splice(0)), sleep(1000)]); }
}

async function execRoutedOp(wc, st, op, z, onEvent) {
  if (op.op === 'drag' && op.unseen) return withFrames(wc, () => execRoutedOp(wc, st, { ...op, unseen: false }, z, onEvent));
  const kind = op?.op;
  if (Array.isArray(op?.modifiers) && !['press', 'keyDown', 'keyUp'].includes(kind)) {
    const { mods, held } = splitHeld(op.modifiers);
    if (held.length) return withTempMods(wc, st, normalizeMods(mods), () => withHeldKeys(wc, st, held, () => execRoutedOp(wc, st, { ...op, modifiers: undefined }, z, onEvent)));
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
    if (!op.preChecked || st.foreign || (clear && !preSelected)) {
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
        await insertText(wc, text);
      }
    }
    if (op.submit) {
      await sendSingleKey(wc, st, resolveKey('Enter'), 0);
    }
    return { ok: true, usedInputRouter: clear && (!preSelected || text.length === 0 || delayMs > 0) || delayMs > 0 || !!op.submit };
  }
  if (kind === 'paste') {
    if ((!op.preChecked || st.foreign) && (await inspectActiveField(wc, false)).password) {
      throw new Error('Refusing to paste into a password field; the user enters credentials themselves');
    }
    if (emit) emit({ kind: 'type', action: 'paste', x: op.x, y: op.y, zoom: z, label: op.label });
    const text = String(op.text ?? '');
    await pasteText(wc, text);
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
// Page code that loops without ever awaiting freezes the page for good: nothing answers, not even a stop request.
// Ends it and says so. A page that still answers within `ms` is left alone.
// ponytail: needs the debugger attached before the freeze (it is while the agent has the page); attaching later hangs too.
async function unfreeze(wc, ms = 1500) {
  if (!wc || wc.isDestroyed?.() || !wc.debugger?.isAttached?.()) return false;
  const within = (p, t) => { let timer; return Promise.race([p.then(() => true, () => true), new Promise(r => { timer = setTimeout(r, t, false); })]).finally(() => clearTimeout(timer)); };
  if (await within(wc.executeJavaScript('0'), ms)) return false;
  if (wc.isDestroyed?.() || !wc.debugger.isAttached()) return false;
  return within(wc.debugger.sendCommand('Runtime.terminateExecution'), 2000);
}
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
      const page0 = pageOf(wc), zoom0 = zoomOf(wc);
      for (let i = 0; i < ops.length; i++) {
        if (st.abortAt > runStartedAt) throw new Error(`[batch:${i}] Aborted (actAbort/stop requested)`);
        const sub = ops[i];
        if (!sub || sub.op === 'batch') throw new Error(`Invalid or nested op at batch[${i}]`);
        // Its points were measured on the page the batch started on; a held button may still be let go.
        if (i && /^(click|mouseDown|move|drag|wheel)$/.test(sub.op) && [sub.x, sub.fromX, sub.points].some(v => v !== undefined)) {
          const changed = pageOf(wc) !== page0 ? 'URL' : zoomOf(wc) !== zoom0 ? 'zoom' : '';
          if (changed) throw Object.assign(new Error(`[batch:${i}] Page ${changed} changed during the batch: read the page again before the next step`), { batchIndex: i });
        }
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
    // Blocked workflow: injected clicks grab focus for the guest. A <webview>'s
    // host page takes it back itself (app.js setupAgentFocusShield); focusing it
    // from here would also raise the app's window over whatever the user is in.
    // A view guest has no such host element, so it still gets it here.
    if (st.agentBlocked && !wc.isDestroyed?.() && !wc.hostWebContents) {
      try { BrowserWindow?.fromWebContents?.(wc)?.webContents?.focus?.(); } catch {}
    }
  }
}

module.exports = { unfreeze, runBrowserInput, sharesAppZoom, releaseAll, abortInput, holdPageFocus, holdFrames, abortedSince, isAgentInputActive, isAgentInputRunning, isSyntheticDispatch, isAgentBlocked, setAgentBlocked, parseKeySpec, resolveKey };
