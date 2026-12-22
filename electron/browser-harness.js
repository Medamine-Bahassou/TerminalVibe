// browser-harness driver for TerminalVibe's embedded browser. Opt-in: TERMINALVIBE_BROWSER_HARNESS=on.
// It has no agent cursor, page lock or takeover, and stalls on pages that are off screen; the built-in driver is the default.
//
// The right-pane page (and standalone browser tabs) stay owned by the app — the renderer
// creates and closes their <webview>s, because Electron has no Target.createTarget — but
// every action ON the page goes through upstream browser-harness over CDP instead of the
// app's own input/snapshot pipeline: a persistent `browser-harness-mcp` stdio server
// (browser-use/browser-harness) attached to this instance's loopback CDP endpoint
// (BU_CDP_URL), switching to the pane's guest target before each tool call.
// delegate-mcp keeps the existing browser_* tool surface; this bridge is the backend.
// Anything the harness cannot do (browser_run's in-page runner, tab closing, uploads,
// canvas comments/zoom, logs/frames) or any pre-dispatch failure falls back to the
// legacy renderer driver, so a machine without uv/network keeps working.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

class HarnessUnsupported extends Error {
  constructor(message) { super(message); this.name = 'HarnessUnsupported'; this.preDispatch = true; }
}
const unsupported = message => new HarnessUnsupported(message);
const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

// ── Guest function sources (self-contained, serialized into the page like app.js does) ──
function loadGuestSources() {
  const load = rel => {
    try { const fn = require(rel); if (typeof fn === 'function') return fn.toString(); } catch {}
    try { return fs.readFileSync(path.join(__dirname, '..', rel.replace(/^\.\.\//, '')), 'utf8'); } catch { return null; }
  };
  // The files are IIFEs assigning module.exports; extracting just the function source via
  // require().toString() is what app.js/main.js already ship to guests.
  const snap = load('../browser-snapshot.js');
  const act = load('../browser-act.js');
  return { snapSrc: snap ? `window.__tvHarnessSnap??=${snap}` : null, actSrc: act ? `window.__tvHarnessAct??=${act}` : null };
}

// ── Key / modifier mapping (agent key strings -> harness press_key + CDP bitfields) ──
const MOD_BITS = { alt: 1, option: 1, opt: 1, ctrl: 2, control: 2, ctl: 2, shift: 8, meta: 4, cmd: 4, command: 4, super: 4, win: 4, os: 4 };
const MOD_ALIASES = new Set([...Object.keys(MOD_BITS), 'mod', 'cmdorctrl', 'commandorcontrol']);
const isModifierName = name => MOD_ALIASES.has(String(name).trim().toLowerCase());
function modifierBitfield(mods = []) {
  let bits = 0;
  for (const raw of mods || []) {
    const m = String(raw).trim().toLowerCase();
    if (m === 'mod' || m === 'cmdorctrl' || m === 'commandorcontrol') bits |= process.platform === 'darwin' ? 4 : 2;
    else if (MOD_BITS[m]) bits |= MOD_BITS[m];
  }
  return bits;
}
function parseKeyChord(key) {
  const parts = String(key).split('+');
  // "Ctrl++" is Ctrl with the '+' key: a trailing empty part means the '+' key itself.
  if (parts.length > 1 && parts[parts.length - 1] === '') parts[parts.length - 1] = '+';
  const modifiers = [], keys = [];
  for (const part of parts) {
    const name = part.trim();
    if (!name) continue;
    if (isModifierName(name)) modifiers.push(name); else keys.push(name);
  }
  return { modifiers, keys };
}
const KEY_ALIASES = {
  return: 'Enter', esc: 'Escape', escape: 'Escape', space: ' ', spacebar: ' ', tab: 'Tab',
  del: 'Delete', delete: 'Delete', bksp: 'Backspace', backspace: 'Backspace',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
  pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End',
};
function normalizePressKey(key) {
  const alias = KEY_ALIASES[String(key).trim().toLowerCase()];
  return alias !== undefined ? alias : String(key).trim();
}
// Minimal physical-key table for raw CDP key events (keyDown/keyUp, held ordinary keys).
const KEY_EVENTS = {
  Enter: ['Enter', 13], Escape: ['Escape', 27], Tab: ['Tab', 9], Backspace: ['Backspace', 8],
  Delete: ['Delete', 46], ' ': ['Space', 32],
  ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39],
  Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34],
};
function keyEventParams(key, type, modifiers = 0) {
  const name = normalizePressKey(key);
  let code = '', vk = 0;
  if (KEY_EVENTS[name]) [code, vk] = KEY_EVENTS[name];
  else if (/^[a-zA-Z]$/.test(name)) { code = 'Key' + name.toUpperCase(); vk = name.toUpperCase().charCodeAt(0); }
  else if (/^[0-9]$/.test(name)) { code = 'Digit' + name; vk = name.charCodeAt(0); }
  else if (/^F([1-9]|1\d|2[0-4])$/i.test(name)) { code = name.toUpperCase(); vk = 111 + Number(name.slice(1)); }
  else code = name;
  const printable = name.length === 1 && !modifiers;
  return { type, key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, ...(type === 'keyDown' && printable ? { text: name } : {}) };
}

// ── Screenshot helpers ──
function imageSize(buf, mimeType) {
  try {
    if (mimeType === 'image/png' && buf.length > 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mimeType === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return null;
}
function fnvHash(buf) {
  // Same FNV-1a pair as main.js browser:capture, so sinceHash works across drivers.
  let h1 = 0x811c9dc5, h2 = (0x01000193 ^ buf.length) >>> 0;
  for (let i = 0; i < buf.length; i++) { const b = buf[i]; h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ (b + 1), 0x85ebca6b) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

// ── Minimal MCP stdio client for the upstream browser-harness-mcp server ──
class HarnessMcpClient {
  constructor(cmd, env) {
    this.file = cmd.file; this.args = cmd.args || []; this.env = env;
    this.seq = 0; this.pending = new Map(); this.buf = ''; this.dead = null; this.child = null;
  }
  start() {
    if (this.child) return;
    const child = spawn(this.file, this.args, { env: this.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8').on('data', chunk => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim(); this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        const wait = this.pending.get(msg.id);
        if (wait) { this.pending.delete(msg.id); clearTimeout(wait.timer); if (msg.error) wait.reject(new Error(msg.error.message || errnoText(msg.error))); else wait.resolve(msg.result); }
      }
    });
    const fail = err => {
      if (this.dead) return;
      this.dead = err instanceof Error ? err : new Error(String(err));
      this.dead.preDispatch = true;
      for (const wait of this.pending.values()) { clearTimeout(wait.timer); wait.reject(this.dead); }
      this.pending.clear();
    };
    child.on('error', fail);
    child.on('exit', (code, signal) => fail(new Error(`browser-harness-mcp exited (${signal || 'code ' + code})`)));
  }
  request(method, params, timeoutMs = 30000) {
    if (this.dead) return Promise.reject(this.dead);
    this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); const e = new Error(`browser-harness ${method} timed out`); e.preDispatch = false; reject(e); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }
      catch (err) { this.pending.delete(id); clearTimeout(timer); err.preDispatch = true; reject(err); }
    });
  }
  notify(method, params) { try { this.child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); } catch {} }
  async init(timeoutMs = 120000) {
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'terminalvibe', version: '1.0.0' } }, timeoutMs);
    this.notify('notifications/initialized', {});
  }
  async tool(name, args = {}, timeoutMs = 30000) {
    const res = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    const content = Array.isArray(res?.content) ? res.content : [];
    const textPart = content.find(c => c.type === 'text');
    const text = textPart?.text || '';
    if (res?.isError) { const e = new Error(text || `${name} failed`); e.preDispatch = false; throw e; }
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    return data;
  }
  stop() { try { this.child?.kill('SIGTERM'); } catch {} this.child = null; }
}
const errnoText = e => (e && (e.code || e.message)) || 'browser-harness error';

// ── Bridge ──
const ACTION_ALIASES = {
  left_click: { action: 'click', button: 'left' }, right_click: { action: 'click', button: 'right' },
  middle_click: { action: 'click', button: 'middle' }, double_click: { action: 'dblclick', button: 'left' },
  mouse_move: { action: 'move' }, key: { action: 'press' }, hotkey: { action: 'press' }, done: { action: 'release' },
};
const SUPPORTED_ACTIONS = new Set(['click', 'dblclick', 'type', 'paste', 'select', 'check', 'scroll', 'wheel', 'hover', 'move',
  'mouseDown', 'mouseUp', 'press', 'keyDown', 'keyUp', 'back', 'forward', 'reload', 'wait', 'waitFor', 'drag', 'release', 'inspect']);
const hasAnyTarget = obj => !!(obj && typeof obj === 'object' && !Array.isArray(obj) &&
  (obj.ref !== undefined || obj.selector !== undefined || obj.text !== undefined || obj.label !== undefined || obj.role !== undefined || (Number.isFinite(obj.x) && Number.isFinite(obj.y))));
const isElementTarget = target => !!(target && (target.ref || target.selector || target.text || target.label || target.role));

function createBrowserHarnessBridge({ legacyCall, getCdpPort, getInstancePid, getDataDir, env = process.env }) {
  const { snapSrc, actSrc } = loadGuestSources();
  let client = null, starting = null, failedUntil = 0, currentTarget = null;
  let queue = Promise.resolve();

  const available = () => env.TERMINALVIBE_BROWSER_HARNESS === 'on' && !!getCdpPort();
  function candidates() {
    const raw = env.TERMINALVIBE_BROWSER_HARNESS_CMD;
    if (raw) {
      try { const c = JSON.parse(raw); if (c?.file) return [{ file: c.file, args: c.args || [] }]; } catch {}
      return [{ file: raw, args: [] }];
    }
    return [
      { file: 'browser-harness-mcp', args: [] },
      { file: 'uvx', args: ['--from', 'browser-harness[mcp]', 'browser-harness-mcp'] },
      { file: 'uv', args: ['tool', 'run', '--from', 'browser-harness[mcp]', 'browser-harness-mcp'] },
    ];
  }
  function upstreamEnv(port) {
    const out = { ...env };
    for (const k of ['ELECTRON_RUN_AS_NODE', 'TERMINALVIBE_DELEGATE_LAUNCH', 'TERMINALVIBE_DELEGATE_ACCESS', 'TERMINALVIBE_DELEGATE_ACCESS_FILE', 'TERMINALVIBE_DELEGATE_CWD']) delete out[k];
    const pid = getInstancePid?.();
    return { ...out, BU_CDP_URL: `http://127.0.0.1:${port}`, BU_NAME: env.BU_NAME || `terminalvibe${pid ? '-' + pid : ''}`,
      BH_OWNER: env.BH_OWNER || 'terminalvibe', BH_TAB_MARKER: '0', BROWSER_USE_OFFLINE: env.BROWSER_USE_OFFLINE || '1',
      BH_HOME: env.BH_HOME || path.join(getDataDir(), 'browser-harness'), BH_IDLE_TIMEOUT: env.BH_IDLE_TIMEOUT || '120' };
  }
  async function ensureClient() {
    if (client && !client.dead) return client;
    if (Date.now() < failedUntil) throw unsupported('browser-harness is unavailable right now (recent start failure; the built-in driver is in use)');
    if (starting) return starting;
    starting = (async () => {
      const port = getCdpPort();
      if (!port) throw unsupported('no loopback CDP port on this TerminalVibe instance');
      let lastErr = null;
      for (const cmd of candidates()) {
        const c = new HarnessMcpClient(cmd, upstreamEnv(port));
        try { await c.init(); client = c; currentTarget = null; return c; }
        catch (err) { lastErr = err; c.stop(); }
      }
      failedUntil = Date.now() + 60000;
      if (lastErr && lastErr.preDispatch === undefined) lastErr.preDispatch = true;
      throw lastErr || unsupported('browser-harness could not start');
    })();
    try { return await starting; } finally { starting = null; }
  }
  const tool = async (name, args = {}, timeoutMs = 30000) => (await ensureClient()).tool(name, args, timeoutMs);
  const js = async (expression, timeoutMs = 30000) => tool('browser_js', { expression }, timeoutMs);
  const cdp = async (method, params = {}, timeoutMs = 30000) => (await tool('browser_cdp', { method, params }, timeoutMs)) || {};
  const pageInfo = async () => (await tool('browser_page_info', {}, 15000)) || {};

  async function resolveTab(args) {
    // legacyCall = delegate-mcp's raw renderer RPC; browserTarget is app-owned (no page creation).
    const t = await legacyCall('browserTarget', { paneId: args.paneId, ...(args.tabId ? { tabId: args.tabId } : {}) });
    if (!t?.targetId) throw unsupported('no CDP target for this pane');
    return t;
  }
  async function driveTab(args, tab) {
    tab = tab || await resolveTab(args);
    if (currentTarget !== tab.targetId) {
      await tool('browser_switch_tab', { target: tab.targetId }, 30000);
      currentTarget = tab.targetId;
    }
    return tab;
  }
  const metaOf = tab => ({ paneId: tab.paneId, type: tab.type, ...(tab.via ? { via: tab.via } : {}), ...(tab.tabId ? { tabId: tab.tabId } : {}), driver: 'browser-harness' });

  // The cached-guest-function call: installs the function on first use in this document,
  // then calls the cached copy (navigations reset window, so the check is per-document).
  // `src` is `window.<name>??=<function source>`; only the function part is embedded.
  async function guestCall(name, src, params, timeoutMs = 30000) {
    if (!src) throw unsupported('guest function unavailable');
    const fnSrc = src.slice(src.indexOf('??=') + 3);
    return js(`(async()=>{const g=(window.${name}??=${fnSrc});return g(document,${JSON.stringify(params)});})()`, timeoutMs);
  }

  async function snapshot(tab, rawOptions = {}) {
    if (!snapSrc) throw unsupported('snapshot source unavailable');
    const o = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const options = {};
    for (const k of ['selector', 'maxChars', 'offset', 'full', 'noText', 'noRects', 'shadow', 'viewportOnly', 'maxLinks', 'maxControls'])
      if (o[k] !== undefined) options[k] = o[k];
    const snap = await guestCall('__tvHarnessSnap', snapSrc, options);
    if (!snap || typeof snap !== 'object') throw new Error('Browser snapshot returned no result');
    if (snap.__tvError) throw new Error(snap.__tvError);
    return { ...metaOf(tab), accessible: true, ...snap };
  }

  async function readOp(args, tab) {
    if (args.logs === true) throw unsupported('browser_read logs use the built-in driver');
    return snapshot(tab, args);
  }

  async function screenshotOp(args, tab) {
    if (args.grid !== undefined || args.maxBytes !== undefined) throw unsupported('grid/maxBytes screenshots use the built-in driver');
    const format = args.format === 'png' ? 'png' : 'jpeg';
    const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
    const info = await pageInfo();
    const vw = Number(info.w) || 0, vh = Number(info.h) || 0;
    if (!vw || !vh) throw new Error('Browser page has no viewport yet');
    let dpr = 1;
    try { dpr = Number(await js('window.devicePixelRatio||1', 10000)) || 1; } catch {}
    const rect = args.rect && Number.isFinite(args.rect.width) && Number.isFinite(args.rect.height)
      ? { x: Math.max(0, args.rect.x || 0), y: Math.max(0, args.rect.y || 0), width: Math.max(1, args.rect.width), height: Math.max(1, args.rect.height) } : null;
    const cssW = rect ? rect.width : vw, cssH = rect ? rect.height : vh;
    const maxWidth = Number.isFinite(args.maxWidth) ? args.maxWidth : (rect ? Math.min(2560, cssW * dpr) : Math.min(1440, cssW));
    const scale = Math.max(0.05, Math.min(3, maxWidth / cssW));
    const shot = await cdp('Page.captureScreenshot', {
      format, quality: format === 'jpeg' ? Math.max(10, Math.min(100, Number(args.quality) || 65)) : undefined,
      ...(rect ? { clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale } } : { clip: { x: 0, y: 0, width: cssW, height: cssH, scale } }),
      captureBeyondViewport: false,
    }, 45000);
    if (!shot?.data) throw new Error('Browser screenshot returned no image');
    const buf = Buffer.from(shot.data, 'base64');
    const size = imageSize(buf, mimeType) || { width: Math.round(cssW * scale), height: Math.round(cssH * scale) };
    const hash = fnvHash(buf);
    const viewport = { w: vw, h: vh };
    const meta = { mimeType, width: size.width, height: size.height, viewport, zoom: 1, scale, ...(dpr !== 1 ? { dpr } : {}),
      ...(rect ? { clipped: true, rect } : {}), hash,
      coords: { viewport, image: { w: size.width, h: size.height }, scale, zoom: 1, ...(dpr !== 1 ? { dpr } : {}), ...(rect ? { rect } : {}), hash } };
    if (args.sinceHash && args.sinceHash === hash) return { ...metaOf(tab), url: info.url || tab.url || '', ...meta, unchanged: true };
    return { ...metaOf(tab), url: info.url || tab.url || '', data: shot.data, ...meta };
  }

  async function withFeedback(args, tab, result, readOpts, shotOpts) {
    const out = { ...result };
    const snapP = readOpts ? snapshot(tab, readOpts === true ? { maxChars: 4000 } : readOpts).catch(e => ({ __error: e.message })) : null;
    const shotP = shotOpts ? screenshotOp(shotOpts === true ? {} : shotOpts, tab).catch(e => ({ __error: e.message })) : null;
    const [snap, shot] = await Promise.all([snapP, shotP]);
    if (snap && !snap.__error) out.snapshot = snap;
    if (snap?.__error) out.snapshotError = snap.__error;
    if (shot && !shot.__error) out.screenshot = shot;
    if (shot?.__error) out.screenshotError = shot.__error;
    return out;
  }

  async function waitForLoad(tab, wait, timeoutMs) {
    if (wait === false || wait === undefined) return null;
    const secs = Math.max(1, Math.min(60, (Number(timeoutMs) || 15000) / 1000));
    const ok = await tool('browser_wait_for_load', { timeout: secs }, (secs + 15) * 1000).catch(() => null);
    return { loaded: ok === true };
  }

  async function navigateOp(method, args) {
    const readOpts = args.read === true ? { maxChars: 4000 } : (args.read || null);
    const shotOpts = args.screenshot === true ? {} : (args.screenshot || null);
    if (args.action) {
      const tab = await driveTab(args);
      if (args.action === 'reload') await cdp('Page.reload', {}, 30000);
      else if (args.action === 'stop') await cdp('Page.stopLoading', {}, 15000);
      else if (args.action === 'back') await js('history.back()', 15000);
      else if (args.action === 'forward') await js('history.forward()', 15000);
      else throw new Error(`navigate action must be "back", "forward", "reload", or "stop"`);
      const nav = await waitForLoad(tab, args.wait === undefined ? true : args.wait, args.timeoutMs);
      const info = await pageInfo().catch(() => ({}));
      return withFeedback(args, tab, { ...metaOf(tab), action: args.action, navigated: true, ...(nav || {}), url: info.url || tab.url || '' }, readOpts, shotOpts);
    }
    if (!args.url || !/^https?:\/\//i.test(args.url)) throw new Error('Browser url must be an absolute http(s) URL');
    let tab = null;
    if (args.newTab !== true) {
      try { tab = await resolveTab(args); } catch { tab = null; }
    }
    if (!tab) {
      // No page yet (or a fresh tab asked): the app creates the embedded tab at the URL;
      // the harness takes over from here. Legacy validation/errors (bad tabId, bad url) surface here.
      const { read, screenshot, wait, ...openArgs } = args;
      const opened = await legacyCall('navigate', { ...openArgs, wait: false });
      tab = await resolveTab({ paneId: args.paneId, tabId: opened?.tabId || args.tabId });
      await driveTab(args, tab);
      const info = await pageInfo().catch(() => ({}));
      const nav = await waitForLoad(tab, args.wait, args.timeoutMs);
      return withFeedback(args, tab, { ...metaOf(tab), ...(opened?.tabId ? { tabId: opened.tabId } : {}), navigated: true, ...(nav || {}),
        url: info.url || opened?.url || args.url }, readOpts, shotOpts);
    }
    await driveTab(args, tab);
    await tool('browser_goto', { url: args.url }, 45000);
    const nav = await waitForLoad(tab, args.wait, args.timeoutMs);
    const info = await pageInfo().catch(() => ({}));
    return withFeedback(args, tab, { ...metaOf(tab), navigated: true, ...(nav || {}), url: info.url || args.url }, readOpts, shotOpts);
  }

  // ── act ──
  function normalizeStep(raw) {
    const s = { ...(raw || {}) };
    let action = s.action;
    const alias = ACTION_ALIASES[action];
    if (alias) { action = alias.action; if (alias.button === undefined && s.button === undefined) s.button = alias.button; }
    if (Array.isArray(s.keys) && s.keys.length) s.key = s.keys.join('+');
    if ((!s.target || typeof s.target !== 'object' || Array.isArray(s.target)) && Number.isFinite(s.x) && Number.isFinite(s.y)) s.target = { x: s.x, y: s.y };
    const target = (s.target && typeof s.target === 'object' && !Array.isArray(s.target)) ? s.target : {};
    return { s, action, target, hasTarget: hasAnyTarget(target) };
  }
  function guestParamsFor(step, extra = {}) {
    const { s, action, target, hasTarget } = step;
    const clearFlag = s.clear !== undefined ? s.clear === true : hasTarget;
    return { action,
      ...(hasTarget ? { target } : {}),
      ...(s.button !== undefined ? { button: String(s.button).toLowerCase() } : {}),
      ...(s.clickCount !== undefined ? { clickCount: s.clickCount } : {}),
      ...(s.holdMs !== undefined ? { holdMs: s.holdMs } : {}),
      ...(s.modifiers !== undefined ? { modifiers: s.modifiers } : {}),
      ...(action === 'type' ? { text: s.text, clear: clearFlag, submit: s.submit === true, delayMs: s.delayMs } : {}),
      ...(action === 'paste' ? { text: s.text } : {}),
      ...(action === 'select' ? { value: s.value, label: s.label, text: s.text, index: s.index } : {}),
      ...(action === 'check' ? { checked: s.checked !== false } : {}),
      ...(['press', 'keyDown', 'keyUp'].includes(action) ? { key: s.key, repeat: s.repeat, holdMs: s.holdMs } : {}),
      ...(['scroll', 'wheel'].includes(action) ? { dy: s.dy, dx: s.dx, smooth: s.smooth === true, steps: s.ticks ?? s.steps } : {}),
      ...(['move', 'hover'].includes(action) ? { segments: s.segments, durationMs: s.durationMs } : {}),
      ...(action === 'waitFor' ? { gone: s.gone === true, enabled: s.enabled === true, urlContains: s.urlContains, timeoutMs: s.timeoutMs } : {}),
      ...(action === 'drag' ? { to: s.to, points: s.points, segments: s.segments, durationMs: s.durationMs, html5: s.html5 } : {}),
      ...extra };
  }
  const prepOf = (step, extra) => guestCall('__tvHarnessAct', actSrc, { ...guestParamsFor(step), phase: 'prepare', ...extra }, 30000);

  async function dispatchKeyEvent(key, type, modifiers = 0) {
    await cdp('Input.dispatchKeyEvent', keyEventParams(key, type, modifiers), 15000);
  }
  async function withHeldOrdinaryKeys(modifiers, fn) {
    const ordinary = (modifiers || []).filter(m => !isModifierName(m));
    const bits = modifierBitfield(modifiers);
    for (const k of ordinary) await dispatchKeyEvent(k, 'keyDown', bits).catch(() => {});
    try { return await fn(bits); }
    finally { for (const k of ordinary) await dispatchKeyEvent(k, 'keyUp', bits).catch(() => {}); }
  }

  async function runStep(step, tab, state) {
    const { s, action, target, hasTarget } = step;
    const optional = s.optional === true;
    const fail = (reason, extra = {}) => ({ action, acted: false, ...(optional ? { skipped: true } : {}), reason, ...extra, url: state.url });
    const clearFlag = s.clear !== undefined ? s.clear === true : hasTarget;
    const elementTarget = isElementTarget(target);

    if (action === 'wait') {
      const ms = Number.isInteger(s.ms) ? s.ms : 500;
      await sleep(ms);
      return { action, acted: true, waitedMs: ms, url: state.url };
    }
    if (action === 'back' || action === 'forward' || action === 'reload') {
      if (action === 'reload') await cdp('Page.reload', {}, 30000);
      else await js(action === 'back' ? 'history.back()' : 'history.forward()', 15000);
      if (s.wait !== false) await tool('browser_wait_for_load', { timeout: 15 }, 30000).catch(() => null);
      const info = await pageInfo().catch(() => ({}));
      state.url = info.url || state.url;
      return { action, acted: true, url: state.url };
    }
    if (action === 'waitFor' && typeof s.until === 'string' && s.until.trim()) {
      const timeoutMs = Math.max(0, Math.min(15000, Number.isFinite(s.timeoutMs) ? s.timeoutMs : 5000));
      const deadline = Date.now() + timeoutMs;
      let lastErr = null;
      for (;;) {
        try { const v = await js(s.until, 10000); if (v) return { action, acted: true, value: typeof v === 'string' && v.length > 2000 ? v.slice(0, 2000) + '…[truncated]' : v, url: state.url }; }
        catch (e) { lastErr = e; }
        if (Date.now() >= deadline) return fail(`Timed out after ${timeoutMs}ms waiting for until${lastErr ? ` (last error: ${lastErr.message})` : ''}`);
        await sleep(30);
      }
    }
    if (action === 'waitFor' && typeof s.urlContains === 'string' && s.urlContains && !hasTarget) {
      const timeoutMs = Math.max(0, Math.min(15000, Number.isFinite(s.timeoutMs) ? s.timeoutMs : 5000));
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const info = await pageInfo().catch(() => ({}));
        if ((info.url || '').includes(s.urlContains)) { state.url = info.url; return { action, acted: true, url: state.url }; }
        if (Date.now() >= deadline) return fail(`Timed out after ${timeoutMs}ms waiting for urlContains "${s.urlContains}"`);
        await sleep(50);
      }
    }
    if (action === 'waitFor') {
      const res = await guestCall('__tvHarnessAct', actSrc, { ...guestParamsFor(step), phase: 'run' }, 30000).catch(e => ({ acted: false, reason: e.message }));
      state.url = res?.url || state.url;
      return res?.acted ? { action, acted: true, ...(res.gone ? { gone: true } : {}), url: state.url, title: res.title || '' }
        : fail(res?.reason || 'Target not found');
    }

    const prep = await prepOf(step, {
      focusEl: ['type', 'paste', 'press', 'keyDown'].includes(action) && elementTarget,
      selectAllOnFocus: action === 'type' && clearFlag,
      appendCaret: action === 'type' && hasTarget && !clearFlag,
      trackSubmit: action === 'type' && s.submit === true,
    });
    if (!prep?.found) return fail(prep?.reason || 'Target not found', prep?.url ? { url: prep.url } : {});
    if (prep.url) state.url = prep.url;
    if (prep.coveredBy?.tag === 'iframe' && ['click', 'dblclick', 'mouseDown', 'hover', 'drag'].includes(action)) {
      return fail(`Nothing was sent: a frame covers the target (${prep.coveredBy.label || 'iframe'}). Deal with it first: browser_read lists its controls under frames[], with refs like f0c0 to click.`, { coveredBy: prep.coveredBy });
    }
    const point = { x: prep.x, y: prep.y };
    const btn = String(s.button || 'left').toLowerCase();
    const targetMeta = prep.tag || prep.label ? { target: { tag: prep.tag || '', label: prep.label || '' } } : {};
    const clickFirst = async () => { await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(point.x), y: Math.round(point.y), button: 'left', clickCount: 1 }, 15000); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(point.x), y: Math.round(point.y), button: 'left', clickCount: 1 }, 15000); };

    if (action === 'inspect') {
      if (hasTarget && Number.isFinite(target.x) && Number.isFinite(target.y) && !elementTarget) {
        const ht = await guestCall('__tvHarnessAct', actSrc, { phase: 'hitTest', points: [{ x: target.x, y: target.y }] }, 15000).catch(() => null);
        const hit = ht?.hits?.[0] || null;
        return { action, acted: false, inspected: true, found: !!hit, x: target.x, y: target.y, ...(hit ? { hit } : { reason: 'No element at the target point' }),
          ...(ht?.viewport ? { viewport: ht.viewport } : {}), ...(Number.isInteger(ht?.revision) ? { revision: ht.revision } : {}), url: state.url };
      }
      return { action, acted: false, inspected: true, found: true, x: prep.x, y: prep.y, ...(prep.rect ? { rect: prep.rect } : {}),
        ...(prep.tag ? { hit: { tag: prep.tag, label: prep.label || '' } } : {}), ...(prep.outOfViewport ? { outOfViewport: true } : {}),
        ...(prep.viewport ? { viewport: prep.viewport } : {}), ...(Number.isInteger(prep.revision) ? { revision: prep.revision } : {}), url: state.url, title: prep.title || '' };
    }

    if (action === 'click' || action === 'dblclick') {
      const clicks = s.clickCount || (action === 'dblclick' ? 2 : 1);
      await withHeldOrdinaryKeys(s.modifiers, async bits => {
        if (!bits && !s.holdMs && !(s.modifiers || []).length) {
          await tool('browser_click', { x: Math.round(point.x), y: Math.round(point.y), button: btn, clicks }, 20000);
        } else {
          await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: btn, clickCount: clicks, modifiers: bits }, 20000);
          if (s.holdMs) await sleep(s.holdMs);
          await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: btn, clickCount: clicks, modifiers: bits }, 20000);
        }
      });
      state.lastPoint = point;
      const info = await pageInfo().catch(() => ({})); state.url = info.url || state.url;
      return { action, acted: true, ...targetMeta, url: state.url, title: info.title || '' };
    }
    if (action === 'hover' || action === 'move') {
      await withHeldOrdinaryKeys(s.modifiers, async bits => {
        const segs = Math.max(1, Math.min(200, s.segments || 1));
        const from = state.lastPoint && segs > 1 ? state.lastPoint : point;
        for (let i = 1; i <= segs; i++) {
          const x = from.x + (point.x - from.x) * (i / segs), y = from.y + (point.y - from.y) * (i / segs);
          await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: bits }, 15000);
        }
      });
      state.lastPoint = point;
      return { action, acted: true, ...targetMeta, url: state.url };
    }
    if (action === 'mouseDown' || action === 'mouseUp') {
      const at = hasTarget ? point : (state.lastPoint || point);
      const bits = modifierBitfield(s.modifiers);
      await cdp('Input.dispatchMouseEvent', { type: action === 'mouseDown' ? 'mousePressed' : 'mouseReleased', x: at.x, y: at.y, button: btn, clickCount: s.clickCount || 1, modifiers: bits }, 15000);
      state.heldMouse = action === 'mouseDown'; state.lastPoint = at;
      return { action, acted: true, ...targetMeta, url: state.url };
    }
    if (action === 'drag') {
      const pts = (prep.points && prep.points.length >= 2 ? prep.points : [point, prep.to].filter(p => p && Number.isFinite(p.x)));
      if (pts.length < 2) return fail('drag needs a "to" target or "points" array');
      const bits = modifierBitfield(s.modifiers);
      await withHeldOrdinaryKeys(s.modifiers, async () => {
        await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: pts[0].x, y: pts[0].y, button: btn, clickCount: 1, modifiers: bits }, 15000);
        const budget = Number.isFinite(s.durationMs) ? s.durationMs : 0;
        let moves = 0;
        const path = [];
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          const steps = Math.max(1, Math.min(200, Math.ceil(dist / 24)));
          for (let k = 1; k <= steps; k++) path.push({ x: a.x + (b.x - a.x) * (k / steps), y: a.y + (b.y - a.y) * (k / steps) });
        }
        const pace = budget > 0 ? Math.max(0, Math.min(50, budget / Math.max(1, path.length))) : 4;
        for (const p of path) { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: btn, modifiers: bits }, 15000); moves++; if (pace) await sleep(pace); }
        const last = path[path.length - 1] || pts[pts.length - 1];
        await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, button: btn, clickCount: 1, modifiers: bits }, 15000);
        state.lastPoint = last;
      });
      const info = await pageInfo().catch(() => ({})); state.url = info.url || state.url;
      return { action, acted: true, ...targetMeta, url: state.url, title: info.title || '' };
    }
    if (action === 'type' || action === 'paste') {
      if (prep.isPassword || (!hasTarget && prep.activeIsPassword)) {
        return fail(`Refusing to ${action} into a password field; the user enters credentials themselves`);
      }
      if (action === 'type' && !prep.editable && prep.tag !== 'iframe') {
        return fail(hasTarget ? `Target <${prep.tag || 'element'}> is not a text field` : 'No focused text field; pass a target or click an input first');
      }
      if (action === 'type' && prep.specialValue) {
        const res = await guestCall('__tvHarnessAct', actSrc, { ...guestParamsFor(step), phase: 'run' }, 30000).catch(e => ({ acted: false, reason: e.message }));
        if (!res?.acted) return fail(res?.reason || 'Type failed on a specialized input');
        if (res.url) state.url = res.url;
        return { action, acted: true, ...(res.valueLength !== undefined ? { valueLength: res.valueLength } : {}), ...targetMeta, url: state.url };
      }
      if (hasTarget && !elementTarget) await clickFirst();
      if (action === 'type' && s.delayMs > 0) {
        for (const ch of String(s.text)) await tool('browser_press', { key: ch, modifiers: 0 }, 15000);
      } else {
        await tool('browser_type', { text: String(s.text) }, 30000);
      }
      let valueLength = clearFlag ? String(s.text).length : (prep.prevValueLength ?? 0) + String(s.text).length;
      if (action === 'type' && s.submit === true) {
        const after = await guestCall('__tvHarnessAct', actSrc, { action: 'type', phase: 'afterType', ...(hasTarget ? { target } : {}), submit: true }, 15000).catch(() => null);
        if (after?.valueLength !== undefined) valueLength = after.valueLength;
        if (after?.url) state.url = after.url;
        await tool('browser_press', { key: 'Enter', modifiers: 0 }, 15000);
      }
      state.lastPoint = point;
      return { action, acted: true, valueLength, ...targetMeta, url: state.url };
    }
    if (action === 'press' || action === 'keyDown' || action === 'keyUp') {
      if (hasTarget && !elementTarget && action === 'press') await clickFirst();
      const { modifiers, keys } = parseKeyChord(s.key || '');
      if (keys.length !== 1) throw unsupported(`press "${s.key}" (multiple held keys) uses the built-in driver`);
      const keyName = normalizePressKey(keys[0]);
      const bits = modifierBitfield(modifiers);
      if (action === 'press') {
        const repeat = Math.max(1, Math.min(50, s.repeat || 1));
        for (let i = 0; i < repeat; i++) await tool('browser_press', { key: keyName, modifiers: bits }, 15000);
      } else {
        await dispatchKeyEvent(keyName, action === 'keyDown' ? 'keyDown' : 'keyUp', bits);
      }
      state.lastPoint = point;
      return { action, acted: true, ...targetMeta, url: state.url };
    }
    if (action === 'scroll' || action === 'wheel') {
      let dx = s.dx || 0, dy = s.dy || 0;
      if (action === 'wheel' && !dx && dy && (s.modifiers || []).some(m => String(m).trim().toLowerCase() === 'shift')) { dx = dy; dy = 0; }
      if (!dx && !dy) dy = -300;
      const ticks = action === 'wheel' ? Math.max(1, Math.min(40, s.ticks ?? s.steps ?? 1)) : 1;
      for (let i = 0; i < ticks; i++) await tool('browser_scroll', { x: Math.round(point.x), y: Math.round(point.y), dy, dx }, 15000);
      state.lastPoint = point;
      return { action, acted: true, ...targetMeta, url: state.url };
    }
    if (action === 'select' || action === 'check') {
      const res = await guestCall('__tvHarnessAct', actSrc, { ...guestParamsFor(step), phase: 'run' }, 30000).catch(e => ({ acted: false, reason: e.message }));
      if (res?.url) state.url = res.url;
      return res?.acted ? { action, acted: true, ...targetMeta, url: state.url } : fail(res?.reason || `${action} failed`);
    }
    if (action === 'release') {
      if (state.heldMouse && state.lastPoint) await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: state.lastPoint.x, y: state.lastPoint.y, button: 'left', clickCount: 1 }, 10000).catch(() => {});
      state.heldMouse = false;
      return { action, acted: true, url: state.url };
    }
    throw unsupported(`browser_act action "${action}" uses the built-in driver`);
  }

  async function actOp(args, tab) {
    if (!actSrc) throw unsupported('guest action source unavailable');
    const isBatch = Array.isArray(args.steps) || Array.isArray(args.actions);
    const rawSteps = isBatch ? (args.steps || args.actions) : [args];
    const steps = rawSteps.map(normalizeStep);
    for (const st of steps) {
      if (!SUPPORTED_ACTIONS.has(st.action)) throw unsupported(`browser_act action "${st.action}" uses the built-in driver`);
    }
    if (steps.length < 1 || steps.length > 100) throw new Error('steps must be an array of 1–100 action objects');
    // Fence + release held inputs when this workflow ends.
    const state = { url: tab.url || '', lastPoint: null, heldMouse: false };
    const results = [];
    let failedIndex = -1;
    const via = { ...(tab.via ? { via: tab.via } : {}), ...(tab.tabId ? { tabId: tab.tabId } : {}) };

    if (args.baseRevision !== undefined && steps.some(st => st.action !== 'wait')) {
      const ht = await guestCall('__tvHarnessAct', actSrc, { phase: 'hitTest', points: [] }, 15000).catch(() => null);
      if (Number.isInteger(ht?.revision) && ht.revision !== args.baseRevision) {
        const stale = { paneId: tab.paneId, action: steps[0].action, acted: false, staleScene: true, revision: ht.revision, baseRevision: args.baseRevision,
          reason: `Stale scene: baseRevision ${args.baseRevision} != current revision ${ht.revision}; re-observe with browser_read and retry with its revision`, ...via, url: state.url, driver: 'browser-harness' };
        return isBatch ? { paneId: tab.paneId, ok: false, count: 0, total: steps.length, failedIndex: 0, reason: stale.reason, revision: ht.revision, ...via, url: state.url, results: [], driver: 'browser-harness' } : stale;
      }
    }

    const t0 = Date.now();
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const probeBefore = typeof step.s.probe === 'string' && step.s.probe.trim()
        ? await js(step.s.probe, 15000).then(v => ({ value: v })).catch(e => ({ error: e.message })) : null;
      let res;
      try { res = await runStep(step, tab, state); }
      catch (err) {
        if (err instanceof HarnessUnsupported && results.length === 0) throw err; // nothing dispatched yet: delegate falls back cleanly
        res = { action: step.action, acted: false, reason: err.message, url: state.url };
      }
      res = { paneId: tab.paneId, ...via, ...res };
      if (probeBefore) {
        const probeAfter = await js(step.s.probe, 15000).then(v => ({ value: v })).catch(e => ({ error: e.message }));
        const changed = JSON.stringify(probeBefore) !== JSON.stringify(probeAfter);
        res.probe = { before: probeBefore.value ?? probeBefore.error, after: probeAfter.value ?? probeAfter.error, changed };
        if (!changed && res.acted && !step.s.optional) { res.acted = false; res.noEffect = true; res.reason = 'Probe unchanged: the step had no effect'; }
      }
      if (step.s.checkpoint && step.s.checkpoint !== false && res.acted !== false) {
        const cp = step.s.checkpoint === true ? { read: true } : step.s.checkpoint;
        const checkpoint = {};
        if (cp.read !== false && cp.read !== undefined) {
          try { checkpoint.snapshot = await snapshot(tab, cp.read === true ? { maxChars: 4000 } : cp.read); } catch (e) { checkpoint.readError = e.message; }
        }
        if (cp.screenshot) {
          try { checkpoint.screenshot = await screenshotOp(cp.screenshot === true ? {} : cp.screenshot, tab); } catch (e) { checkpoint.screenshotError = e.message; }
        }
        if (cp.probe) {
          try { checkpoint.probe = await js(cp.probe, 15000); } catch (e) { checkpoint.probeError = e.message; }
        }
        res.checkpoint = checkpoint;
      }
      results.push(res);
      if (!res.acted && !res.skipped && !res.inspected) { failedIndex = i; break; }
      if (args.paceMs > 0 && i < steps.length - 1) await sleep(args.paceMs);
    }
    if (args.finish === true) {
      if (state.heldMouse && state.lastPoint) await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: state.lastPoint.x, y: state.lastPoint.y, button: 'left', clickCount: 1 }, 10000).catch(() => {});
      state.heldMouse = false;
    }
    const readOpts = args.read === true ? { maxChars: 4000 } : (args.read || null);
    const shotOpts = args.screenshot === true ? {} : (args.screenshot || null);
    const ok = failedIndex === -1;
    const feedback = (ok || args.readOnError) ? await withFeedback(args, tab, {}, readOpts, shotOpts).catch(() => ({})) : {};
    const timings = { executionMs: Date.now() - t0 };
    if (!isBatch) {
      const one = results[0] || { action: steps[0]?.action, acted: false, reason: 'No step ran' };
      return { ...one, ...feedback, driver: 'browser-harness', timings, ...(args.finish && args.summary ? { summary: args.summary } : {}) };
    }
    return { paneId: tab.paneId, ok, count: results.length, total: steps.length, ...(ok ? {} : { failedIndex, reason: results[results.length - 1]?.reason || 'Step failed' }),
      ...via, url: state.url, results, ...feedback, driver: 'browser-harness', timings, ...(args.finish && args.summary ? { summary: args.summary } : {}) };
  }

  async function evaluateOp(args, tab) {
    const timeoutMs = Number.isFinite(args.timeoutMs) ? args.timeoutMs : 15000;
    const value = await js(args.expression, Math.min(120000, timeoutMs + 10000));
    const info = await pageInfo().catch(() => ({}));
    const valueType = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    return { ...metaOf(tab), value, valueType, url: info.url || tab.url || '', title: info.title || '' };
  }

  async function dispatch(method, args) {
    if (method === 'navigate') {
      if (args.action) return navigateOp(method, args);
      if (args.newTab === true) return navigateOp(method, args);
      return navigateOp(method, args);
    }
    const tab = await driveTab(args);
    switch (method) {
      case 'read': return readOp(args, tab);
      case 'act': return actOp(args, tab);
      case 'evaluate': return evaluateOp(args, tab);
      case 'screenshot': return screenshotOp(args, tab);
      default: throw unsupported(`browser-harness does not drive "${method}"`);
    }
  }

  return {
    available,
    call(method, args) {
      const run = () => dispatch(method, args);
      const p = queue.then(run, run);
      queue = p.then(() => {}, () => {});
      return p;
    },
    stop() { try { client?.stop(); } catch {} client = null; },
  };
}

module.exports = { createBrowserHarnessBridge, HarnessUnsupported, parseKeyChord, normalizePressKey, modifierBitfield, keyEventParams, imageSize, fnvHash, HarnessMcpClient };
