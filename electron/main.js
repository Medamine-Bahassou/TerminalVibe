// Cache V8 bytecode for main-process CommonJS modules across launches (Electron 43 / Node 22+).
try { require('module').enableCompileCache?.(); } catch {}
const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, shell, clipboard, screen, dialog, Menu, webContents } = require('electron');
// No --disable-gpu-rasterization: it saved ~10 MB in the GPU process but moved
// tile rasterization into the renderer, which then often settled ~90 MB higher
// (measured: renderer 204-229 MB in most runs with it, 110-114 MB without).
// Collapse Chromium processes on Linux (verified on Electron 43): running the
// network service inside the browser process removes the utility
// (network.mojom.NetworkService) process. Measured saving is modest
// (the browser process absorbs most of their private memory) and a GPU/network
// crash now takes down the whole app instead of restarting in isolation.
// NetworkServiceInProcess is a no-op on this Chromium; NetworkServiceInProcess2
// is the effective feature name (both listed so older/newer Chromium builds keep
// working). Not enabled on Windows/macOS: untested there.
// (A GPU-off "Low memory mode" saved another ~10% but made the whole UI lag:
// every hover and transition was painted in software. Removed.)
// No in-process-gpu: it put all compositing (~40% CPU while a chat streams) on
// the main thread that also moves PTY data and IPC. The GPU process costs ~30 MB.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess,NetworkServiceInProcess2');
}
// Opt-in (TERMINALVIBE_BROWSER_HARNESS=on): a loopback CDP endpoint so browser-harness can drive the
// embedded right-pane pages. Off by default: the endpoint has no authentication, so any local process
// could drive the whole app (terminals included) through it, and the built-in driver is faster.
// Port '0' picks a free one, learned afterwards from
// DevToolsActivePort (see cdpPort below). A user/test-supplied --remote-debugging-port wins.
if (!app.commandLine.hasSwitch('remote-debugging-port') && process.env.TERMINALVIBE_BROWSER_HARNESS === 'on') {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.TERMINALVIBE_CDP_PORT || '0');
}
function cdpPort() {
  const flag = app.commandLine.getSwitchValue('remote-debugging-port');
  if (flag && flag !== '0') { const n = Number(flag); return Number.isInteger(n) && n > 0 ? n : null; }
  try { const n = Number(fs.readFileSync(path.join(app.getPath('userData'), 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]); return Number.isInteger(n) && n > 0 ? n : null; } catch { return null; }
}
// Weak machines (renderer-side twin: _detectLowPerf in app.js): the spellcheck
// service costs CPU/memory on every keystroke in chat inputs — off there.
const _lowCpuMain = (require('os').cpus().length || 8) <= 4;
// Low-memory mode (Settings toggle writes the flag file via 'lowmem:set'): GPU
// acceleration off entirely. Read before 'ready', so toggling needs a restart.
try { if (require('fs').readFileSync(require('path').join(require('os').homedir(), '.terminalvibe', 'lowmem'), 'utf8').trim() === '1') app.commandLine.appendSwitch('disable-gpu'); } catch {}
const fs = require('fs');
const path = require('path');
// node-pty forks a helper (conpty_console_list_agent) on every terminal kill without windowsHide: on Windows a
// console window flashed each time a tab closed. Default every fork to hidden; node-pty reads cp.fork at call time.
if (process.platform === 'win32') {
  const cp = require('child_process'), fork = cp.fork;
  cp.fork = (modulePath, args, options) => Array.isArray(args) || args == null
    ? fork(modulePath, args || [], { windowsHide: true, ...options })
    : fork(modulePath, { windowsHide: true, ...args });
}
// node-pty (native addon + its JS) costs a few MB of RSS in main and is only needed once a terminal
// exists: load it on the first spawn instead of at boot.
let pty = null;
// Lazy-load main-process subsystems on first use (Electron performance guide: avoid loading
// modules before BrowserWindow opens). Thin wrappers preserve identical call sites.
let _procMod = null;
const procMod = () => _procMod ??= require('./proc');
const runningProcessInfo = (...a) => procMod().runningProcessInfo(...a);
const runningProcessInfoFresh = (...a) => procMod().runningProcessInfoFresh(...a);
const processWorkingDirectory = (...a) => procMod().processWorkingDirectory(...a);
const beginProcTick = () => procMod().beginProcTick();
const endProcTick = () => procMod().endProcTick();
const { createPtyFlow, onPtyText } = require('./pty-flow');
let _agentControlMod = null;
const agentControlMod = () => _agentControlMod ??= require('./agent-control');
const startAgentControl = (...a) => agentControlMod().startAgentControl(...a);
const validateLaunch = (...a) => agentControlMod().validateLaunch(...a);
const dispatchWithCapabilities = (...a) => agentControlMod().dispatchWithCapabilities(...a);
const canReplaceSession = (...a) => agentControlMod().canReplaceSession(...a);
let _secretsMod = null, _secretStore = null;
const secretsMod = () => _secretsMod ??= require('./secrets');
const getSecretStore = () => _secretStore ??= secretsMod().createSecretStore();
const validateSecretRequestParams = (...a) => secretsMod().validateSecretRequestParams(...a);
const validateSecretName = (...a) => secretsMod().validateSecretName(...a);
// Process listing (task manager) only: loaded on first use.
let _servers = null;
const serversMod = () => _servers ??= require('./servers');
const { terminalEnv } = require('./terminal-env');
const { prepareShellStartup } = require('./shell-startup');
const { listShellsFresh, findShell, sshLaunch, sshHostList, saveSshHost, removeSshHost, testSshHost, resolveExecutable } = require('./shells');
// The AppImage runtime exports ARGV0 (the .AppImage path). zsh uses an exported ARGV0 as argv[0] of every command
// it runs, so tools that re-exec themselves via argv[0] (Python's sys.executable, …) launched new TerminalVibe windows.
delete process.env.ARGV0;
// A desktop-launched app doesn't get the PATH that ~/.zshrc etc. build, so agent CLIs (opencode, …) are not found.
// Merge in the PATH of the user's interactive shell.
if (process.platform !== 'win32') {
  // A slow ~/.zshrc (nvm, oh-my-zsh…) takes a second or more of CPU, right when the app and its first shell start: use
  // the PATH it gave last time and ask again once the app is up. The first launch ever has nothing to use yet.
  const file = path.join(require('os').homedir(), '.terminalvibe', 'shell-path'), own = process.env.PATH || '';
  const use = shellPath => { process.env.PATH = [...new Set([...shellPath.split(':'), ...own.split(':')])].filter(Boolean).join(':'); };
  const ask = () => require('child_process').execFile(process.env.SHELL || '/bin/sh', ['-ilc', 'echo "__TV_PATH__$PATH"'],
    { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }, (_err, out) => {
      const shellPath = /__TV_PATH__(.*)/.exec(out || '')?.[1];
      if (shellPath) { use(shellPath); fs.writeFile(file, shellPath, () => {}); }
    });
  let known = '';
  try { known = fs.readFileSync(file, 'utf8').trim(); } catch {}
  if (known) { use(known); setTimeout(ask, 8000).unref?.(); } else ask();
}
let agentControl = null;
const agentRequests = new Map();
const pendingSecretRequests = new Map();
let agentCapsCache = null; // { sender, caps }
let agentCapsInflight = null; // { sender, promise } — coalesces concurrent cold-caps probes into one list RPC
const agentCapsWatched = new WeakSet();
ipcMain.on('agent:result', (event, payload) => {
  const { id, result, error } = payload || {};
  const pending = agentRequests.get(id);
  if (!pending || event.sender !== pending.sender) return;
  clearTimeout(pending.timer);
  agentRequests.delete(id);
  if (error) pending.reject(new Error(error)); else pending.resolve(result);
});
ipcMain.on('secret:resolve', (event, payload = {}) => {
  if (!payload || typeof payload !== 'object') payload = {};
  const pending = pendingSecretRequests.get(payload.id);
  if (!pending || event.sender !== pending.sender) return;
  clearTimeout(pending.timer);
  pendingSecretRequests.delete(payload.id);
  if (!payload.approved) {
    pending.resolve({ approved: false, denied: true });
    return;
  }
  try {
    const finalName = validateSecretName(typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : pending.name);
    getSecretStore().set(pending.paneId, finalName, typeof payload.value === 'string' ? payload.value : '');
    // Return ONLY the variable name, never the secret value.
    pending.resolve({ approved: true, name: finalName, envVar: finalName });
  } catch (err) {
    pending.reject(err);
  }
});
function clearPendingSecrets(reason = 'Secret request cancelled') {
  for (const [id, pending] of pendingSecretRequests) {
    clearTimeout(pending.timer);
    pendingSecretRequests.delete(id);
    pending.reject(new Error(reason));
  }
}
async function dispatchAgentRequest(request) {
  if (!request || !['list', 'launch', 'read', 'send', 'focus', 'arrange', 'resize', 'place', 'navigate', 'act', 'actAbort', 'evaluate', 'run', 'screenshot', 'closeTab', 'browserTarget', 'secret-request', 'secret-list', 'secret-exec'].includes(request.method)) throw new Error('Unknown method');
  if (request.method === 'secret-list') {
    const paneId = typeof request.params?.paneId === 'string' && request.params.paneId.trim() ? request.params.paneId.trim() : null;
    return { secrets: getSecretStore().listNames(paneId) };
  }
  if (request.method === 'secret-exec') {
    return getSecretStore().exec(request.params);
  }
  if (request.method === 'launch') validateLaunch(request.params);
  if (request.method === 'secret-request') {
    const parsed = validateSecretRequestParams(request.params);
    if (!parsed.replace && getSecretStore().has(parsed.paneId, parsed.name)) {
      return { approved: true, name: parsed.name, envVar: parsed.name, alreadySet: true };
    }
  }
  const sender = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
  if (!sender || sender.isDestroyed() || sender.isLoadingMainFrame()) throw new Error('Main window is not ready');
  if (!agentCapsWatched.has(sender)) {
    agentCapsWatched.add(sender);
    const drop = () => { if (agentCapsCache?.sender === sender) agentCapsCache = null; if (agentCapsInflight?.sender === sender) agentCapsInflight = null; };
    sender.on('did-start-navigation', (_e, _u, isInPlace) => { if (!isInPlace) drop(); });
    sender.on('did-finish-load', drop);
    sender.on('render-process-gone', drop);
    sender.on('destroyed', drop);
  }
  const sendRenderer = req => new Promise((resolve, reject) => {
    if (sender.isDestroyed() || sender.isLoadingMainFrame()) return reject(new Error('Main window is not ready'));
    const id = require('crypto').randomUUID();
    const longBrowser = req.method === 'evaluate' || req.method === 'run' || req.method === 'screenshot'
      || (req.method === 'act' && (Array.isArray(req.params?.steps) || req.params?.action === 'waitFor' || req.params?.action === 'drag' || req.params?.action === 'type' || req.params?.action === 'upload'))
      || (req.method === 'navigate' && !!(req.params?.wait || req.params?.read || req.params?.screenshot));
    const timer = setTimeout(() => {
      agentRequests.delete(id);
      reject(new Error('Control request timed out; inspect list before retrying a mutation'));
    }, longBrowser ? 90000 : 15000);
    agentRequests.set(id, { resolve, reject, timer, sender });
    sender.send('agent:request', { ...req, id });
  });
  const result = await dispatchWithCapabilities(request, async req => {
    if (req.method === 'list' && request.method !== 'list' && agentCapsCache?.sender === sender) {
      return { capabilities: agentCapsCache.caps };
    }
    if (req.method === 'list' && request.method !== 'list' && agentCapsInflight?.sender === sender) {
      return agentCapsInflight.promise;
    }
    if (req.method === 'secret-request') {
      const parsed = validateSecretRequestParams(req.params);
      return new Promise((resolve, reject) => {
        if (sender.isDestroyed() || sender.isLoadingMainFrame()) return reject(new Error('Main window is not ready'));
        const id = require('crypto').randomUUID();
        const timer = setTimeout(() => {
          pendingSecretRequests.delete(id);
          reject(new Error('Secret request timed out waiting for user input'));
        }, 300000);
        pendingSecretRequests.set(id, { resolve, reject, timer, sender, paneId: parsed.paneId, name: parsed.name });
        try { if (!mainWindow.isFocused()) mainWindow.flashFrame(true); } catch {}
        sender.send('secret:request', { id, name: parsed.name, reason: parsed.reason, paneId: parsed.paneId, replace: parsed.replace });
      });
    }
    if (req.method === 'launch') {
      return sendRenderer({ ...req, params: getSecretStore().prepareLaunch(req.params) });
    }
    const isCapsProbe = req.method === 'list' && request.method !== 'list';
    if (isCapsProbe) {
      const probe = sendRenderer(req).then(res => {
        if (res?.capabilities && typeof res.capabilities === 'object' && agentCapsInflight?.promise === probe) agentCapsCache = { sender, caps: res.capabilities };
        return res?.capabilities ? { capabilities: res.capabilities } : res;
      }).finally(() => { if (agentCapsInflight?.promise === probe) agentCapsInflight = null; });
      agentCapsInflight = { sender, promise: probe };
      return probe;
    }
    const res = await sendRenderer(req);
    if (req.method === 'list' && res?.capabilities && typeof res.capabilities === 'object') {
      agentCapsCache = { sender, caps: res.capabilities };
    }
    return res;
  });
  if (request.method === 'read' && result && typeof result.text === 'string') {
    return { ...result, text: getSecretStore().redact(result.text) };
  }
  return result;
}

// ── Helpers ──

const isDev = !app.isPackaged;
const devPort = parseInt(process.env.TV_DEV_PORT || '7769', 10); // dev-mode app server port (lets parallel dev builds run)

// ── Config directory (~/.terminalvibe/) ──
const CONFIG_DIR = path.join(require('os').homedir(), '.terminalvibe');
const sttModels = require('./stt-models');
sttModels.registerSttScheme(require('electron').protocol); // must run before 'ready'
const providers = require('./providers');
providers.load(); // sets CLAUDE_CONFIG_DIR / CODEX_HOME before anything reads transcripts
const CONFIG_THEMES_DIR = path.join(CONFIG_DIR, 'themes');
const CONFIG_IMAGES_DIR = path.join(CONFIG_DIR, 'images');
const CONFIG_STATE_FILE = path.join(CONFIG_DIR, 'state.json');
// Profiles: ~/.terminalvibe/profiles/<id>.json holds a full per-profile state;
// profiles.json is the meta index ({ active, profiles: [{id, name, avatar}] }).
const CONFIG_PROFILES_DIR = path.join(CONFIG_DIR, 'profiles');
const CONFIG_PROFILES_META = path.join(CONFIG_DIR, 'profiles.json');
let _activeProfileId = null; // null → legacy single state.json (pre-profiles)
const CONFIG_CUSTOM_THEMES_FILE = path.join(CONFIG_DIR, 'custom-themes.json');
const CONFIG_BOOT_BG_FILE = path.join(CONFIG_DIR, 'boot-bg');
let _lastBootBg = null;
function readBootBg() {
  try {
    const bg = fs.readFileSync(CONFIG_BOOT_BG_FILE, 'utf8').trim();
    if (/^#[0-9a-f]{3,8}$/i.test(bg)) { _lastBootBg = bg; return bg; }
  } catch {}
  return '#1e1e2e';
}
function saveBootBg(bg) {
  if (typeof bg !== 'string' || !/^#[0-9a-f]{3,8}$/i.test(bg) || bg === _lastBootBg) return;
  _lastBootBg = bg;
  fs.promises.writeFile(CONFIG_BOOT_BG_FILE, bg, 'utf8').catch(() => {});
}

// Garbage collection while nobody is using the app (the page says when). V8 leaves dead page elements and layout data alone
// until ~50 MB of them pile up, and the freed pages after that: 100 chat switches grew the page's V8 memory from 27 to 82 MB,
// one full collection took it back to 29. It stalls the page ~100 ms, so never while it is in use, and only once it has
// grown enough to be worth it. The devtools protocol, not --expose-gc: that would give every web page a gc().
const TRIM_GROWTH_KB = 40 * 1024;
let _trimmedAt = 0, _trimming = false, _mainGc = null; // the page's memory (KB) after the last one
ipcMain.on('memory:trim', async e => {
  const wc = e.sender;
  if (_trimming || wc !== mainWindow?.webContents) return;
  const used = () => app.getAppMetrics().find(m => m.pid === wc.getOSProcessId())?.memory.workingSetSize || 0;
  if (used() < _trimmedAt + TRIM_GROWTH_KB) return;
  _trimming = true;
  const attached = wc.debugger.isAttached();
  try {
    if (!attached) wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('HeapProfiler.collectGarbage');
    if (!_mainGc) { require('v8').setFlagsFromString('--expose-gc'); _mainGc = require('vm').runInNewContext('gc'); }
    _mainGc();
  } catch {} finally {
    if (!attached) try { wc.debugger.detach(); } catch {}
    setTimeout(() => { if (!wc.isDestroyed()) _trimmedAt = used(); _trimming = false; }, 3000).unref?.(); // the pages go back to the system a moment later
  }
});

ipcMain.on('lowmem:set', (_e, on) => {
  try {
    const f = path.join(CONFIG_DIR, 'lowmem');
    if (on) fs.writeFileSync(f, '1'); else fs.rmSync(f, { force: true });
  } catch {}
});

function ensureConfigDir() {
  try {
    if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
    if (!fs.existsSync(CONFIG_THEMES_DIR)) fs.mkdirSync(CONFIG_THEMES_DIR, { recursive: true });
    if (!fs.existsSync(CONFIG_IMAGES_DIR)) fs.mkdirSync(CONFIG_IMAGES_DIR, { recursive: true });
    if (!fs.existsSync(CONFIG_PROFILES_DIR)) fs.mkdirSync(CONFIG_PROFILES_DIR, { recursive: true });
  } catch (err) {
    console.error('[config] failed to create config dir:', err);
  }
}

// Decode a data: URL into its raw bytes (base64 or percent-encoded payload).
function decodeDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = /^data:([^;,]*)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  try {
    return m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf-8');
  } catch { return null; }
}

function readConfigFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch { return null; }
}

function writeConfigFile(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (err) {
    console.error('[config] write failed:', filePath, err);
    return false;
  }
}
const _configWriteQueue = new Map();
function writeConfigFileAsync(filePath, data, compact = false) {
  const payload = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
  const prev = _configWriteQueue.get(filePath) || Promise.resolve();
  const next = prev.then(() => fs.promises.writeFile(filePath, payload, 'utf-8').then(() => true, err => {
    console.error('[config] write failed:', filePath, err);
    return false;
  }));
  _configWriteQueue.set(filePath, next);
  next.finally(() => { if (_configWriteQueue.get(filePath) === next) _configWriteQueue.delete(filePath); });
  return next;
}
async function readConfigFileAsync(filePath) {
  try {
    return JSON.parse(await fs.promises.readFile(filePath, 'utf-8'));
  } catch { return null; }
}

// ── CLI subcommand grammar ──
// `terminalvibe new|create|list|close|attach` subcommands with tab specs
// `name:type:cmd_or_url` and split flags. See CLI_USAGE below.
const CLI_USAGE = `Usage: terminalvibe <command> [options]

Commands:
  new NAME [-t S] [-s v|h S] [--split-back] [--workspace NAME ...] [--profile ID] [--cwd DIR]
  create -f FILE|- [-w NAME ...] [--profile ID] [--cwd DIR]
  list [--profile ID]
  close NAME [--profile ID]
  attach NAME [--profile ID]

Tab spec S = name:type:cmd_or_url
  type: terminal (default) or browser
  Examples:
    "code:terminal:nvim ."
    "web:browser:https://example.com"
    "logs:terminal:tail -f /var/log/syslog"

Options:
  -t, --tab S              Add a tab to the current workspace
  -s, --split v|h S        Split the current pane and add S in the new pane
  --split-back             Move the cursor up one split level
  --workspace NAME         Start a new workspace segment
  -f, --file FILE          YAML file (or '-' for stdin)
  -w, --workspace NAME     Filter to named workspace(s) from YAML
  --profile ID             Use an existing profile instead of a temp one
  --cwd DIR                Starting directory for all terminals
  --help                   Show this help and exit

Examples:
  terminalvibe new Fullstack -t "editor:terminal:nvim ." -s v "backend:terminal:python runserver"
  terminalvibe new Dev -t "web:browser:https://localhost:3000" -t "logs:terminal:tail -f log.txt"
  terminalvibe create -f workspaces.yaml
  terminalvibe list
  terminalvibe close "My Workspace"
  terminalvibe attach "My Workspace"
`;

function cliId(prefix) {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

// Quote-aware argument splitter for per-tab commands.
function splitArgs(str) {
  const out = [];
  let cur = '', inS = null;
  for (const ch of String(str || '')) {
    if (inS) { if (ch === inS) inS = null; else cur += ch; }
    else if (ch === '"' || ch === "'") inS = ch;
    else if (ch === ' ' || ch === '\t') { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// Parse a tab spec: "name" | "name:type" | "name:type:cmd_or_url"
function parseTabSpec(s) {
  s = String(s);
  const m = /^([^:]+):(terminal|browser)(?::(.*))?$/.exec(s);
  if (!m) return { label: s, type: 'terminal', cmd: null, url: null };
  const [, label, type, rest] = m;
  if (type === 'browser') return { label, type, url: rest || 'about:blank', cmd: null };
  return { label, type, cmd: rest || null, url: null };
}

function entryFromSpec(spec, o) {
  const p = parseTabSpec(spec);
  if (p.type === 'browser') {
    return { id: cliId('br'), label: p.label, type: 'browser', url: p.url || 'about:blank' };
  }
  const e = { id: cliId('tm'), label: p.label, type: 'terminal', pending: true };
  if (p.cmd && p.cmd.trim()) e.argv = splitArgs(p.cmd);
  if (o.cwd) e.cwd = o.cwd;
  return e;
}

// Recursive layout tree builder. ops = array of {type:'tab'|'split'|'back'}.
function buildWorkspaceLayout(ops, o) {
  let root = null, cur = null;
  const path = []; // {parent, idx} ancestors from root down to cur's container
  for (const op of ops) {
    if (op.type === 'tab') {
      const entry = entryFromSpec(op.spec, o);
      if (!cur) {
        cur = { type: 'group', id: cliId('g'), activeTermId: entry.id, _history: [], terminals: [entry] };
        root = cur;
      } else {
        cur.terminals.push(entry);
      }
    } else if (op.type === 'split') {
      const entry = entryFromSpec(op.spec, o);
      const G = { type: 'group', id: cliId('g'), activeTermId: entry.id, _history: [], terminals: [entry] };
      const S = { type: 'split', id: cliId('sp'), direction: op.direction, sizes: [50, 50], children: [cur, G] };
      if (path.length) {
        const { parent, idx } = path[path.length - 1];
        parent.children[idx] = S;
      } else {
        root = S;
      }
      path.push({ parent: S, idx: 1 });
      cur = G;
    } else if (op.type === 'back') {
      if (path.length) {
        const { parent } = path.pop();
        cur = parent;
      }
    }
  }
  return root;
}

function firstTermId(node) {
  if (!node) return null;
  if (node.type === 'group') return node.terminals[0] ? node.terminals[0].id : null;
  return firstTermId(node.children[0]);
}

// Build a state.json-shaped object from parsed CLI command workspaces.
function generateCliState(o) {
  const workspaces = [];
  const sideOrder = [];
  for (let i = 0; i < o.workspaces.length; i++) {
    const wsId = cliId('ws');
    const w = o.workspaces[i];
    // `new` builds from ops; `create` (YAML) supplies a prebuilt layout.
    const layout = w.layout || buildWorkspaceLayout(w.ops, o);
    if (!layout) continue;
    const label = w.name || ('Workspace ' + (i + 1));
    const atId = firstTermId(layout);
    workspaces.push({ id: wsId, label, activeTermId: atId, layout });
    sideOrder.push({ t: 'ws', id: wsId });
  }
  return { theme: 'catppuccin-mocha', workspaces, folders: [], sideOrder, activeWsId: workspaces[0] ? workspaces[0].id : null };
}

// Parse process.argv into a command descriptor.
function parseCli() {
  const argv = process.argv.slice(2); // skip executable + entry (electron main.js | terminalvibe)
  const hasHelp = argv.includes('--help') || argv.includes('-h');
  let cmd = null, rest = [];
  for (const a of argv) {
    if (!a.startsWith('-') && cmd === null) { cmd = a; continue; }
    rest.push(a);
  }
  if (!cmd) return { cmd: null, help: hasHelp };
  if (hasHelp) return { cmd: 'help' };

  const common = { profile: null, cwd: null };
  const eatCommon = (i) => {
    const f = rest[i];
    if (f === '--profile') { common.profile = rest[i + 1] || null; return 2; }
    if (f === '--cwd') { common.cwd = rest[i + 1] || null; return 2; }
    return 0;
  };

  if (cmd === 'new') {
    const workspaces = [];
    let cur = null;
    const startWs = (name) => { cur = { name: name || null, ops: [] }; workspaces.push(cur); };
    for (let i = 0; i < rest.length;) {
      const f = rest[i];
      const cj = eatCommon(i);
      if (cj) { i += cj; continue; }
      if (f === '--workspace') { startWs(rest[i + 1] || null); i += 2; continue; }
      if (f === '-t' || f === '--tab') {
        if (!cur) startWs(null);
        if (rest[i + 1]) cur.ops.push({ type: 'tab', spec: rest[i + 1] });
        i += 2; continue;
      }
      if (f === '-s' || f === '--split') {
        if (!cur) startWs(null);
        const dir = (rest[i + 1] || 'v')[0];
        if (rest[i + 2]) cur.ops.push({ type: 'split', direction: dir === 'h' ? 'row' : 'column', spec: rest[i + 2] });
        i += 3; continue;
      }
      if (f === '--split-back') { if (cur) cur.ops.push({ type: 'back' }); i += 1; continue; }
      if (!f.startsWith('-') && !cur) { startWs(f); i += 1; continue; }
      i += 1;
    }
    return { cmd: 'new', ...common, workspaces };
  }

  if (cmd === 'create') {
    let file = null, filters = [];
    for (let i = 0; i < rest.length;) {
      const f = rest[i];
      const cj = eatCommon(i);
      if (cj) { i += cj; continue; }
      if (f === '-f' || f === '--file') { file = rest[i + 1] || null; i += 2; continue; }
      if (f === '-w' || f === '--workspace') { filters.push(rest[i + 1] || null); i += 2; continue; }
      i += 1;
    }
    return { cmd: 'create', ...common, file, filters };
  }

  if (cmd === 'list') {
    for (let i = 0; i < rest.length;) { i += eatCommon(i) || 1; }
    return { cmd: 'list', ...common };
  }

  // close / attach — NAME is first positional
  const name = rest.find(a => !a.startsWith('-')) || null;
  for (let i = 0; i < rest.length;) { i += eatCommon(i) || 1; }
  return { cmd, ...common, name };
}

// ── Window ──
let mainWindow = null;
let settingsWindow = null;
// Set once the user confirms quitting from the OS close button, so the
// close event can proceed instead of re-showing the confirmation modal.
let allowWindowClose = false;

function getIconPath() {
  const iconPath = path.join(__dirname, 'icon.png');
  if (fs.existsSync(iconPath)) return iconPath;
  return undefined;
}

function registerChatInputMenu(win) {
  const contents = win.webContents;
  const session = contents.session;
  session.setSpellCheckerEnabled(true);
  if (process.platform !== 'darwin' && !session.getSpellCheckerLanguages().length
      && session.availableSpellCheckerLanguages.includes('en-US')) {
    session.setSpellCheckerLanguages(['en-US']);
  }
  contents.on('context-menu', async (_event, params) => {
    const { isEditable, x, y, menuSourceType, misspelledWord, dictionarySuggestions, editFlags } = params;
    if (!isEditable) return;
    // Electron reports editability but does not identify the DOM element under the pointer.
    // Scope this menu to the composer so terminal and browser menus keep their own behavior.
    const keyboard = menuSourceType === 'keyboard';
    const hit = keyboard ? 'document.activeElement'
      : `document.elementFromPoint(${Number(x)}, ${Number(y)})`;
    const context = await contents.executeJavaScript(`(() => {
      if (!${hit}?.closest('#sbr-thread-input-links')) return null;
      return { fallback: ${misspelledWord ? 'null' : `window.electronAPI?.chatSpellingAt(${Number(x)}, ${Number(y)}, ${keyboard})`} };
    })()`).catch(() => null);
    if (!context || win.isDestroyed()) return;
    const items = [];
    const word = misspelledWord || context.fallback?.word;
    if (word) {
      const suggestions = misspelledWord ? dictionarySuggestions : context.fallback.suggestions;
      for (const suggestion of suggestions || []) {
        items.push({
          label: suggestion,
          click: () => {
            if (misspelledWord) { if (!contents.isDestroyed()) contents.replaceMisspelling(suggestion); }
            else void contents.executeJavaScript(`window.electronAPI?.replaceChatSpelling(${JSON.stringify(suggestion)})`).catch(() => {});
          },
        });
      }
      items.push({ label: 'Add to dictionary', click: () => session.addWordToSpellCheckerDictionary(word) });
      items.push({ type: 'separator' });
    }
    items.push(
      { role: 'cut', enabled: editFlags.canCut },
      { role: 'copy', enabled: editFlags.canCopy },
      { role: 'paste', enabled: editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: editFlags.canSelectAll },
    );
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'TerminalVibe',
    icon: getIconPath(),
    width: 1200,
    height: 684,
    minWidth: 600,
    minHeight: 400,
    resizable: true,
    fullscreenable: true,
    titleBarStyle: 'hidden', // native OS tweak buttons drawn by the OS via overlay
    titleBarOverlay: {
      color: '#00000000', // fully transparent so the app's own bg shows behind the buttons
      symbolColor: '#cdd6f4', // light icon color on dark bar
      height: 32,
    },
    backgroundColor: readBootBg(),
    show: true, // open immediately in the saved theme bg so #splash appears at once
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: !_lowCpuMain,
      v8CacheOptions: 'bypassHeatCheck', // cache V8 bytecode for app.js/xterm.js on first load
      webviewTag: true, // browser tabs render in native <webview>
    },
  });

  registerChatInputMenu(mainWindow);
  if (isDev) {
    mainWindow.loadURL(`http://127.0.0.1:${devPort}`);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
  // Warm the node-pty native load while the renderer parses app.js, so the
  // first terminal:create doesn't pay it. Deliberately NOT spawning the first
  // PTY here: the renderer owns its id/cols/rows/cwd and the data listener, and
  // main has no output buffer — a pre-spawned shell's early output would be
  // dropped, and a fresh create would kill+respawn it anyway (createTerminal).
  mainWindow.webContents.once('did-start-loading', () => { try { pty ??= require('node-pty'); } catch {} });

  // Strip X-Frame-Options and CSP frame-ancestors so <webview> guests can
  // load sites like YouTube that block embedding by default.
  const { session } = require('electron');
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['*://*/*'], types: ['mainFrame', 'subFrame'] }, (details, callback) => {
    const headers = details.responseHeaders;
    if (headers['x-frame-options']) delete headers['x-frame-options'];
    if (headers['X-Frame-Options']) delete headers['X-Frame-Options'];
    if (headers['content-security-policy']) {
      headers['content-security-policy'] = headers['content-security-policy']
        .map(v => v.replace(/frame-ancestors[^;]*;?\s*/gi, ''))
        .filter(v => v.trim());
      if (!headers['content-security-policy'].length) delete headers['content-security-policy'];
    }
    callback({ responseHeaders: headers });
  });
  require('./browser-logs').watchRequests(session.defaultSession, id => webContents.fromId(id));

  // F12 / Ctrl+Shift+I → toggle DevTools (default menu is hidden by titleBarStyle)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' ||
        input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      event.preventDefault();
      mainWindow.toggleDevTools();
    }
  });

  mainWindow.on('closed', () => {
    destroyAllBrowserViews();
    mainWindow = null;
    allowWindowClose = false;
    ipcMain.emit('terminal:kill-all');
    // The main window is the app: a leftover browser-tab popup window must not keep it running in the background.
    if (process.platform !== 'darwin') app.quit();
  });

  // Intercept the OS "X" close button so the renderer's quit-confirmation
  // modal runs first (same flow as the Ctrl+Shift+Q shortcut). We hold the
  // window open until the renderer confirms, then close for real.
  mainWindow.on('close', (e) => {
    if (allowWindowClose) return;
    e.preventDefault();
    const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
    if (!wc || wc.isDestroyed() || wc.isLoading()) {
      // Renderer not ready (splash/boot) — can't show the modal, just close.
      allowWindowClose = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      return;
    }
    wc.send('app:confirm-close');
  });
}

// ── Settings window ──
// Native WebContentsViews always paint above the window's DOM, so the settings
// page can never cover them in the same window. It lives in its own child
// BrowserWindow, which the OS composites above the parent (and its webviews).
let _settingsBoundsSync = null;

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) { settingsWindow.focus(); return; }
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const bounds = mainWindow.getContentBounds();
  settingsWindow = new BrowserWindow({
    parent: mainWindow,
    modal: true,
    alwaysOnTop: true,
    frame: false, // frameless → fully covers the parent (no OS titlebar eating space)
     title: 'Settings',
     icon: getIconPath(),
     width: Math.max(bounds.width, 500),
    height: Math.max(bounds.height, 400),
    minWidth: 500,
    minHeight: 400,
    resizable: true,
    show: false,
    backgroundColor: readBootBg(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: !_lowCpuMain,
      v8CacheOptions: 'bypassHeatCheck',
    },
  });

  if (isDev) {
    settingsWindow.loadURL(`http://127.0.0.1:${devPort}/?mode=settings`);
  } else {
    settingsWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { mode: 'settings' } });
  }

  settingsWindow.once('ready-to-show', () => {
    if (!settingsWindow || settingsWindow.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return;
    try { settingsWindow.setAlwaysOnTop(true, 'screen-saver'); } catch {}
    settingsWindow.setBounds(mainWindow.getContentBounds());
    settingsWindow.show();
    settingsWindow.focus();
    settingsWindow.moveTop();
    // Belt-and-suspenders: tell the main window to detach its native views so
    // they can never paint above the settings window on any compositor.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('settings:window', { open: true });
  });

  // Keep the settings window covering the main window as it moves / resizes
  const syncBounds = () => {
    if (!settingsWindow || settingsWindow.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return;
    settingsWindow.setBounds(mainWindow.getContentBounds());
  };
  _settingsBoundsSync = syncBounds;
  mainWindow.on('resize', syncBounds);
  mainWindow.on('move', syncBounds);

  settingsWindow.on('closed', () => {
    if (_settingsBoundsSync) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.removeListener('resize', _settingsBoundsSync);
        mainWindow.removeListener('move', _settingsBoundsSync);
      }
      _settingsBoundsSync = null;
    }
    settingsWindow = null;
    // Re-show the detached native views.
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('settings:window', { open: false });
  });
}

// ── IPC: settings window ──
ipcMain.on('settings:open', () => createSettingsWindow());
ipcMain.on('settings:close', () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
});
ipcMain.on('settings:changed', () => {
  // The settings window never writes workspaces/terminals state; it only
  // merges settings fields into localStorage. Tell the main window to re-apply.
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('settings:changed');
});

// Renderer confirmed quitting (OS close button / quit shortcut). Allow the
// close to proceed now.
ipcMain.on('app:close-confirmed', () => {
  allowWindowClose = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

// ── IPC: external links ──
ipcMain.handle('shell:open-external', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
});
// Reveal only (never open): a chat link's target could be an executable.
// 'dir' | 'file' | null: whether a path typed in a chat message exists (metadata only, never the contents).
ipcMain.handle('fs:path-kind', async (_e, file) => {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
  const st = await fs.promises.stat(path.normalize(file)).catch(() => null);
  return st ? (st.isDirectory() ? 'dir' : 'file') : null;
});
// A folder's entries for the chat's Files tab: folders first, then files, by name; full paths. .git is left out.
ipcMain.handle('fs:list-dir', async (_e, dir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  const entries = await fs.promises.readdir(path.normalize(dir), { withFileTypes: true }).catch(() => null);
  if (!entries) return null;
  return entries.filter(e => e.name !== '.git')
    .map(e => ({ name: e.name, path: path.join(dir, e.name), dir: e.isDirectory() }))
    .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
});
// { absolute path: 'M' | 'A' | 'D' | 'U' } for changed files in the repo holding cwd; {} outside a repo or without git.
// The two git runs are independent (status paths are repo-root-relative, verified from a
// subdir), so they run concurrently instead of back to back (~40% faster); concurrent
// calls for one folder (several panes of it refreshing at once) share the single run.
const _gitStatusInFlight = new Map(); // cwd -> Promise<map>
ipcMain.handle('git:status', (_e, cwd) => {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return Promise.resolve({});
  const hit = _gitStatusInFlight.get(cwd);
  if (hit) return hit.then(map => ({ ...map }));
  const run = args => runGit(cwd, args).then(r => r.ok ? r.out : null, () => null);
  const tracked = Promise.all([
    run(['rev-parse', '--show-toplevel']),
    run(['status', '--porcelain', '-z', '--untracked-files=all']),
  ]).then(([top, out]) => {
    if (top == null || out == null) return {};
    const topHost = gitHostPath(cwd, top.trim());
    const map = {}, parts = out.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const xy = parts[i].slice(0, 2), rel = parts[i].slice(3);
      if (!rel) continue;
      if (xy[0] === 'R' || xy[0] === 'C') i++; // a rename's old path follows it
      map[path.join(topHost, rel)] = xy === '??' ? 'U' : /A/.test(xy) ? 'A' : /D/.test(xy) ? 'D' : 'M';
    }
    return map;
  }).finally(() => { if (_gitStatusInFlight.get(cwd) === tracked) _gitStatusInFlight.delete(cwd); });
  _gitStatusInFlight.set(cwd, tracked);
  return tracked;
});
ipcMain.handle('shell:show-in-folder', (_e, file) => {
  if (typeof file === 'string') file = expandHome(file);
  if (typeof file === 'string' && path.isAbsolute(file)) shell.showItemInFolder(path.normalize(file));
});
// Files tab context menu: rename within the same folder (name only, no separators) and move to the trash.
ipcMain.handle('fs:rename', async (_e, file, name) => {
  if (typeof file !== 'string' || !path.isAbsolute(file) || typeof name !== 'string' || !name || name !== path.basename(name)) return false;
  const to = path.join(path.dirname(file), name);
  if (fs.existsSync(to)) return false;
  return fs.promises.rename(path.normalize(file), to).then(() => true, () => false);
});
ipcMain.handle('fs:create', async (_e, dir, name, isDir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || typeof name !== 'string' || !name || name !== path.basename(name) || name === '.' || name === '..') return false;
  const to = path.join(path.normalize(dir), name);
  if (fs.existsSync(to)) return false;
  return (isDir ? fs.promises.mkdir(to) : fs.promises.writeFile(to, '')).then(() => to, () => false);
});
ipcMain.handle('fs:trash', (_e, file) => {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  return shell.trashItem(path.normalize(file)).then(() => true, () => false);
});
// "path" or "path:line:column"; false when VS Code could not be launched.
ipcMain.handle('shell:open-in-vscode', async (_e, target) => {
  if (typeof target !== 'string' || !path.isAbsolute(target)) return false;
  if (process.platform === 'win32') {
    const location = target.match(/:(\d+)(?::(\d+))?$/);
    const local = path.normalize(location ? target.slice(0, location.index) : target);
    const file = local.replace(/\\/g, '/');
    const wsl = /^\/\/wsl(?:\.localhost|\$)\/([^/]+)(\/.*)$/i.exec(file);
    const urlPath = (wsl ? wsl[2] : file).split('/').map(encodeURIComponent).join('/').replace(/^([a-z])%3A\//i, '$1:/');
    // Windows installs a code.cmd shim, which cannot be launched directly without a shell.
    const url = wsl ? 'vscode://vscode-remote/wsl+' + encodeURIComponent(wsl[1]) + urlPath
      : 'vscode://file/' + urlPath;
    // VS Code interprets remote links without a line suffix as folders.
    const remoteFile = wsl && !location && (await fs.promises.stat(local).catch(() => null))?.isFile();
    const suffix = location ? ':' + location[1] + ':' + (location[2] || '1') : remoteFile ? ':1:1' : '';
    return shell.openExternal(url + suffix).then(() => true, () => false);
  }
  return new Promise(resolve => {
    const child = require('child_process').spawn('code', ['-g', target], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
});

// ── IPC: clipboard (terminal text; navigator.clipboard also works) ──
ipcMain.handle('servers:list', () => serversMod().listRunningServers(process.pid));
ipcMain.handle('servers:kill', (_e, { pid, port } = {}) => serversMod().killServer(pid, port));
const taskRoots = () => [...ptys].map(([id, t]) => ({ id, pid: t.pid })).concat(chatSdk?.sessionRoots() ?? []);
ipcMain.handle('tasks:list', async () => {
  const tasksMod = require('./tasks');
  return { tasks: await tasksMod.listTasks(taskRoots()), system: tasksMod.systemStats() };
});
ipcMain.handle('tasks:end', (_e, pid) => require('./tasks').endTask(pid, taskRoots()));
// Processes a chat's agent left running (agent-procs.js): its live agent and the tab's terminal are skipped.
const chatRoots = id => [chatSdk?.sessionPid(id) || null, ptys.get(id)?.pid || null];
ipcMain.handle('chat:bg-procs', async (_e, id, working) => {
  if (typeof id !== 'string') return [];
  const listeners = () => require('./servers').allServers().catch(() => []);
  return require('./agent-procs').agentProcesses(id, chatRoots(id), listeners, true, !working).catch(() => []);
});
ipcMain.handle('chat:busy-elsewhere', (_e, id, sessionIds) => typeof id === 'string' && Array.isArray(sessionIds) ? require('./agent-procs').sessionElsewhere(id, sessionIds.filter(x => typeof x === 'string').slice(0, 20)).catch(() => []) : []);
// The chat's background subagents (delegate-mcp.js): what each one is doing now, and Stop.
ipcMain.handle('chat:runs', (_e, id) => typeof id === 'string' ? require('./delegate-mcp').chatRuns(id) : []);
ipcMain.handle('chat:run-stop', (_e, id, run) => require('./delegate-mcp').stopRun(String(id), String(run)));
ipcMain.handle('chat:bg-stop', (_e, id, pid) => require('./agent-procs').stopAgentProcess(String(id), pid, chatRoots(String(id))));

let _skillManager = null;
const getSkillManager = () => _skillManager ??= require('./skill-manager').createSkillManager({
  source: app.isPackaged
    ? path.join(process.resourcesPath, 'skills', 'terminalvibe-orchestration')
    : path.join(__dirname, '..', 'skills', 'terminalvibe-orchestration'),
});
// syncBundled() (a dozen sync stat/reads) runs with the deferred boot tasks after the
// first paint instead of during module load; skills:list reads the bundled source
// directly, so it is correct before the sync lands. See startDeferredBootTasks.
ipcMain.handle('skills:list', () => getSkillManager().list());
ipcMain.handle('skills:set-enabled', (_event, id, enabled) => getSkillManager().setEnabled(id, enabled));

// ── IPC: native context menu. Renderer sends a plain template; resolves with the clicked item id (or null). ──
ipcMain.handle('context-menu:popup', (e, template) => new Promise(resolve => {
  const build = items => (Array.isArray(items) ? items : []).map(it => it && it.type === 'separator' ? { type: 'separator' } : {
    label: String(it?.label ?? ''),
    type: it?.checked ? 'checkbox' : 'normal',
    checked: !!it?.checked,
    accelerator: typeof it?.accelerator === 'string' && /^[A-Za-z0-9+]+$/.test(it.accelerator) ? it.accelerator : undefined,
    registerAccelerator: false,
    submenu: it?.submenu ? build(it.submenu) : undefined,
    click: it?.submenu ? undefined : () => resolve(it?.id ?? null),
  });
  const win = BrowserWindow.fromWebContents(e.sender);
  // Close fires before click on some platforms; give the click a moment to win.
  Menu.buildFromTemplate(build(template)).popup({ window: win, callback: () => setTimeout(() => resolve(null), 100) });
}));
ipcMain.handle('clipboard:write-text', (_e, text) => clipboard.writeText(String(text ?? '')));
ipcMain.handle('clipboard:read-text', () => clipboard.readText());

// Pasting an image in a terminal: write it to the OS temp dir and
// type the file path (the terminal can't render images inline).
ipcMain.handle('clipboard:paste-image', () => {
  try {
    const img = clipboard.readImage();
    if (img.isEmpty()) return null;
    const fp = path.join(require('os').tmpdir(), `terminalvibe-${Date.now()}.png`);
    fs.writeFileSync(fp, img.toPNG());
    return fp;
  } catch (err) { console.error('[clipboard] paste-image failed:', err); return null; }
});
// Previews of image paths printed in a terminal. Terminal output is untrusted, so only a
// regular file whose bytes really are an image is returned; anything else gets a reason.
const IMAGE_SNIFF = [
  ['image/png', b => b.readUInt32BE(0) === 0x89504e47],
  ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', b => b.toString('latin1', 0, 4) === 'GIF8'],
  ['image/webp', b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  ['image/bmp', b => b.toString('latin1', 0, 2) === 'BM'],
];
const MEDIA_TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  m4a: 'audio/mp4', aac: 'audio/aac', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg',
  avif: 'image/avif', ico: 'image/x-icon', pdf: 'application/pdf' };
ipcMain.handle('fs:attachment-preview', (_e, file) => require('./attachment-preview').readAttachmentPreview(typeof file === 'string' ? expandHome(file) : file)); // ~/ links too
ipcMain.handle('fs:office-preview', (_e, file) => require('./attachment-preview').readOfficePreview(typeof file === 'string' ? expandHome(file) : file));
ipcMain.handle('shell:open-document', async (_e, file) => {
  if (typeof file === 'string') file = expandHome(file);
  if (!require('./attachment-preview').canOpenDocument(file)) return false;
  return (await shell.openPath(path.normalize(file))) === ''; // '' = opened
});
ipcMain.handle('fs:attachment-info', async (_e, p) => {
  if (typeof p !== 'string' || p.length > 4096) return null;
  const fp = expandHome(p);
  if (!path.isAbsolute(fp)) return null;
  try {
    const stat = await fs.promises.stat(fp);
    return stat.isFile() ? { size: stat.size } : null;
  } catch { return null; }
});
ipcMain.handle('fs:read-image', async (_e, p, opts) => {
  if (typeof p !== 'string' || p.length > 4096) return { error: 'invalid' };
  const fp = expandHome(p);
  // SVG only for callers that ask (OpenUI images): it's shown through <img>, which never runs its scripts or loads its resources.
  const svg = !!opts?.svg && /\.svg$/i.test(fp);
  // Audio/video only for callers that ask (the file tab's player); typed by extension, played by <audio>/<video>.
  const media = opts?.media && MEDIA_TYPES[path.extname(fp).slice(1).toLowerCase()];
  if (!path.isAbsolute(fp) || !(svg || media || /\.(png|jpe?g|gif|webp|bmp)$/i.test(fp))) return { error: 'invalid' };
  try {
    const real = await fs.promises.realpath(fp); // a symlink is judged by its target
    const st = await fs.promises.stat(real);
    if (!st.isFile()) return { error: 'missing' }; // no FIFOs or devices: they'd block or never end
    if (opts?.probe) return { ok: true }; // existence check for links, no read
    if (st.size > 20 * 1024 * 1024) return { error: 'too-large', size: st.size };
    const buf = await fs.promises.readFile(real);
    const type = media || svg ? media || /^﻿?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(buf.subarray(0, 4096).toString('utf8')) && 'image/svg+xml'
      : buf.length >= 12 && IMAGE_SNIFF.find(([, ok]) => ok(buf))?.[0];
    return type ? { mediaType: type, data: buf.toString('base64'), size: st.size } : { error: 'not-image' };
  } catch (err) { return { error: ['EACCES', 'EPERM'].includes(err.code) ? 'denied' : 'missing' }; }
});

// `~` and `~/…` → the home folder.
const expandHome = (p) => String(p || '').replace(/^~(?=$|[\\/])/, require('os').homedir());

// ── IPC: local files ──
ipcMain.handle('file:save-temp', (_e, name, bytes) => require('./dropped-files').saveDroppedFile(name, bytes));
ipcMain.handle('file:resolve', (_e, p) => {
  try {
    const resolved = path.resolve(p);
    return fs.existsSync(resolved) ? resolved : null;
  } catch { return null; }
});

ipcMain.handle('dialog:openDirectory', async (_e, defaultPath) => {
  try {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    let initialPath = defaultPath;
    if (initialPath && typeof initialPath === 'string') {
      initialPath = initialPath.trim().replace(/^["']|["']$/g, '');
      if (initialPath === '~') initialPath = require('os').homedir();
      else if (initialPath.startsWith('~/') || initialPath.startsWith('~\\')) {
        initialPath = path.join(require('os').homedir(), initialPath.slice(2));
      }
    }
    if (!initialPath || !fs.existsSync(initialPath)) {
      initialPath = require('os').homedir();
    }
    const res = await dialog.showOpenDialog(win, {
      title: 'Select Default Working Directory',
      defaultPath: initialPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  } catch (err) {
    console.error('[dialog] openDirectory failed:', err);
    return null;
  }
});

// ── IPC: config directory (~/.terminalvibe/) ──
ipcMain.handle('config:getPath', () => CONFIG_DIR);

// On boot, resolve the active profile so state reads/writes route to its file.
// Runs before any renderer loads (called from app.whenReady path below).
function initActiveProfile() {
  const meta = readProfilesMeta();
  if (meta.active && profileStatePath(meta.active)) _activeProfileId = meta.active;
}

let _cliTempProfile = null; // set when a CLI layout flag creates a temp profile

// Called from whenReady (after ensureConfigDir + initActiveProfile) when a
// launch subcommand (new/create) is present. Creates a temp profile (or uses
// --profile), writes the synthetic state, so createWindow proceeds normally.
function setupCliLaunch(opts) {
  if (opts.profile) {
    const meta = readProfilesMeta();
    if (meta.profiles.find(p => p.id === opts.profile)) {
      _activeProfileId = opts.profile;
      meta.active = opts.profile;
      writeConfigFile(CONFIG_PROFILES_META, meta);
    } else {
      console.warn('[cli] profile not found:', opts.profile);
      opts.profile = null; // fall through to temp profile
    }
  }
  if (!opts.profile) {
    // Disposable temp profile: set _activeProfileId so state routes to a
    // temp file, but never add it to meta.profiles — the picker would show it
    // and it must not persist. Renderer loads state via currentStatePath()
    // (keyed off _activeProfileId), independent of the profiles list.
    const id = '_cli_' + Date.now().toString(36);
    _cliTempProfile = id;
    _activeProfileId = id;
  }
  const state = opts.cmd === 'create' && !opts.workspaces
    ? buildStateFromYaml(opts)
    : generateCliState(opts);
  writeConfigFile(currentStatePath(), state);
}

// Resolve which state file a management command (list/close/attach) targets:
// the named --profile if given, else the active real profile.
function managementStatePath(opts) {
  if (opts.profile) {
    const meta = readProfilesMeta();
    if (meta.profiles.find(p => p.id === opts.profile)) _activeProfileId = opts.profile;
  } else {
    const meta = readProfilesMeta();
    _activeProfileId = meta.active || null;
  }
  return currentStatePath();
}

// ── create -f YAML ──
function entryFromYaml(tab, cwd) {
  if (tab.type === 'browser') {
    return { id: cliId('br'), label: tab.name || 'browser', type: 'browser', url: tab.url || 'about:blank' };
  }
  const e = { id: cliId('tm'), label: tab.name || 'term', type: 'terminal', pending: true };
  const cmd = tab.command || tab.cmd;
  if (cmd && cmd.trim()) e.argv = splitArgs(cmd);
  if (cwd) e.cwd = cwd;
  return e;
}

// A YAML tab may carry a nested split → recursive layout node.
function layoutFromYaml(tab, cwd) {
  if (tab.split) {
    const panes = Array.isArray(tab.split.panes) ? tab.split.panes : [];
    const children = [layoutFromYaml({ ...tab, split: null }, cwd), ...panes.map(p => layoutFromYaml(p, cwd))];
    return {
      type: 'split', id: cliId('sp'),
      direction: tab.split.direction === 'horizontal' ? 'row' : 'column',
      sizes: children.map(() => 100 / children.length),
      children,
    };
  }
  const entry = entryFromYaml(tab, cwd);
  return { type: 'group', id: cliId('g'), activeTermId: entry.id, _history: [], terminals: [entry] };
}

function buildStateFromYaml(opts) {
  let text;
  if (opts.file === '-') text = fs.readFileSync(0, 'utf-8');
  else text = fs.readFileSync(opts.file, 'utf-8');
  const data = require('js-yaml').load(text); // lazy: only CLI `create -f` needs the parser
  const list = (data && Array.isArray(data.workspaces)) ? data.workspaces : (Array.isArray(data) ? data : []);
  const workspaces = [];
  const sideOrder = [];
  let i = 0;
  for (const w of list) {
    if (opts.filters.length && !opts.filters.includes(w.name)) continue;
    const tabs = Array.isArray(w.tabs) ? w.tabs : [];
    let layout = null;
    for (const t of tabs) {
      const node = layoutFromYaml(t, opts.cwd);
      if (!layout) { layout = node; continue; }
      if (layout.type === 'group' && node.type === 'group') layout.terminals.push(...node.terminals);
      else layout = { type: 'split', id: cliId('sp'), direction: 'column', sizes: [50, 50], children: [layout, node] };
    }
    if (!layout) continue;
    const wsId = cliId('ws');
    const label = w.name || ('Workspace ' + (i + 1));
    workspaces.push({ id: wsId, label, activeTermId: firstTermId(layout), layout });
    sideOrder.push({ t: 'ws', id: wsId });
    i++;
  }
  return { theme: 'catppuccin-mocha', workspaces, folders: [], sideOrder, activeWsId: workspaces[0] ? workspaces[0].id : null };
}

// ── headless management commands (list / close / attach) ──
function headlessList(opts) {
  const state = readConfigFile(managementStatePath(opts));
  if (!state || !Array.isArray(state.workspaces) || !state.workspaces.length) {
    console.log('No workspaces.');
    return;
  }
  for (const ws of state.workspaces) {
    const names = [];
    const walk = (n) => {
      if (!n) return;
      if (n.type === 'group') n.terminals.forEach(t => names.push(t.label + (t.type === 'browser' ? ' (browser)' : '')));
      else n.children.forEach(walk);
    };
    walk(ws.layout);
    console.log(`${ws.label}${names.length ? ' — ' + names.join(', ') : ''}`);
  }
}

function headlessClose(opts) {
  const fp = managementStatePath(opts);
  const state = readConfigFile(fp);
  if (!state || !Array.isArray(state.workspaces)) { console.log('No state.'); return; }
  const idx = state.workspaces.findIndex(w => w.label === opts.name);
  if (idx === -1) { console.log(`Workspace "${opts.name}" not found.`); return; }
  const removed = state.workspaces.splice(idx, 1)[0];
  if (state.activeWsId === removed.id) state.activeWsId = state.workspaces[0] ? state.workspaces[0].id : null;
  state.sideOrder = (state.sideOrder || []).filter(s => s.id !== removed.id);
  writeConfigFile(fp, state);
  console.log(`Closed "${opts.name}".`);
}

function headlessAttach(opts) {
  const fp = managementStatePath(opts);
  const state = readConfigFile(fp);
  if (!state || !Array.isArray(state.workspaces)) { console.log('No state.'); return false; }
  const ws = state.workspaces.find(w => w.label === opts.name);
  if (!ws) { console.log(`Workspace "${opts.name}" not found.`); return false; }
  state.activeWsId = ws.id;
  writeConfigFile(fp, state);
  return true;
}

// State file routing: once a profile is active, its file is THE state.
function currentStatePath() {
  if (_activeProfileId) {
    const fp = profileStatePath(_activeProfileId);
    if (fp) return fp;
  }
  return CONFIG_STATE_FILE;
}

ipcMain.handle('config:readState', () => readConfigFileAsync(currentStatePath()));

// ── Profiles ──
// Each profile is a full state.json-shaped file. The active profile's file IS
// the state the renderer reads/writes via config:readState/config:writeState,
// so all existing save/restore code stays per-profile with no changes.
function profileStatePath(id) {
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe || safe !== id) return null;
  return path.join(CONFIG_PROFILES_DIR, `${safe}.json`);
}
function readProfilesMeta() {
  const meta = readConfigFile(CONFIG_PROFILES_META);
  if (!meta || !Array.isArray(meta.profiles)) return { active: null, default: null, profiles: [] };
  // Invariant: exactly one default, and it must be a real profile.
  if (meta.profiles.length && !meta.profiles.find(x => x.id === meta.default)) {
    meta.default = meta.profiles[0].id;
    writeConfigFile(CONFIG_PROFILES_META, meta);
  }
  return meta;
}

ipcMain.handle('profiles:list', () => {
  const meta = readProfilesMeta();
  // First run: adopt the existing single-user state as the default profile.
  if (!meta.profiles.length) {
    const p = { id: 'default', name: 'Default', avatar: '' };
    meta.profiles = [p];
    meta.active = 'default';
    meta.default = 'default';
    // Migrate the legacy state into the profile file so nothing is lost.
    if (fs.existsSync(CONFIG_STATE_FILE)) {
      try { fs.copyFileSync(CONFIG_STATE_FILE, path.join(CONFIG_PROFILES_DIR, 'default.json')); } catch {}
    }
    writeConfigFile(CONFIG_PROFILES_META, meta);
  }
  return meta;
});

ipcMain.handle('profiles:create', (_e, { name, avatar }) => {
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const meta = readProfilesMeta();
  meta.profiles.push({ id, name: String(name || 'Profile').slice(0, 40), avatar: typeof avatar === 'string' ? avatar : '' });
  writeConfigFile(path.join(CONFIG_PROFILES_DIR, `${id}.json`), {});
  writeConfigFile(CONFIG_PROFILES_META, meta);
  return meta;
});

ipcMain.handle('profiles:update', (_e, { id, name, avatar }) => {
  const meta = readProfilesMeta();
  const p = meta.profiles.find(x => x.id === id);
  if (!p) return meta;
  if (name !== undefined) p.name = String(name).slice(0, 40);
  if (avatar !== undefined) p.avatar = avatar;
  writeConfigFile(CONFIG_PROFILES_META, meta);
  return meta;
});

ipcMain.handle('profiles:delete', (_e, id) => {
  const meta = readProfilesMeta();
  if (meta.profiles.length <= 1) return meta; // never delete the last profile
  meta.profiles = meta.profiles.filter(p => p.id !== id);
  if (meta.active === id) meta.active = meta.profiles[0].id;
  if (_activeProfileId === id) _activeProfileId = meta.active;
  if (meta.default === id) meta.default = meta.profiles[0].id;
  const fp = profileStatePath(id);
  if (fp) { try { fs.unlinkSync(fp); } catch {} }
  writeConfigFile(CONFIG_PROFILES_META, meta);
  return meta;
});

ipcMain.handle('profiles:setDefault', (_e, id) => {
  const meta = readProfilesMeta();
  if (!meta.profiles.find(x => x.id === id)) return meta;
  meta.default = id;
  writeConfigFile(CONFIG_PROFILES_META, meta);
  return meta;
});

// Switching profiles: persist nothing here (renderer already saved), just
// point config:readState/writeState at the new profile file and tell windows
// to reload so they re-read their state.
ipcMain.handle('profiles:switch', (_e, id) => {
  const fp = profileStatePath(id);
  if (!fp) return false;
  _activeProfileId = id;
  const meta = readProfilesMeta();
  meta.active = id;
  writeConfigFile(CONFIG_PROFILES_META, meta);
  for (const win of BrowserWindow.getAllWindows()) {
    try { win.webContents.reload(); } catch {}
  }
  return true;
});

// In-place variant: flip the pointer + write meta.active but do NOT reload —
// the renderer tears down and rebuilds its own workspaces from the new state.
ipcMain.handle('profiles:switchInPlace', (_e, id) => {
  const fp = profileStatePath(id);
  if (!fp) return false;
  _activeProfileId = id;
  const meta = readProfilesMeta();
  meta.active = id;
  writeConfigFile(CONFIG_PROFILES_META, meta);
  return true;
});

// Backgrounds and workspace icons are stored as files in ~/.terminalvibe/images/
// instead of base64 data URLs crammed into state.json. Each image id is a
// content-hashed filename, so identical images dedupe and re-saves are no-ops.
// Sending { id } without a dataUrl (already written this session) keeps the
// IPC payload small. After writing, the dir is reconciled to the referenced
// set unioned with the refs already in state.json — orphan cleanup.
ipcMain.handle('config:writeImages', (_e, images) => {
  if (!Array.isArray(images)) return [];
  try { if (!fs.existsSync(CONFIG_IMAGES_DIR)) fs.mkdirSync(CONFIG_IMAGES_DIR, { recursive: true }); } catch {}
  const referenced = new Set();
  const written = [];
  for (const img of images) {
    if (!img || typeof img.id !== 'string') continue;
    const id = img.id.replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!id || id !== img.id) continue;
    referenced.add(id);
    const fp = path.join(CONFIG_IMAGES_DIR, id);
    if (fs.existsSync(fp)) { written.push(id); continue; }
    if (typeof img.dataUrl !== 'string') continue; // bare id for an existing file
    try {
      const buf = decodeDataUrl(img.dataUrl);
      if (!buf) continue;
      fs.writeFileSync(fp, buf);
      written.push(id);
    } catch (err) { console.error('[config] image write failed:', id, err); }
  }
  // Remove files no longer referenced by this save or by the state on disk.
  const keep = new Set(referenced);
  try {
    const diskState = readConfigFile(currentStatePath());
    const collectRefs = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      if (typeof obj.image === 'string' && Object.keys(obj).length === 1) { keep.add(obj.image); return; }
      for (const v of Object.values(obj)) collectRefs(v);
    };
    if (diskState) collectRefs(diskState);
  } catch {}
  try {
    for (const f of fs.readdirSync(CONFIG_IMAGES_DIR)) {
      if (!keep.has(f)) { try { fs.unlinkSync(path.join(CONFIG_IMAGES_DIR, f)); } catch {} }
    }
  } catch {}
  return written;
});

ipcMain.handle('config:readImage', async (_e, id) => {
  if (typeof id !== 'string') return null;
  const safe = id.replace(/[^a-zA-Z0-9_.-]/g, '');
  if (safe !== id) return null;
  const fp = path.join(CONFIG_IMAGES_DIR, id);
  try {
    const buf = await fs.promises.readFile(fp);
    const ext = path.extname(id).slice(1).toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
      : ext === 'svg' ? 'image/svg+xml'
      : ext === 'webp' ? 'image/webp'
      : ext === 'gif' ? 'image/gif'
      : 'image/png';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch { return null; }
});

// notifyEnabled() cache (declared here so config:writeState can update it
// immediately on settings changes, without waiting for the stat TTL below).
const NOTIFY_STAT_TTL = 5000;
let _notifyCache = { path: null, mtime: 0, checkedAt: 0, enabled: false };

ipcMain.handle('config:writeState', (_e, state) => {
  if (state?.bootBg) saveBootBg(state.bootBg);
  _notifyCache = { path: currentStatePath(), mtime: Date.now(), checkedAt: Date.now(), enabled: !!state && state.notifyOnCommandFinish !== false };
  return writeConfigFileAsync(currentStatePath(), state, true);
});

ipcMain.handle('config:readCustomThemes', () => readConfigFileAsync(CONFIG_CUSTOM_THEMES_FILE));

ipcMain.handle('config:writeCustomThemes', (_e, themes) => writeConfigFile(CONFIG_CUSTOM_THEMES_FILE, themes));

ipcMain.handle('config:readThemeFile', (_e, name) => {
  const filePath = path.join(CONFIG_THEMES_DIR, `${name}.json`);
  return readConfigFile(filePath);
});

ipcMain.handle('config:writeThemeFile', (_e, name, theme) => {
  const filePath = path.join(CONFIG_THEMES_DIR, `${name}.json`);
  return writeConfigFile(filePath, theme);
});

ipcMain.handle('config:deleteThemeFile', (_e, name) => {
  const filePath = path.join(CONFIG_THEMES_DIR, `${name}.json`);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return true;
  } catch { return false; }
});

ipcMain.handle('config:listThemeFiles', () => {
  try {
    if (!fs.existsSync(CONFIG_THEMES_DIR)) return [];
    return fs.readdirSync(CONFIG_THEMES_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => f.replace('.json', ''));
  } catch { return []; }
});

// ── IPC: native PTY (node-pty runs here in the main process) ──
const ptys = new Map();
const ptyFlow = new Map();
ipcMain.on('terminal:scrollback', (_e, lines) => { scrollbackLines = Number.isInteger(lines) && lines > 0 ? lines : 0; });
// watchPtyExit/unwatchPtyExit live next to createTerminal (below), their only caller:
// test-history-terminal.js evaluates that slice standalone and needs them defined there.
const sendToRenderer = (channel, payload) => {
  // The window can be alive while its webContents is already destroyed (teardown); sending then throws.
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (!wc || wc.isDestroyed()) return;
  try { wc.send(channel, payload); } catch {}
};

ipcMain.handle('history:claude-image', (_e, query) => require('./claude-sessions').findClaudeImage(query));
ipcMain.handle('history:claude-paste', (_e, query) => require('./claude-sessions').findClaudePaste(query));
ipcMain.handle('history:codex-image', (_e, query) => require('./claude-sessions').findCodexImage(query));
// Codex's own model list (what its /model picker shows), for the chat tab's model picker.
ipcMain.handle('chat:models', () => {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(require('os').homedir(), '.codex'), 'models_cache.json'), 'utf8'));
    return { codex: (Array.isArray(d.models) ? d.models : []).filter(x => x && x.slug && x.visibility === 'list').map(x => ({
      id: String(x.slug), name: String(x.display_name || x.slug),
      efforts: (x.supported_reasoning_levels || []).map(l => String(l.effort)).filter(e => /^[a-z]+$/.test(e)),
      defaultEffort: String(x.default_reasoning_level || ''),
      // Its "Fast" service tier (e.g. priority), passed as -c service_tier="…" when the chat picks Fast.
      fastTier: [String((x.service_tiers || [])[0]?.id || '')].find(t => /^[\w-]+$/.test(t)) || null })) };
  } catch { return { codex: [] }; }
});
// threadsDir: chat-started Claude Code gets it as --add-dir, so reading a handoff / side-chat / thread file never asks.
ipcMain.handle('threads:agents', (_e, names) => {
  const threadsDir = path.join(CONFIG_DIR, 'threads');
  try { fs.mkdirSync(threadsDir, { recursive: true }); } catch {}
  return { found: providers.detect(names, terminalEnv()), threadsDir, acpProviders: providers.acpProviders() };
});
// The agents' plan usage (status bar): asked through each installed CLI with its own login.
ipcMain.handle('usage:limits', (_e, fresh) => {
  const env = terminalEnv();
  return require('./usage-limits').usageLimits(providers.detect(['claude', 'codex', 'agy'], env), id => providers.envFor(id, env), fresh === true);
});
// Usage modal Cost/Tokens tabs: token use from the agents' transcripts here and in each WSL distro, priced live.
ipcMain.handle('usage:stats', async (_e, view, fresh) => {
  const distros = (await listShellsFresh()).filter(s => s.id.startsWith('wsl:')).map(s => s.id.slice(4));
  return require('./usage-stats').usageStatsInWorker(view || {}, { distros, fresh: fresh === true, pricesFile: path.join(CONFIG_DIR, 'model-prices.json') });
});
ipcMain.handle('threads:save-attachment', (_e, id, name, bytes) => require('./threads').saveThreadAttachment(id, name, bytes));
ipcMain.handle('threads:history', (_e, query) => require('./threads').threadHistory(query));
ipcMain.handle('threads:history-since', (_e, query, rev) => require('./threads').threadHistorySince(query, rev));
ipcMain.handle('threads:history-preview', (_e, query) => require('./threads').threadHistoryPreview(query));
ipcMain.handle('threads:search', (_e, query, ids) => require('./threads').searchThreads(query, ids));
ipcMain.handle('threads:subagent-status', (_e, query, call) => require('./threads').subagentStatus(query, call));
ipcMain.handle('threads:handoff', (_e, query) => require('./threads').writeHandoff(query));
ipcMain.handle('threads:fork', (_e, query) => require('./threads').forkThread(query));
// A scratch thread's folder goes with it; only a direct child of ~/.terminalvibe/scratch is ever removed.
// A worktree thread's worktree goes too (see removeThreadWorktree). Returns why it was kept, if it was.
ipcMain.handle('threads:delete', async (_e, id, scratchDir, worktree) => {
  const dir = typeof scratchDir === 'string' && path.resolve(scratchDir);
  if (dir && path.dirname(dir) === path.join(CONFIG_DIR, 'scratch')) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  const worktreeKept = worktree ? await removeThreadWorktree(worktree).catch(err => err.message) : null;
  await require('./threads').deleteThread(id);
  return { worktreeKept };
});
// Only a worktree TerminalVibe made (.terminalvibe/worktrees/<id>/<name>, in ~ or a WSL distro's ~). Git refuses one
// with uncommitted or untracked files (no --force), and its tv/<id> branch goes only when merged (no work of its own).
// Git runs from the repo's git dir, not the worktree: Windows can't remove a folder that is a process's cwd.
// Returns null when it's gone, else the reason it stays.
const THREAD_WORKTREE = /[\\/]\.terminalvibe[\\/]worktrees[\\/][0-9a-f]{8}[\\/][^\\/]+[\\/]?$/;
async function removeThreadWorktree({ root: dir, project, branch: tvBranch } = {}) {
  if (typeof dir !== 'string' || !THREAD_WORKTREE.test(dir)) return null;
  if (!fs.existsSync(dir)) {
    // Deleted by hand: drop git's stale record of it (and its branch, if merged) in the project it came from.
    if (typeof project === 'string' && fs.existsSync(project) && (await runGit(project, ['worktree', 'prune'])).ok
      && /^tv\/[0-9a-f]{8}$/.test(tvBranch)) await runGit(project, ['branch', '-d', tvBranch]);
    await fs.promises.rmdir(path.dirname(path.resolve(dir))).catch(() => {});
    return null;
  }
  const info = await runGit(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--abbrev-ref', 'HEAD']);
  if (!info.ok) return info.error;
  const [top, common, branch] = info.out.trim().split(/\r?\n/), gitDir = gitHostPath(dir, common);
  const r = await runGit(gitDir, ['worktree', 'remove', top]);
  if (!r.ok) return /modified or untracked/.test(r.error) ? 'it has uncommitted changes' : r.error;
  await fs.promises.rmdir(path.dirname(path.resolve(dir))).catch(() => {});
  if (/^tv\/[0-9a-f]{8}$/.test(branch)) await runGit(gitDir, ['branch', '-d', branch]);
  return null;
}
// A thread that works in its own git worktree: a new branch tv/<id> from the project's HEAD, checked out in
// ~/.terminalvibe/worktrees/<id>/<repo name> (so the folder chip still shows the repo's name). A repo inside WSL
// gets it in the distro's own ~ instead: git runs there and can't write to a Windows path.
ipcMain.handle('git:worktree-add', async (_e, cwd) => {
  if (!cwd || typeof cwd !== 'string') return { ok: false, error: 'No project folder' };
  const top = await runGit(cwd, ['rev-parse', '--show-toplevel', '--show-prefix']);
  if (!top.ok) return { ok: false, error: 'The project folder is not a git repository.' };
  if (!(await runGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])).ok) return { ok: false, error: 'The project has no commits yet.' };
  await runGit(cwd, ['worktree', 'prune']); // forget worktrees whose folders were deleted by hand
  const [root, prefix = ''] = top.out.split(/\r?\n/);
  const id = require('crypto').randomBytes(4).toString('hex'), branch = `tv/${id}`, name = path.posix.basename(root.replace(/\\/g, '/'));
  const home = await wslHome(cwd);
  if (home === '') return { ok: false, error: "Could not read the WSL distro's home folder." };
  const target = home ? path.posix.join(home, '.terminalvibe', 'worktrees', id, name) : path.join(CONFIG_DIR, 'worktrees', id, name);
  const dir = home ? gitHostPath(cwd, target) : target; // the same folder, as this side sees it
  try { await fs.promises.mkdir(path.dirname(dir), { recursive: true }); }
  catch (err) { return { ok: false, error: err.message }; }
  const r = await runGit(cwd, ['worktree', 'add', '-b', branch, target, 'HEAD']);
  if (!r.ok) { await fs.promises.rm(path.dirname(dir), { recursive: true, force: true }).catch(() => {}); return { ok: false, error: r.error }; }
  // Started from a subfolder of the repo: the same subfolder of the worktree (its root if git doesn't track that folder).
  const sub = prefix && path.join(dir, prefix.replace(/\/$/, '')); // "src/"
  return { ok: true, root: dir, path: sub && fs.existsSync(sub) ? sub : dir, branch };
});
// "New project": a new folder <parent>/<name> with an empty git repository in it.
ipcMain.handle('project:create', async (_e, parent, name) => {
  name = String(name || '').trim();
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) return { ok: false, error: 'Enter a folder name, not a path.' };
  const dir = path.join(parent || require('os').homedir(), name);
  try { await fs.promises.mkdir(dir); }
  catch (err) { return { ok: false, error: err.code === 'EEXIST' ? `${dir} already exists.` : err.message }; }
  const r = await runGit(dir, ['init']);
  return r.ok ? { ok: true, path: dir } : { ok: false, error: r.error };
});
// A thread started with no project gets its own folder that TerminalVibe owns.
ipcMain.handle('threads:scratch', async () => {
  const dir = path.join(CONFIG_DIR, 'scratch', require('crypto').randomUUID());
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
});
// A project's own icon as a data URL (null when it has none), found the way T3 Code's ProjectFaviconResolver does:
// well-known icon files first, then a <link rel="icon"> in the app's index.html / root route.
const PROJECT_ICON_FILES = ['favicon.svg', 'favicon.ico', 'favicon.png', 'public/favicon.svg', 'public/favicon.ico', 'public/favicon.png',
  'app/favicon.ico', 'app/favicon.png', 'app/icon.svg', 'app/icon.png', 'app/icon.ico', 'src/favicon.ico', 'src/favicon.svg',
  'src/app/favicon.ico', 'src/app/icon.svg', 'src/app/icon.png', 'assets/icon.svg', 'assets/icon.png', 'assets/logo.svg', 'assets/logo.png', '.idea/icon.svg'];
const PROJECT_ICON_SOURCES = ['index.html', 'public/index.html', 'src/index.html', 'app/routes/__root.tsx', 'src/routes/__root.tsx', 'app/root.tsx', 'src/root.tsx'];
const ICON_TYPES = { svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
ipcMain.handle('project:icon', async (_e, cwd) => {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  const root = path.resolve(cwd);
  const read = async rel => {
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) return null; // stays inside the project
    const type = ICON_TYPES[path.extname(file).slice(1).toLowerCase()];
    const st = type && await fs.promises.stat(file).catch(() => null);
    if (!st?.isFile() || st.size > 512 * 1024) return null;
    return `data:${type};base64,${(await fs.promises.readFile(file)).toString('base64')}`;
  };
  try {
    for (const rel of PROJECT_ICON_FILES) { const d = await read(rel); if (d) return d; }
    for (const rel of PROJECT_ICON_SOURCES) {
      const src = await fs.promises.readFile(path.join(root, rel), 'utf8').catch(() => '');
      const m = src.match(/<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["']([^"'?#]+))[^>]*>/i)
        || (/\brel\s*:\s*["'](?:icon|shortcut icon)["']/i.test(src) && src.match(/\bhref\s*:\s*["']([^"'?#]+)/i));
      if (!m || /^(?:[a-z]+:|\/\/)/i.test(m[1])) continue;
      const href = m[1].trim().replace(/^\//, '');
      for (const c of [path.join('public', href), path.join(path.dirname(rel), href), href]) { const d = await read(c); if (d) return d; }
    }
  } catch {}
  return null;
});
// A web page's preview picture (og:image / twitter:image, what link previews show) as an absolute https URL; null if
// none. OpenUI RecommendationList rows use it as their thumbnail when the agent gave a link but no image.
const previewImageCache = new Map();
ipcMain.handle('page:preview-image', (_e, href) => {
  if (!previewImageCache.has(href)) {
    if (previewImageCache.size >= 64) previewImageCache.delete(previewImageCache.keys().next().value);
    previewImageCache.set(href, pagePreviewImage(href));
  }
  return previewImageCache.get(href);
});
async function pagePreviewImage(href) {
  try {
    const url = new URL(href);
    // Public https pages only: never probe the user's own machine or network for an agent-supplied link.
    if (url.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[|0\.)/i.test(url.hostname)) return null;
    const res = await require('electron').net.fetch(url.href, { credentials: 'omit', signal: AbortSignal.timeout(6000) });
    if (!res.ok || !/html/.test(res.headers.get('content-type') || '')) return null;
    const html = (await res.text()).slice(0, 400 * 1024);
    const attr = (tag, name) => tag.match(new RegExp(String.raw`\b${name}\s*=\s*["']([^"']+)["']`, 'i'))?.[1];
    const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map(m => ({ key: (attr(m[0], 'property') || attr(m[0], 'name') || '').toLowerCase(), content: attr(m[0], 'content') }));
    for (const key of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']) {
      const content = metas.find(m => m.key === key && m.content)?.content;
      if (!content) continue;
      const img = new URL(content.replace(/&amp;/g, '&'), res.url || url.href);
      if (img.protocol === 'https:') return img.href;
    }
  } catch {}
  return null;
}
// An image for a search query, the way ChatGPT's AsyncImage works: the agent writes a query (OpenUI imageQuery), the
// app finds the picture. Official keyless APIs only, tried in order: Wikimedia Commons (places, landmarks, nature,
// logos), then Openverse (WordPress.org's open image index over Flickr and others: products too). A small https
// thumbnail URL, or null.
const imageSearchCache = new Map();
ipcMain.handle('image:search', (_e, query) => {
  const q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return null;
  if (!imageSearchCache.has(q)) {
    if (imageSearchCache.size >= 64) imageSearchCache.delete(imageSearchCache.keys().next().value);
    imageSearchCache.set(q, searchImage(q));
  }
  return imageSearchCache.get(q);
});
async function searchImage(q) {
  const get = href => require('electron').net.fetch(href, {
    credentials: 'omit', signal: AbortSignal.timeout(6000),
    headers: { 'Api-User-Agent': 'TerminalVibe/1.0 (desktop app)' }, // Wikimedia asks API clients to name themselves
  }).then(r => r.ok ? r.json() : null).catch(() => null);
  const https = u => typeof u === 'string' && /^https:\/\//i.test(u) ? u : null;
  const commons = await get(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(q + ' filetype:bitmap')}&gsrnamespace=6&gsrlimit=5&prop=imageinfo&iiprop=url|mime&iiurlwidth=640`);
  const page = Object.values(commons?.query?.pages || {}).sort((a, b) => a.index - b.index)
    .find(p => /^image\/(jpeg|png|webp)$/.test(p.imageinfo?.[0]?.mime) && https(p.imageinfo[0].thumburl));
  if (page) return page.imageinfo[0].thumburl;
  const open = await get(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=5&mature=false`);
  return open?.results?.map(r => https(r.thumbnail)).find(Boolean) || null;
}
// A site's /favicon.ico as a data URL (so the chat can read its pixels and tint single-color icons); null if none.
// The icon the site's homepage declares (<link rel="icon" / "shortcut icon" / "apple-touch-icon">) comes first: a
// single-page app often has no /favicon.ico (its server answers that path with the app's HTML). Then /favicon.ico.
ipcMain.handle('favicon:get', async (_e, origin) => {
  const get = (href, ms = 5000) => require('electron').net.fetch(href, { credentials: 'omit', signal: AbortSignal.timeout(ms) });
  const icon = async href => {
    try {
      const url = new URL(href, origin);
      if (!/^https?:$/.test(url.protocol)) return null;
      const res = await get(url.href);
      const type = (res.headers.get('content-type') || '').split(';')[0].trim();
      if (!res.ok || /^text\/|json|javascript/.test(type)) return null; // an SPA's HTML fallback is not an icon
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > 256 * 1024 || /^\s*</.test(buf.subarray(0, 64).toString()) && !/svg/.test(type + url.pathname)) return null;
      const mime = /^image\//.test(type) ? type : /\.svg$/i.test(url.pathname) ? 'image/svg+xml' : /\.png$/i.test(url.pathname) ? 'image/png' : 'image/x-icon';
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch { return null; }
  };
  try {
    if (!/^https?:$/.test(new URL(origin).protocol)) return null;
    const res = await get(new URL('/', origin).href);
    const html = res.ok && /html/.test(res.headers.get('content-type') || '') ? (await res.text()).slice(0, 200 * 1024) : '';
    const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0])
      .map(tag => ({ rel: (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || [])[1]?.toLowerCase() || '', href: (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1] }))
      .filter(l => l.href && /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/.test(l.rel))
      .sort((a, b) => /apple/.test(a.rel) - /apple/.test(b.rel)); // a plain icon before the apple-touch one
    for (const l of links) { const d = await icon(l.href.replace(/&amp;/g, '&')); if (d) return d; }
  } catch {}
  return icon('/favicon.ico');
});
// Current git branch of a folder (or the short commit when detached), read from .git/HEAD; null outside a repo.
async function gitBranchWalk(cwd) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const st = await fs.promises.stat(dotGit).catch(() => null);
    if (st) {
      try {
        // A worktree or submodule has a .git file pointing at its real git dir.
        const gitDir = st.isDirectory() ? dotGit : path.resolve(dir, (await fs.promises.readFile(dotGit, 'utf8')).match(/^gitdir:\s*(.+)$/m)[1].trim());
        const head = (await fs.promises.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
        return head.startsWith('ref: refs/heads/') ? head.slice(16) : head.slice(0, 7);
      } catch { return null; }
    }
    if (path.dirname(dir) === dir) return null;
  }
}
// Several panes of one folder, and focus/refresh bursts, ask for the same branch at
// once: on a WSL/network folder each uncached ask walks up the tree with a stat per
// level. Share the in-flight walk and serve repeats for 1s; our own checkout (the one
// mutation that changes a branch from here) clears the cache, and a switch typed in a
// terminal shows at most 1s late.
const _branchCache = new Map(); // resolved cwd -> { at, value }
const _branchInFlight = new Map(); // resolved cwd -> Promise<string|null>
const BRANCH_CACHE_MS = 1000;
async function gitBranchCached(cwd) {
  const key = path.resolve(cwd);
  const hit = _branchCache.get(key);
  if (hit && Date.now() - hit.at < BRANCH_CACHE_MS) return hit.value;
  let pending = _branchInFlight.get(key);
  if (!pending) {
    pending = gitBranchWalk(key).then(value => {
      if (_branchCache.size >= 512) _branchCache.clear();
      _branchCache.set(key, { at: Date.now(), value });
      return value;
    }).finally(() => { if (_branchInFlight.get(key) === pending) _branchInFlight.delete(key); });
    _branchInFlight.set(key, pending);
  }
  return pending;
}
ipcMain.handle('git:branch', (_e, cwd) => {
  if (!cwd || typeof cwd !== 'string') return Promise.resolve(null);
  return gitBranchCached(cwd);
});
// Git runs only for chat/project actions: loaded on first use.
let _gitCommand = null;
const gitCommand = () => _gitCommand ??= require('./git-command');
const runGit = (...args) => gitCommand().runGit(...args);
const gitHostPath = (...args) => gitCommand().gitHostPath(...args);
const wslHome = (...args) => gitCommand().wslHome(...args);

// A chat turn's changes, whatever made them (edit tools, sed, scripts, formatters): the folder's working
// tree is snapshotted as a git tree when the turn starts and diffed against its state when it ends.
// The snapshot goes through a throwaway index (a copy of the real one, so unchanged files aren't rehashed);
// the user's staging area is never touched. Untracked files count, ignored ones don't.
async function gitSnapshot(cwd) {
  if (!cwd || typeof cwd !== 'string') return null;
  const r = await runGit(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-path', 'index']);
  if (!r.ok) return null;
  const [root, index] = r.out.trimEnd().split(/\r?\n/);
  const tmp = path.join(require('os').tmpdir(), `terminalvibe-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    await fs.promises.copyFile(gitHostPath(cwd, index), tmp).catch(() => {}); // no index yet: starts empty
    const env = { ...process.env, GIT_INDEX_FILE: tmp };
    if (!(await runGit(cwd, ['add', '-A'], env)).ok) return null;
    const tree = await runGit(cwd, ['write-tree'], env);
    return tree.ok ? { root, tree: tree.out.trim() } : null;
  } finally { fs.promises.rm(tmp, { force: true }).catch(() => {}); }
}
ipcMain.handle('git:snapshot', async (_e, cwd) => (await gitSnapshot(cwd))?.tree || null);
// Files changed between two snapshots, as the chat's changed-files card wants them: [{ path, add, del, patch }].
// Two trees always diff the same, so each result is kept on disk, one file per diff: reopening the app
// re-renders every past turn, and spawning git for each one stalled the main process for seconds at startup.
// The old single turn-diffs.json was capped at 400 and evicted first-in-first-out, so with more turns than that
// every boot re-ran git for dozens of them and chat history loads queued behind those spawns.
// ponytail: never pruned (~10 KB a turn); delete files by mtime if the folder grows large.
const turnDiffDir = () => path.join(app.getPath('userData'), 'turn-diffs');
const turnDiffPath = key => path.join(turnDiffDir(), require('crypto').createHash('sha1').update(key).digest('hex') + '.json');
let turnDiffMigration = null;
const migrateTurnDiffs = () => turnDiffMigration ||= (async () => {
  const legacy = path.join(app.getPath('userData'), 'turn-diffs.json');
  const old = JSON.parse(await fs.promises.readFile(legacy, 'utf8'));
  await fs.promises.mkdir(turnDiffDir(), { recursive: true });
  await Promise.all(Object.entries(old).map(([key, files]) => fs.promises.writeFile(turnDiffPath(key), JSON.stringify(files))));
  await fs.promises.rm(legacy, { force: true });
})().catch(() => {});
// Diffs not cached yet run a few at a time: each one spawns git, and spawning blocks the main process.
let turnDiffSlots = 3;
const turnDiffWaiters = [];
async function turnDiffLimited(cwd, from, to) {
  if (turnDiffSlots) turnDiffSlots--; else await new Promise(resolve => turnDiffWaiters.push(resolve));
  try { return await turnDiff(cwd, from, to); }
  finally { const next = turnDiffWaiters.shift(); if (next) next(); else turnDiffSlots++; }
}
ipcMain.handle('git:turn-diff', async (_e, cwd, from, to) => {
  const isTree = s => typeof s === 'string' && /^[0-9a-f]{40,64}$/.test(s);
  if (!isTree(from) || !isTree(to)) return null;
  const file = turnDiffPath(`${path.resolve(String(cwd))}\0${from}..${to}`);
  await migrateTurnDiffs();
  try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch {}
  const files = await turnDiffLimited(cwd, from, to);
  const json = files && JSON.stringify(files);
  if (json && json.length < 1 << 20) {
    fs.promises.mkdir(turnDiffDir(), { recursive: true }).then(() => fs.promises.writeFile(file, json)).catch(() => {});
  }
  return files;
});
// Undo a turn: reverse-apply its from..to diff (limited to the card's files) to the working tree.
// git apply is all-or-nothing, so a file edited since the turn makes the whole undo fail instead of half-applying.
ipcMain.handle('git:undo-turn', async (_e, cwd, from, to, paths) => {
  const isTree = s => typeof s === 'string' && /^[0-9a-f]{40,64}$/.test(s);
  if (!isTree(from) || !isTree(to) || !Array.isArray(paths) || !paths.length) return { error: 'Nothing to undo.' };
  const r = await runGit(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-path', 'terminalvibe-undo.patch']);
  if (!r.ok) return { error: r.error };
  const [root, patch] = r.out.trimEnd().split(/\r?\n/);
  const hostRoot = gitHostPath(cwd, root);
  const specs = paths.map(p => ':(top,literal)' + path.relative(hostRoot, String(p)).split(path.sep).join('/'));
  if (specs.some(s => s.includes(':(top,literal)..'))) return { error: 'A file is outside the repository.' };
  const d = await runGit(hostRoot, ['diff', '--binary', '--no-color', '--no-ext-diff', '--no-renames', from, to, '--', ...specs]);
  if (!d.ok) return { error: d.error };
  if (!d.out.trim()) return { error: 'Nothing to undo.' };
  const hostPatch = gitHostPath(cwd, patch);
  try {
    await fs.promises.writeFile(hostPatch, d.out);
    const a = await runGit(hostRoot, ['apply', '-R', patch]);
    return a.ok ? { ok: true } : { error: a.error };
  } finally { fs.promises.rm(hostPatch, { force: true }).catch(() => {}); }
});
async function turnDiff(cwd, from, to) {
  const r = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!r.ok) return null;
  const root = gitHostPath(cwd, r.out.trimEnd());
  // Line-ending-only changes (CRLF/LF flips from Windows tools) are noise, not edits.
  const d = await runGit(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '--ignore-cr-at-eol', from, to]);
  if (!d.ok) return null;
  const files = [];
  let cur = null;
  for (const line of d.out.split('\n')) {
    const m = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (m) { cur = { path: path.join(root, m[1]), lines: [], body: false }; files.push(cur); continue; }
    if (!cur) continue;
    if (line.startsWith('@@')) cur.body = true;
    else if (!cur.body && line.startsWith('Binary files')) { cur.lines.push('(binary file changed)'); continue; }
    if (cur.body && line) cur.lines.push(line);
  }
  return files.map(f => require('./threads').fileChange(f.path, f.lines));
}
ipcMain.handle('git:branches', async (_e, cwd) => {
  if (!cwd || typeof cwd !== 'string') return [];
  const r = await runGit(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads']);
  return r.ok ? r.out.split(/\r?\n/).filter(Boolean) : [];
});
function runGitHub(cwd, args) {
  return new Promise(resolve => {
    const child = require('child_process').execFile('gh', args,
      { cwd, env: { ...terminalEnv(), GH_PROMPT_DISABLED: '1' }, timeout: 15000, windowsHide: true },
      (err, out, stderr) => {
        if (!err) return resolve({ out });
        const error = err.code === 'ENOENT' ? 'Install the GitHub CLI (gh) to use pull requests.'
          : err.killed ? 'The GitHub request timed out.'
          : stderr.trim().split(/\r?\n/).find(Boolean) || 'The GitHub request failed.';
        resolve({ error });
      });
    child.stdin?.end();
  });
}
// "owner/repo" of a folder's github.com origin remote, or null.
async function githubRepo(cwd) {
  const r = await runGit(cwd, ['remote', 'get-url', 'origin']);
  const m = r.ok && /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(r.out.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}
// gh needs a login even for public repos; GitHub's API doesn't (60 requests/hour per IP), so try it when gh can't.
async function publicPullRequests(repo) {
  try {
    // shortcut: first 100 open PRs only (no Link-header paging); page through if a public repo needs more.
    const res = await require('electron').net.fetch(`https://api.github.com/repos/${repo}/pulls?state=open&per_page=100`,
      { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null; // private repo (404) or rate limited
    return (await res.json()).map(pr => ({ number: pr.number, title: pr.title, url: pr.html_url, draft: pr.draft }));
  } catch { return null; }
}
ipcMain.handle('git:pull-requests', async (_e, cwd) => {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return { error: 'Select a project folder first.' };
  const repo = await githubRepo(cwd);
  if (!repo) return { error: 'No github.com origin remote found for this project.' };
  const result = await runGitHub(require('os').homedir(), ['api', '--hostname', 'github.com', '--paginate', '--jq',
    '.[] | {number,title,url:.html_url,draft}', `repos/${repo}/pulls?state=open&per_page=100`]);
  let pulls;
  if (result.error) {
    pulls = await publicPullRequests(repo);
    if (!pulls) return /gh auth login/.test(result.error) ? { error: 'Sign in to GitHub to see pull requests for this repo.', auth: true } : result;
  } else {
    try { pulls = result.out.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)); }
    catch { return { error: 'Could not read the pull request results.' }; }
  }
  return { pulls: pulls.filter(pr => /^https:\/\//i.test(pr.url)) };
});
// GitHub sign-in from the UI: gh's browser login without a TTY prints a one-time code, then waits until it's entered on GitHub.
let ghLogin = null; // { child, done }
ipcMain.handle('github:login-start', () => new Promise(resolve => {
  ghLogin?.child.kill();
  const child = require('child_process').spawn('gh', ['auth', 'login', '--web', '--hostname', 'github.com'],
    { env: { ...terminalEnv(), GH_PROMPT_DISABLED: '1' }, windowsHide: true });
  let out = '';
  const login = ghLogin = { child };
  login.done = new Promise(done => {
    const finish = r => { resolve(r); done(r); };
    child.on('error', err => finish({ error: err.code === 'ENOENT' ? 'Install the GitHub CLI (gh) to sign in.' : err.message }));
    child.on('close', code => finish(code === 0 ? { ok: true } : { error: out.trim().split(/\r?\n/).pop() || 'Sign-in was cancelled.' }));
  });
  const onData = d => {
    out += d;
    const m = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(out);
    if (m) resolve({ code: m[1] }); // later calls are no-ops
  };
  child.stdout?.on('data', onData); child.stderr?.on('data', onData);
  child.stdin?.end();
}));
// Signing in to an agent from the chat (agent-login.js).
ipcMain.handle('agent-login:start', (_e, harness, bin) =>
  require('./agent-login').start(harness, String(bin || harness), providers.envFor(harness, terminalEnv()), loadChatSdk() && chatSdk.resolveLaunch));
ipcMain.handle('agent-login:wait', () => require('./agent-login').wait());
ipcMain.handle('agent-login:code', (_e, code) => require('./agent-login').sendCode(code));
ipcMain.handle('agent-login:cancel', () => require('./agent-login').cancel());
ipcMain.handle('agent-login:open', () => { const url = require('./agent-login').url(); if (url) return shell.openExternal(url); });
// The Pull requests page: every open PR of the GitHub repos behind the given project folders (the threads' projects).
const PR_FIELDS = 'number,title,url,author,isDraft,createdAt,updatedAt,headRefName,labels,reviewDecision,reviewRequests';
const ISSUE_FIELDS = 'number,title,url,author,createdAt,updatedAt,labels,assignees';
ipcMain.handle('github:all-pull-requests', async (_e, cwds, kind) => {
  const issues = kind === 'issues';
  if (!Array.isArray(cwds)) return { error: 'No projects.' };
  const dirs = [...new Set(cwds.filter(d => typeof d === 'string' && path.isAbsolute(d)))];
  const discovered = new Set();
  for (let i = 0; i < dirs.length; i += 20) {
    for (const repo of await Promise.all(dirs.slice(i, i + 20).map(githubRepo))) {
      if (repo) discovered.add(repo);
    }
  }
  const repos = [...discovered].sort();
  if (!repos.length) return { repos, pulls: [] };
  const home = require('os').homedir();
  const me = await runGitHub(home, ['api', 'user', '--jq', '.login']);
  if (me.error) return /gh auth login/.test(me.error) ? { auth: true, error: 'Sign in to GitHub to see pull requests.' } : { error: me.error };
  const results = await Promise.all(repos.map(repo => runGitHub(home, [issues ? 'issue' : 'pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', issues ? ISSUE_FIELDS : PR_FIELDS])));
  const pulls = [], errors = [];
  results.forEach((r, i) => {
    try { if (r.error) throw Error(r.error); for (const pr of JSON.parse(r.out)) if (/^https:\/\//i.test(pr.url)) pulls.push({ ...pr, repo: repos[i] }); }
    catch (err) { errors.push(`${repos[i]}: ${err.message}`); }
  });
  return { me: me.out.trim(), repos, pulls, errors };
});
ipcMain.handle('github:login-wait', () => ghLogin?.done || { error: 'No sign-in in progress.' });
ipcMain.handle('github:login-cancel', () => { ghLogin?.child.kill(); });
ipcMain.handle('github:login-open', () => shell.openExternal('https://github.com/login/device'));
ipcMain.handle('git:checkout', async (_e, cwd, branch) => {
  if (!cwd || typeof cwd !== 'string' || typeof branch !== 'string' || !branch || branch.startsWith('-')) return { ok: false, error: 'Invalid branch' };
  const r = await runGit(cwd, ['switch', branch]);
  if (r.ok) _branchCache.clear(); // the branch just changed: never serve the cached one
  return { ok: r.ok, error: r.error };
});
// A short title for a new chat, from its first message, by the small/default model of the agent the chat uses
// (so it runs on that agent's own login/plan), or the harness/model picked in Settings > Threads > Title generator.
// Run outside any project so no CLAUDE.md/AGENTS.md is loaded.
const TITLE_BIN = { antigravity: 'agy' };
ipcMain.handle('chat:title', async (_e, harness, text, model) => {
  if (typeof text !== 'string' || !text.trim() || typeof harness !== 'string' || !/^[\w-]{1,40}$/.test(harness)) return null;
  const pick = typeof model === 'string' && model !== 'default' && /^[\w.:/@+#-]{1,160}$/.test(model) && !model.startsWith('-') ? model : null; // a model name, never a flag
  const prompt = 'Write a 3-6 word title for a coding chat that starts with the message below. Reply with the title only: no quotes, no trailing period.\n\nMessage:\n' + text.slice(0, 2000);
  const os = require('os'), tmpdir = os.tmpdir();
  const baseEnv = providers.envFor(harness, terminalEnv());
  const binName = TITLE_BIN[harness] || harness;
  const bin = providers.detect([binName], baseEnv)[binName];
  if (!bin) return null;
  let args, env = baseEnv, mode = 'text', cleanupFile = null;
  if (harness === 'claude') {
    args = ['-p', '--output-format', 'text', '--model', pick || 'haiku', '--effort', 'low', '--tools', '', '--no-session-persistence', '--setting-sources', '', prompt];
  } else if (harness === 'codex') {
    let small = pick;
    if (!small) try { small = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json'), 'utf8')).models
      .find(m => m.visibility === 'list' && /luna|mini|nano/.test(m.slug))?.slug; } catch {}
    args = ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-c', 'model_reasoning_effort="low"', ...(small ? ['-m', small] : []), prompt];
  } else if (harness === 'antigravity') {
    args = ['-p', '--output-format', 'text', '--mode', 'plan', '--effort', 'low', '--disable-slash-commands', ...(pick ? ['--model', pick] : []), prompt];
  } else if (harness === 'opencode') {
    args = ['run', '--format', 'json', '--agent', 'plan', ...(pick ? ['-m', pick] : []), prompt];
    mode = 'opencode-json';
  } else if (harness === 'zcode') {
    args = [`--prompt=${prompt}`, '--output-format', 'stream-json', '--no-color', '--mode', 'plan', '--cwd', tmpdir, '--disallowed-tools', 'AskUserQuestion EnterPlanMode ExitPlanMode'];
    mode = 'zcode-json';
    if (pick) {
      const f = path.join(tmpdir, `tv-zcode-title-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
      try {
        const written = require('./chat-sdk').zcodeProviderFile(f, os.homedir(), { model: pick, effort: 'low' });
        if (written) { cleanupFile = written; env = { ...baseEnv, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: written }; }
      } catch {}
    }
  } else if (harness === 'cursor-agent') {
    args = ['-p', '--output-format', 'text', ...(pick ? ['--model', pick] : []), prompt];
  } else if (harness === 'copilot') {
    args = ['-p', prompt, '--silent', ...(pick ? ['--model', pick] : [])];
  } else if (harness === 'amp') {
    args = ['-x', prompt];
  } else if (harness === 'qwen') {
    args = ['-p', prompt, ...(pick ? ['--model', pick] : [])];
  } else if (harness === 'aider') {
    args = ['--message', prompt, '--no-auto-commits', '--no-git', '--yes-always', ...(pick ? ['--model', pick] : [])];
  }
  if (!args) return null;
  const launch = require('./chat-sdk').resolveLaunch(bin, args);
  if (!launch) { if (cleanupFile) try { fs.unlinkSync(cleanupFile); } catch {} return null; }
  let raw = '';
  try {
    raw = await new Promise(res => {
      const child = require('child_process').execFile(launch.file, launch.args, { cwd: tmpdir, env, timeout: 60000, windowsHide: true },
        (err, stdout) => res(err ? '' : String(stdout)));
      // Non-interactive CLIs read piped stdin even with a prompt argument. Signal EOF so they can finish.
      child.stdin?.end();
    });
  } finally {
    if (cleanupFile) try { fs.unlinkSync(cleanupFile); } catch {}
  }
  let out = raw;
  if (mode === 'opencode-json' || mode === 'zcode-json') {
    let textParts = '';
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      let ev; try { ev = JSON.parse(trimmed); } catch { continue; }
      if (mode === 'opencode-json') {
        if (ev.type === 'text' && ev.part?.text) textParts += ev.part.text;
        else if (ev.type === 'session.text.ended' && ev.data?.text) textParts += ev.data.text;
      } else if (ev.type === 'model.streaming' && ev.payload?.kind === 'text_delta' && ev.payload.delta) {
        textParts += ev.payload.delta;
      }
    }
    if (textParts.trim()) out = textParts;
  }
  const clean = out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
  const lines = clean.split('\n').map(l => l.trim()).filter(Boolean);
  const title = (lines.pop() || '').replace(/^["'`*#\s]+|["'`*.\s]+$/g, '');
  return title && title.length <= 80 ? title : null;
});
ipcMain.handle('terminal:session-context', (event, id, sessionId) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized chat target');
  return require('./session-context').attachSessionContext({sessionId,
    getTarget: () => { const terminal=ptys.get(id); return terminal && {token:terminal,info:runningProcessInfo(terminal.pid)}; },
    write: (terminal,text) => terminal.write(text) });
});
ipcMain.handle('terminal:workspace-context', (event, id, context) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized chat target');
  return require('./session-context').attachWorkspaceContext({context,
    getTarget: () => { const terminal=ptys.get(id); return terminal && {token:terminal,info:runningProcessInfo(terminal.pid)}; },
    write: (terminal,text) => terminal.write(text) });
});
let defaultShellId = '';
ipcMain.on('shell:set-default', (_e, id) => { defaultShellId = String(id || ''); });
ipcMain.handle('shell:list', async () => (await listShellsFresh()).map(({ id, label }) => ({ id, label })));
// Settings > Terminal > SSH hosts. These write ~/.ssh/config, so only the app window may call them.
const sshSettings = fn => (event, ...args) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
  return fn(...args);
};
ipcMain.handle('ssh:hosts', sshSettings(() => sshHostList()));
ipcMain.handle('ssh:save-host', sshSettings((host, oldName) => saveSshHost(host, typeof oldName === 'string' ? oldName : '')));
ipcMain.handle('ssh:remove-host', sshSettings(name => removeSshHost(String(name || ''))));
ipcMain.handle('ssh:test-host', sshSettings(name => testSshHost(String(name || ''))));

// At launch: start the shells the page is about to restore, so their startup files run while it loads instead of after.
// createTerminal hands one over when its tab asks for the same shell in the same folder, else starts the right one.
function startShellsEarly() {
  try {
    const state = readConfigFile(currentStatePath()), ws = state?.workspaces?.find(w => w.id === state.activeWsId);
    if (!ws) return;
    if (typeof state.defaultShell === 'string') defaultShellId = state.defaultShell;
    const visit = node => {
      if (node?.type === 'split') node.children?.forEach(visit);
      const tab = node?.type === 'group' && node.terminals?.find(t => t.id === node.activeTermId);
      if (tab && !tab.type && !tab.threadHistory && !tab.dead && early.size < 4 && !/^ssh:/.test(tab.shell || defaultShellId)) {
        createTerminal(null, { id: tab.id, cols: 80, rows: 24, cwd: tab.cwd || null, shell: tab.shell || null }, true);
      }
    };
    visit(ws.layout);
  } catch (err) { console.error('[pty] early start:', err); }
}

function createTerminal(_e, { id, cols, rows, cwd, argv, executable, replaceIdle, replaceClaude, returnToShell, inheritFromId, shell: shellId, restoreOnly, provider, openCodeV2, secretGrant }, startEarly = false) {
  const ahead = early.get(id);
  if (restoreOnly === true && ptys.has(id) && !ahead) return true;
  let startup;
  try {
    let secretEnv = null;
    if (secretGrant !== undefined) {
      secretEnv = getSecretStore().consumeGrant(secretGrant);
      if (!secretEnv) return false;
    }
    if (replaceIdle && ptys.has(id) && !canReplaceSession(runningProcessInfo(ptys.get(id).pid), replaceClaude === true)) return false;
    if (ptys.has(id) && !ahead) {
      // Replace old PTY — remove exit listener first to avoid sending
      // terminal:exit to a renderer about to reuse this id
      const old = ptys.get(id);
      try { old.kill(); } catch {}
      ptyFlow.get(id)?.stop(); ptyFlow.delete(id); // don't leave the replaced PTY's stall timer counting
      ptys.delete(id);
      notifyBusy.delete(id);
      ptyIO.delete(id); _fgMemo.delete(id);
    }
    let spawnCwd = processWorkingDirectory(ptys.get(inheritFromId)?.pid) || cwd || undefined;
    const homeDir = require('os').homedir();
    const cwdRequested = !!spawnCwd;
    if (spawnCwd && typeof spawnCwd === 'string') {
      spawnCwd = spawnCwd.trim().replace(/^["']|["']$/g, '');
      if (spawnCwd === '~') {
        spawnCwd = homeDir;
      } else if (spawnCwd.startsWith('~/') || spawnCwd.startsWith('~\\')) {
        spawnCwd = path.join(homeDir, spawnCwd.slice(2));
      }
      try {
        if (!fs.statSync(spawnCwd).isDirectory()) spawnCwd = homeDir;
      } catch {
        spawnCwd = homeDir;
      }
    } else {
      // No cwd requested (or empty): start in the user's home directory.
      // Leaving this undefined would inherit the Electron main-process cwd,
      // which on Windows is inside LocalAppData instead of ~.
      spawnCwd = homeDir;
    }
    // A tab opened with a specific shell (tab bar menu): only ids of detected shells resolve.
    const profile = executable || argv?.length ? null : findShell(typeof shellId === 'string' ? shellId : '') || findShell(defaultShellId);
    const ssh = profile?.ssh ? sshLaunch(profile.ssh, id) : null;
    const shell = ssh?.command || profile?.command || process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/bash');
    // An agent the chat starts gets its provider's env vars and launch arguments (Settings > Providers).
    const agent = executable && typeof provider === 'string' ? provider : null;
    const env = agent ? providers.envFor(agent, terminalEnv()) : terminalEnv();
    if (agent) argv = [...(argv || []), ...providers.argsFor(agent)];
    if (agent === 'opencode' && openCodeV2) ({ argv, config: env.OPENCODE_CONFIG_CONTENT } = require('./opencode-v2').tuiLaunch(argv, env.OPENCODE_CONFIG_CONTENT));
    // The shell this tab restores may have been started at launch, before the page was up (startShellsEarly).
    const plain = !executable && !argv?.length && !ssh && !secretEnv, key = plain ? `${shell}\0${spawnCwd}` : null;
    if (ahead) {
      early.delete(id);
      clearTimeout(ahead.timer);
      const t = ptys.get(id);
      if (t && ahead.key === key) {
        if (cols && rows && (t.cols !== cols || t.rows !== rows)) try { t.resize(cols, rows); } catch {}
        ahead.show();
        return true;
      }
      if (t) { ptys.delete(id); ptyFlow.get(id)?.stop(); ptyFlow.delete(id); ptyIO.delete(id); try { t.kill(); } catch {} }
    }
    startup = executable || argv?.length || ssh ? { args: [], env: {}, tmpDir: null } : prepareShellStartup(shell, env);
    const shellArgs = ssh ? ssh.args : [...(profile?.args || []), ...(!cwdRequested && profile?.homeArgs || []), ...startup.args];
    pty ??= require('node-pty');
    const t = pty.spawn(resolveExecutable(executable || shell), argv && argv.length ? argv : shellArgs, {
      name: 'xterm-256color',
      cols: cols || 80,
      rows: rows || 24,
      cwd: spawnCwd,
      env: { ...env, ...startup.env, ...(secretEnv || {}), ...paneEnv(id, { ...env, ...startup.env }) },
    });
    if (ssh) t.tvSshKill = ssh.killArgs;
    if (profile?.id?.startsWith('wsl:')) t.tvWsl = { distro: profile.id.slice(4), pane: id };
    ptys.set(id, t);
    // Explicit launches can finish without input. An interactive shell has to
    // receive a submitted command before its foreground processes count.
    ptyIO.set(id, { hasCommand: !!(executable || argv?.length) });
    // Batching, flow control and skipping of output nobody can see: pty-flow.js.
    let waiting = startEarly ? [] : null; // output of a shell whose tab isn't there yet
    const flow = createPtyFlow(t, {
      send: data => {
        if (waiting) { waiting.push(data); return; }
        const io = ptyIO.get(id);
        if (io) { io.out = Date.now(); io.seq = (io.seq || 0) + 1; } // seq lets the notify tick see output that lands in the same ms
        sendToRenderer('terminal:data', { id, data });
      },
      keepLines: () => scrollbackLines && t.rows + scrollbackLines + 1,
    });
    ptyFlow.set(id, flow);
    if (startEarly) {
      early.set(id, { key, show() { const output = waiting; waiting = null; for (const data of output) sendToRenderer('terminal:data', { id, data }); },
        timer: setTimeout(() => { early.delete(id); if (ptys.get(id) === t) { ptys.delete(id); try { t.kill(); } catch {} } }, 20000) }); // its tab never came
    }
    onPtyText(t, data => { if (ptys.get(id) === t) flow.data(data); });
    let exited = false;
    const finishExit = (exitCode) => {
      if (exited) return;
      exited = true;
      unwatchPtyExit(id, t);
      if (startup.tmpDir) {
        try { fs.rmSync(startup.tmpDir, { recursive: true, force: true }); } catch {}
      }
      if (ptys.get(id) === t) flow.end(); else flow.stop();
      if (ptyFlow.get(id) === flow) ptyFlow.delete(id);
      if (ptys.get(id) !== t) return;
      notifyBusy.delete(id); ptyIO.delete(id); _fgMemo.delete(id);
      ptys.delete(id);
      // Only natural agent exit returns to a shell. Close/replacement removes
      // this PTY from the map, so its stale exit callback cannot resurrect it.
      if (executable && returnToShell === true) {
        // Tell the renderer now: the 1.5s foreground-process poll is too slow to drop the thread's
        // agent highlight and icon after the CLI quits.
        sendToRenderer('terminal:agent-exit', { id, name: executable });
        if (createTerminal(_e, {
          id, cols: t.cols || cols, rows: t.rows || rows, cwd: spawnCwd,
        })) return;
      }
      sendToRenderer('terminal:exit', { id, code: exitCode });
    };
    t.onExit(({ exitCode }) => finishExit(exitCode));
    // ConPTY can lag a second or more behind the shell process actually dying
    // (`exit` in a plain tab hung before closing): the tab only closes on this
    // event, so watch the pid itself and finish as soon as it is gone. The
    // real onExit stays as the backstop (and supplies the exit code); a dead
    // pid found here exits with code -1, which only an agent-kept pane shows.
    // Windows only (ConPTY); shared single timer instead of one per PTY.
    watchPtyExit(id, t, finishExit);

    return true;
  } catch (err) {
    if (startup?.tmpDir) {
      try { fs.rmSync(startup.tmpDir, { recursive: true, force: true }); } catch {}
    }
    console.error('[pty] create failed:', err);
    return false;
  }
}
const early = new Map(); // id → a shell started before its tab existed: { key, show, timer }
let scrollbackLines = 0; // the longest history any terminal keeps; 0 until the renderer says (nothing is skipped then)
// OpenCode 2.x's TUI flags differ from 1.x's (createTerminal translates them). Cached per binary until it changes.
const openCodeMajors = new Map();
async function openCodeIsV2(bin) {
  let key; try { key = `${bin}:${fs.statSync(resolveExecutable(bin)).mtimeMs}`; } catch { return false; }
  if (!openCodeMajors.has(key)) openCodeMajors.set(key, providers.agentVersion(bin, terminalEnv()).then(v => parseInt(v) >= 2, () => false));
  return openCodeMajors.get(key);
}
// Everything a pane starts inherits its id: the task manager finds a pane's processes by it, detached ones too. WSL passes
// a Windows variable on to Linux only when WSLENV names it. (Kept inside the slice test-history-terminal.js evaluates.)
function paneEnv(id, env) {
  return { TERMINALVIBE_PANE_ID: id, ...(agentControl ? { TERMINALVIBE_CONTROL_FILE: agentControl.file } : {}),
    ...(process.platform === 'win32' ? { WSLENV: [env.WSLENV, 'TERMINALVIBE_PANE_ID'].filter(Boolean).join(':') } : {}) };
}
const exitWatchers = new Map(); // id -> { t, finishExit }
let _exitWatchTimer = null;
function watchPtyExit(id, t, finishExit) {
  if (process.platform !== 'win32') return;
  exitWatchers.set(id, { t, finishExit });
  if (_exitWatchTimer) return;
  _exitWatchTimer = setInterval(() => {
    for (const [wid, entry] of exitWatchers) {
      if (ptys.get(wid) !== entry.t) { exitWatchers.delete(wid); continue; }
      if (!entry.t.pid || entry.t.pid <= 1) continue;
      let alive = true;
      try { process.kill(entry.t.pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; }
      if (!alive) { exitWatchers.delete(wid); try { entry.finishExit(-1); } catch {} }
    }
    if (exitWatchers.size === 0) { clearInterval(_exitWatchTimer); _exitWatchTimer = null; }
  }, 250);
  _exitWatchTimer.unref?.();
}
function unwatchPtyExit(id, t) {
  const cur = exitWatchers.get(id);
  if (cur && cur.t === t) exitWatchers.delete(id);
  if (exitWatchers.size === 0 && _exitWatchTimer) { clearInterval(_exitWatchTimer); _exitWatchTimer = null; }
}
ipcMain.handle('terminal:create', async (e, spec) => {
  const s = spec ? { ...spec } : {};
  if (s.provider === 'opencode' && s.executable) s.openCodeV2 = await openCodeIsV2(s.executable);
  if (s.acpResume && typeof s.provider === 'string') {
    try {
      const reg = require('./acp-registry');
      const env = providers.envFor(s.provider, terminalEnv());
      let bin = s.executable;
      if (!bin) {
        const cfg = providers.load()[s.provider];
        if (cfg?.source) {
          const launch = await reg.resolveLaunch({ ...cfg, agentId: cfg.agentId || s.provider }, env, { prepare: false });
          if (launch?.file) bin = launch.file;
        }
      }
      if (bin) {
        s.executable = bin;
        const flags = await reg.detectCliResumeFlags(bin, env);
        const extra = reg.buildCliResumeArgs(flags, s.acpResume);
        if (extra.length) s.argv = [...(s.argv || []), ...extra];
      }
    } catch {}
  }
  return createTerminal(e, s);
});
ipcMain.on('terminal:resize', (_e, opts) => {
  const { id, cols, rows } = opts || {};
  const t = ptys.get(id);
  if (t) { try { t.resize(cols, rows); } catch {} }
});
ipcMain.on('terminal:write', (_e, opts) => {
  const { id, data } = opts || {};
  const t = ptys.get(id);
  if (!t) return;
  try {
    const input = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
    t.write(input);
    const io = ptyIO.get(id) || {};
    io.in = Date.now();
    if (input.includes(13) || input.includes(10)) io.hasCommand = true;
    ptyIO.set(id, io);
  } catch {}
});
// xterm parsed `n` chars of this terminal's output (see pty-flow.js).
ipcMain.on('terminal:ack', (_e, opts) => { const { id, n } = opts || {}; ptyFlow.get(id)?.ack(n); });
ipcMain.on('terminal:close', (_e, id) => {
  _secretStore?.revokePane(id);
  chatSdk?.stop(id); // a Chat tab's agent session goes with its tab (no-op until chat is first used)
  notifyBusy.delete(id); ptyIO.delete(id); _fgMemo.delete(id);
  const t = ptys.get(id);
  if (t) { try { t.kill(); } catch {} ptys.delete(id); }
  ptyFlow.get(id)?.stop(); ptyFlow.delete(id);
  if (t) unwatchPtyExit(id, t);
  if (t?.tvSshKill) require('child_process').execFile(resolveExecutable('ssh'), t.tvSshKill, { timeout: 15000, windowsHide: true }, () => {});
});
// Is this process still alive? Instant, unlike the cached Windows process table.
ipcMain.handle('process:alive', (_e, pid) => { try { return Number.isInteger(pid) && pid > 1 && process.kill(pid, 0); } catch (err) { return err.code === 'EPERM'; } });
// Release the identified Codex conversation before retrying in the requesting terminal.
ipcMain.handle('agent:release-session', async (event, sessionId, tabId) => {
  if (event.sender !== mainWindow?.webContents) return false;
  const terminal = ptys.get(tabId);
  if (!terminal) return false;
  return require('./release-session').releaseSession(sessionId, terminal.pid, () => ptys.get(tabId) === terminal);
});
// Chat input suggestions: the chat folder's files/folders (@) and the agent's slash commands (/).
ipcMain.handle('chat:files', (_e, cwd) => require('./chat-complete').listFiles(cwd));
ipcMain.handle('chat:commands', (_e, harness, cwd) => require('./chat-complete').listCommands(harness, cwd, undefined, providers.envFor(harness, terminalEnv())));
// The model/effort of an agent started by hand in a terminal (its flags, else its config).
ipcMain.handle('terminal:agent-settings', (_e, id, harness) => {
  const t = ptys.get(id);
  return t ? require('./agent-settings').ptyAgentSettings(harness, t.pid) : {};
});
// The renderer asks for every tab every 1-1.5s. A pane's foreground process only changes around input or output
// (a command starts on Enter, its exit redraws the prompt), so a quiet pane gets its last answer (re-read every 10s).
const _fgMemo = new Map(); // termId -> { t, io, at, info }
ipcMain.handle('terminal:hasRunningProcess', (_e, id, fresh) => {
  const t = ptys.get(id);
  if (!t) { _fgMemo.delete(id); return { running: false, name: null }; }
  if (fresh) return runningProcessInfoFresh(t.pid, t.tvWsl);
  const io = ptyIO.get(id) || {}, ioKey = `${io.in}|${io.out}|${io.seq}`, m = _fgMemo.get(id), now = Date.now();
  if (m && m.t === t && m.io === ioKey && now - m.at < 10000) return m.info;
  const info = runningProcessInfo(t.pid, { memo: true });
  _fgMemo.set(id, { t, io: ioKey, at: now, info });
  return info;
});
// Chat tabs' Claude Code / Codex sessions, driven through their structured protocols (chat-sdk.js).
// chat-sdk (+ delegate-mcp/openui-prompt it pulls) loads on first chat use only: thin handlers for
// its channels are registered at startup and delegate to the real ones, which register() captures
// into a shim map on load, so no channel is ever registered twice. Until then chatSdk is null and
// the session lookups/stops above are no-ops (a chat that never started has no session anyway).
let chatSdk = null;
const chatHandlers = new Map();
function loadChatSdk() {
  if (!chatSdk) {
    chatSdk = require('./chat-sdk');
    chatSdk.register({ handle: (channel, fn) => chatHandlers.set(channel, fn) }, {
      send: sendToRenderer, version: app.getVersion(), dataDir: CONFIG_DIR, openCodeIsV2,
      env: (key, harness) => { const env = providers.envFor(harness, terminalEnv()); return { ...env, ...paneEnv(key, env) }; },
      args: harness => providers.argsFor(harness),
    });
  }
  return chatSdk;
}
for (const channel of ['chat-sdk:models', 'chat-sdk:model-efforts', 'chat-sdk:skills', 'chat-sdk:start', 'chat-sdk:send', 'chat-sdk:interrupt', 'chat-sdk:stop-task', 'chat-sdk:respond', 'chat-sdk:set-access', 'chat-sdk:stop', 'chat-sdk:status']) {
  ipcMain.handle(channel, (e, ...args) => { loadChatSdk(); return chatHandlers.get(channel)(e, ...args); });
}
// Settings > Providers (providers.js).
ipcMain.handle('providers:status', (_e, names) => providers.status(names, terminalEnv()));
ipcMain.handle('providers:check-updates', () => providers.checkUpdates(terminalEnv()));
ipcMain.handle('providers:update-agent', (e, id) => providers.updateAgent(id, terminalEnv(), progress => {
  if (!e.sender.isDestroyed()) e.sender.send('providers:update-progress', { id, ...progress });
}));
ipcMain.handle('providers:save', (_e, config) => providers.save(config));
// The ACP Registry (acp-registry.js): search the dynamic index, prepare (install) a distribution.
ipcMain.handle('acp-registry:search', async (_e, query) => require('./acp-registry').search(String(query || ''), Infinity)); // the whole registry; the dialog pages it
ipcMain.handle('acp-registry:icon', async (_e, url) => {
  // The dialog inlines registry logos (they are monochrome currentColor glyphs; as <img> they would
  // render black). Only the registry CDN's own SVGs, size-capped.
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' || u.hostname !== 'cdn.agentclientprotocol.com' || !u.pathname.endsWith('.svg')) return null;
    const response = await fetch(u, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return null;
    const text = await response.text();
    return text.length <= 256 * 1024 && text.includes('<svg') ? text : null;
  } catch { return null; }
});
ipcMain.handle('acp-registry:prepare', async (e, settings) => {
  const agentId = String(settings?.agentId || settings?.id || '');
  return require('./acp-registry').prepare(settings || {}, terminalEnv(), progress => {
    if (!e.sender.isDestroyed()) e.sender.send('acp-registry:progress', { agentId, ...progress });
  });
});
ipcMain.handle('acp-registry:login', (_e, settings) => require('./acp-registry').login(settings || {}, terminalEnv()));
ipcMain.on('terminal:kill-all', () => {
  clearPendingSecrets();
  _secretStore?.clear();
  chatSdk?.stopAll();
  notifyBusy.clear(); ptyIO.clear();
  // A flow-paused PTY stops draining ConPTY output, and closing a pseudo-console whose output isn't drained can block.
  for (const t of ptys.values()) { try { t.resume(); } catch {} try { t.kill(); } catch {} }
  ptys.clear();
});

// ── Notify when a command or an agent response finishes ──
// Reuses runningProcessInfo() (proc.js): a terminal is "busy" while a real
// process owns the foreground group, "idle" when back at the shell prompt.
// Agent turns: Codex by output going quiet (finish-notify.js), Claude Code by
// its terminal title in the renderer (setupTerminalTitles).
// Main only detects; the renderer decides if you're looking at that tab and
// plays the sound / shows the notification. Opt-in via Settings → Advanced
// "Notify when a command or agent finishes" (state.json).
const notifyBusy = new Map(); // termId -> { wasBusy, name, agentSince }
const ptyIO = new Map();      // termId -> { out, in, hasCommand }
let _finishStep = null; // finish-notify loads on the first live tick, not at boot
// Re-parse state.json only when its mtime changes, and stat at most once per
// NOTIFY_STAT_TTL (this tick runs every second). _notifyCache/NOTIFY_STAT_TTL
// are declared above config:writeState so settings writes update it instantly.
function notifyEnabled() {
  const fp = currentStatePath();
  const now = Date.now();
  if (_notifyCache.path === fp && now - _notifyCache.checkedAt < NOTIFY_STAT_TTL) return _notifyCache.enabled;
  let mtime = 0;
  try { mtime = fs.statSync(fp).mtimeMs; } catch { _notifyCache = { path: fp, mtime: 0, checkedAt: now, enabled: false }; return false; }
  if (_notifyCache.path !== fp || _notifyCache.mtime !== mtime) {
    const state = readConfigFile(fp);
    // Default ON to match the Settings toggle (absent key ≠ disabled).
    _notifyCache = { path: fp, mtime, checkedAt: now, enabled: !!state && state.notifyOnCommandFinish !== false };
  } else {
    _notifyCache.checkedAt = now;
  }
  return _notifyCache.enabled;
}
// Perf: this tick used to re-read /proc for every PTY every second — the bulk
// of main-process idle CPU. Gate per PTY: tick only when output/input changed
// since the last tick (a finish or prompt redraw always emits output), when
// an agent-quiet detection is pending (cur.agentSince), or while a busy
// command might still finish silently within 30s of its last output. A PTY
// silent >30s with no agent marked running is skipped entirely until its
// next output/input wakes it. Per-pane visibility is the renderer's call on
// the 'terminal:finished' event (see above); main has no visibility signal,
// so activity — not visibility — is the gate here. Snapshots live on cur.
const NOTIFY_SILENT_SKIP_MS = 30000;
setInterval(() => {
  if (ptys.size === 0) return;
  if (!notifyEnabled()) return;
  const finishStep = _finishStep ??= require('./finish-notify').finishStep;
  const now = Date.now();
  beginProcTick(); // one stat/cmdline read per pid for the whole tick
  try {
    for (const [id, t] of ptys) {
      const cur = notifyBusy.get(id) || { wasBusy: false, name: null, agentSince: 0 };
      notifyBusy.set(id, cur);
      const io = ptyIO.get(id) || {};
      const outAt = io.out || 0, inAt = io.in || 0, seq = io.seq || 0;
      const changed = !cur._ticked || cur._out !== outAt || cur._in !== inAt || cur._seq !== seq;
      const agentRunning = !!cur.agentSince; // finishStep marked a Codex turn awaiting quiet
      const silentMs = outAt ? now - outAt : Infinity;
      if (!changed && !agentRunning && !(cur.wasBusy && silentMs <= NOTIFY_SILENT_SKIP_MS)) continue;
      cur._ticked = true; cur._out = outAt; cur._in = inAt; cur._seq = seq;
      const event = finishStep(cur, runningProcessInfo(t.pid, { memo: true }), io, now);
      if (event) sendToRenderer('terminal:finished', { id, ...event });
    }
  } catch (err) { console.error('[notify] tick failed:', err); } finally { endProcTick(); }
}, 1000);

// Bring the sender's window to front (notification click).
ipcMain.on('window:focus', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
});

// ── IPC: native browser tab views (WebContentsView) ──
// <webview> guests hard-lock at 150px height in this Electron build; a native
// WebContentsView is owned here in main, placed by renderer-reported bounds.
const bviews = new Map(); // id -> WebContentsView
const bviewOwner = new WeakMap(); // guest webContents -> id
ipcMain.handle('browser:read', async (event, id, options = {}) => {
  const guest = execGuestView(event, id);
  const snapshot = require('../browser-snapshot');
  const src = snapshot._tvSrc || (snapshot._tvSrc = snapshot.toString());
  const payload = JSON.stringify(options);
  const key = '__tvSnap2';
  if (guest._tvSnapReady) {
    const hit = await execGuest(guest, `(p=>{try{const r=window.${key};return r?Promise.resolve(p.settle&&(window.__tvSettle?window.__tvSettle(p.settle):new Promise(d=>setTimeout(d,25)))).then(()=>r(document,p)).catch(e=>({__tvError:String(e&&e.stack||e)})):{__tvInit:1}}catch(e){return{__tvError:String(e&&e.stack||e)}}})(${payload})`, 30000);
    if (!hit || hit.__tvInit !== 1) return hit;
  }
  const out = await execGuest(guest, `(p=>{try{const f=(${src});window.${key}=f;return Promise.resolve(p.settle&&(window.__tvSettle?window.__tvSettle(p.settle):new Promise(d=>setTimeout(d,25)))).then(()=>f(document,p)).catch(e=>({__tvError:String(e&&e.stack||e)}))}catch(e){return{__tvError:String(e&&e.stack||e)}}})(${payload})`, 30000);
  guest._tvSnapReady = true;
  if (!guest._tvCacheHooked) {
    guest._tvCacheHooked = true;
    const clear = () => { guest._tvSnapReady = false; guest._tvActReady = false; };
    guest.on?.('did-navigate', clear);
    guest.on?.('dom-ready', clear);
  }
  return out;
});
ipcMain.handle('browser:act', async (event, id, act = {}) => {
  const guest = execGuestView(event, id);
  const actOnBrowserPage = require('../browser-act');
  if (act?.phase === 'waitUntil') {
    // waitFor.until: evaluate an expression in the guest until truthy or timeout,
    // polled inside one injected program (~8ms) instead of repeated host polls.
    const build = actOnBrowserPage.browserWaitUntilProgram;
    if (typeof build !== 'function') throw new Error('The running page lacks waitFor until support; restart the Electron app to load the update.');
    if (typeof act.until !== 'string' || !act.until.trim() || act.until.length > 10000) throw new Error('waitUntil needs an until expression (max 10000 chars)');
    const ms = Math.max(0, Math.min(15000, Number.isFinite(act.timeoutMs) ? act.timeoutMs : 5000));
    const res = await execGuest(guest, build(act.until, ms), Math.max(1000, ms + 5000));
    if (res && typeof res.__tvError === 'string') throw new Error(res.__tvError);
    return res;
  }
  const src = actOnBrowserPage._tvSrc || (actOnBrowserPage._tvSrc = actOnBrowserPage.toString());
  const payload = JSON.stringify(act);
  const key = '__tvAct2';
  const gesture = ['click', 'dblclick', 'mouseDown', 'mouseUp', 'drag', 'wheel', 'press', 'keyDown', 'keyUp', 'paste', 'select', 'check', 'upload'].includes(act?.action)
    || (act?.action === 'type' && act?.submit === true);
  if (guest._tvActReady) {
    const hit = await execGuest(guest, `(p=>{try{const r=window.${key};return r?Promise.resolve(p.settle&&(window.__tvSettle?window.__tvSettle(p.settle):new Promise(d=>setTimeout(d,25)))).then(()=>r(document,p)).catch(e=>({__tvError:String(e&&e.stack||e)})):{__tvInit:1}}catch(e){return{__tvError:String(e&&e.stack||e)}}})(${payload})`, 120000, gesture);
    if (!hit || hit.__tvInit !== 1) return hit;
  }
  const out = await execGuest(guest, `(p=>{try{const f=(${src});window.${key}=f;return Promise.resolve(p.settle&&(window.__tvSettle?window.__tvSettle(p.settle):new Promise(d=>setTimeout(d,25)))).then(()=>f(document,p)).catch(e=>({__tvError:String(e&&e.stack||e)}))}catch(e){return{__tvError:String(e&&e.stack||e)}}})(${payload})`, 120000, gesture);
  guest._tvActReady = true;
  if (!guest._tvCacheHooked) {
    guest._tvCacheHooked = true;
    const clear = () => { guest._tvSnapReady = false; guest._tvActReady = false; };
    guest.on?.('did-navigate', clear);
    guest.on?.('dom-ready', clear);
  }
  return out;
});
// Run a program in a guest with a hard timeout (a busy-looping page must fail fast with an
// actionable error instead of hanging the RPC until the outer dispatch timeout). Declared
// between the handlers above so slice-based tests that extract from 'browser:read' include them.
async function execGuest(wc, program, timeoutMs = 15000, userGesture = false) {
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page is not ready');
  const ms = Math.max(100, Math.min(120000, Number.isFinite(timeoutMs) ? timeoutMs : 15000));
  let timer = 0;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`Browser evaluate timed out after ${ms}ms; the guest page may be busy or navigated away`)), ms); });
  // A page that goes away while the code runs never answers: fail once the new one is up
  // (plus a moment for a reply already on its way) instead of waiting out the timeout.
  let onNav, navTimer = 0;
  const lost = new Promise((_, rej) => {
    onNav = () => { navTimer = setTimeout(() => rej(new Error('The page changed during the call; run it again on the new page')), 100); };
    wc.on?.('did-navigate', onNav);
  });
  try {
    return await Promise.race([wc.executeJavaScript(program, userGesture), timeout, lost]);
  } catch (err) {
    if (/timed out/.test(err.message) && await require('./browser-input').unfreeze?.(wc)) throw new Error(`The code never ended and froze the page for ${ms}ms, so it was killed (the page works again). Look for a loop whose end condition is never met.`);
    throw err;
  } finally { clearTimeout(timer); clearTimeout(navTimer); wc.off?.('did-navigate', onNav); }
}
function execGuestView(event, target) {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized browser actor');
  let wc = null;
  if (typeof target === 'string') wc = bviews.get(target)?.webContents || null;
  else if (target && typeof target === 'object') {
    if (typeof target.viewId === 'string') wc = bviews.get(target.viewId)?.webContents || null;
    else if (Number.isInteger(target.webContentsId)) wc = webContents.fromId(target.webContentsId) || null;
  }
  if (!wc || wc.isDestroyed()) throw new Error('Browser page is not ready');
  return wc;
}
ipcMain.handle('browser:evaluate', async (event, target, expression, timeoutMs) => {
  const wc = execGuestView(event, target);
  if (typeof expression !== 'string' || !expression.length) throw new Error('evaluate needs an expression string');
  const actOnBrowserPage = require('../browser-act');
  const build = actOnBrowserPage.browserEvalProgram;
  if (typeof build !== 'function') throw new Error('The running page lacks browserEvaluate support; restart the Electron app to load the update.');
  const res = await execGuest(wc, build(expression, true), timeoutMs === undefined ? 15000 : timeoutMs);
  if (res && typeof res.__tvError === 'string') throw new Error(res.__tvError);
  if (!res || res.__tvOk !== true) throw new Error('Browser evaluate returned no result');
  return res;
});
// Keys pressed inside a <webview> guest never reach the renderer's keydown
// listeners, so app shortcuts (pushed here by the renderer) are matched on the
// guest and replayed in the main window.
let browserShortcuts = [];
ipcMain.on('browser:shortcuts', (_e, list) => { browserShortcuts = Array.isArray(list) ? list : []; });
// While an agent workflow owns a browser page (renderer-pushed blocked state), the
// user's physical keys must never reach the guest: injected agent clicks grab the
// guest's OS focus, which would merge the user's typing into the agent's page.
// The guest before-input-event guards below swallow such keys from the guest and
// deliver them to the host renderer (the user's own pane) instead; the agent's
// synthetic keys (browser-input.js send sentinel) pass through untouched.
// Forwarded keys are delivered on setImmediate, NOT synchronously inside the
// guest's before-input-event: reentrant sendInputEvent during the guest's input
// dispatch corrupts the forwarded event in the host (spurious Alt/ArrowLeft
// keydowns — verified empirically). Queued FIFO, copied fields (Electron may
// reuse the Input object after the handler returns).
const guestKeyForwardQueue = [];
let guestKeyForwardScheduled = false;
function forwardGuestKeyToHost(wc, input) {
  guestKeyForwardQueue.push({
    wc,
    input: {
      type: input.type, key: input.key, code: input.code, keyCode: input.keyCode,
      modifiers: input.modifiers ? [...input.modifiers] : [],
      control: input.control, alt: input.alt, meta: input.meta, shift: input.shift,
    },
  });
  if (guestKeyForwardScheduled) return;
  guestKeyForwardScheduled = true;
  setImmediate(() => {
    guestKeyForwardScheduled = false;
    const batch = guestKeyForwardQueue.splice(0, guestKeyForwardQueue.length);
    for (const item of batch) deliverForwardedGuestKey(item.wc, item.input);
  });
}
function deliverForwardedGuestKey(wc, input) {
  let host = wc?.hostWebContents;
  if (!host || host.isDestroyed()) { try { host = BrowserWindow.fromWebContents(wc)?.webContents; } catch {} }
  if (!host || host.isDestroyed()) return;
  // No host.focus() here either: focus is restored by the renderer's surface
  // blur + refocus (and focusing during guest input dispatch retargets keys).
  const mods = input.modifiers || [];
  // before-input-event's Input carries key/code but no keyCode, and sendInputEvent
  // without one mis-maps (verified: 'z' arrived as Alt). Translate via
  // browser-input's resolveKey, the same mapping agent keys use.
  let keyCode = input.keyCode, text = null;
  try { const rk = browserInputMod().resolveKey(input.key || ''); keyCode = rk.keyCode || keyCode; text = rk.text; } catch {}
  try { host.sendInputEvent({ type: input.type, keyCode, key: input.key, code: input.code, modifiers: mods }); } catch { return; }
  // keyDown alone inserts no text; mirror browser-input's char synthesis so host
  // text fields receive the character (xterm drives off keyDown either way).
  if (input.type === 'keyDown' && text && !input.control && !input.meta && !input.alt) {
    try { host.sendInputEvent({ type: 'char', keyCode: text, modifiers: mods }); } catch {}
  }
}
function blockedGuestKeyGuard(wc, event, input) {
  const mod = _browserInputMod;
  if (mod?.isSyntheticDispatch?.(wc)) return false; // agent's own keys: pass
  if (mod?.isAgentBlocked?.(wc) && (input.type === 'keyDown' || input.type === 'keyUp')) {
    event.preventDefault();
    forwardGuestKeyToHost(wc, input);
    return true;
  }
  return false;
}
// The app's cover takes the user's mouse before it gets to a locked page. A page in fullscreen is above the cover.
function blockedGuestMouseGuard(wc, event) {
  const mod = _browserInputMod;
  if (mod?.isAgentBlocked?.(wc) && !mod.isSyntheticDispatch(wc) && !mod.isAgentInputRunning(wc)) event.preventDefault();
}
let _browserInputMod = null;
const browserInputMod = () => _browserInputMod ??= require('./browser-input');
function resolveAgentGuest(event, target) {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized browser actor');
  if (target && typeof target === 'object') {
    if (Number.isInteger(target.webContentsId)) {
      const wc = webContents.fromId(target.webContentsId);
      if (wc && !wc.isDestroyed() && wc.getType() === 'webview' && wc.hostWebContents?.id === event.sender.id) return wc;
      throw new Error('Browser page is not ready');
    }
    if (typeof target.viewId === 'string') {
      const wc = bviews.get(target.viewId)?.webContents;
      if (wc && !wc.isDestroyed()) return wc;
      throw new Error('Browser page is not ready');
    }
  }
  throw new Error('Invalid browser input target');
}
// Streams what the input layer does to the renderer's agent cursor.
function cursorStream(sender, target) {
  const targetKey = Number.isInteger(target?.webContentsId)
    ? { webContentsId: target.webContentsId }
    : { viewId: target?.viewId };
  let pending = null, flushTimer = 0, lastSentAt = 0;
  const sendNow = ev => {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    pending = null;
    lastSentAt = Date.now();
    if (!sender.isDestroyed()) sender.send('browser:cursor-event', { target: targetKey, ...ev });
  };
  const emit = ev => {
    if (sender.isDestroyed()) return;
    // Drag/move progress events are already 12ms-throttled in browser-input.js; send them
    // immediately so the cursor stays locked to the live stroke with sub-frame latency.
    const urgent = ev.kind === 'dragStart' || ev.kind === 'dragMove' || ev.kind === 'dragEnd'
      || ev.kind === 'moveStart' || ev.kind === 'moveStep' || ev.kind === 'moveEnd'
      || ev.kind === 'mouseDown' || ev.kind === 'mouseUp' || ev.kind === 'release';
    const now = Date.now();
    if (urgent || now - lastSentAt >= 12) {
      sendNow(ev);
    } else {
      pending = ev;
      if (!flushTimer) flushTimer = setTimeout(() => { if (pending) sendNow(pending); }, 12);
    }
  };
  const flush = () => {
    if (pending) sendNow(pending);
    else if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
  };
  return { emit, flush };
}
ipcMain.handle('browser:input', async (event, target, op) => {
  const wc = resolveAgentGuest(event, target);
  const { emit, flush } = cursorStream(event.sender, target);
  try { return await browserInputMod().runBrowserInput(wc, op, emit); } finally { flush(); }
});
// What the page's own snapshot can't see: frames from other sites (consent banners, card forms, embedded logins).
// Each is read in its own process, with its rects moved into the page's coordinates.
ipcMain.handle('browser:frames', async (event, target, outline) => {
  const wc = resolveAgentGuest(event, target);
  const snapshot = require('../browser-snapshot');
  const src = snapshot._tvSrc || (snapshot._tvSrc = snapshot.toString());
  const ask = (frame, code) => Promise.race([frame.executeJavaScript(code), new Promise(resolve => setTimeout(resolve, 1500, null))]).catch(() => null);
  const out = [];
  const visit = async (frame, dx, dy, depth) => {
    const boxes = await ask(frame, `(() => {
      const found = [], walk = root => { for (const el of root.querySelectorAll('*')) { if (el.tagName === 'IFRAME') found.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(document);
      return found.map(el => {
        const r = el.getBoundingClientRect(), x = r.left + el.clientLeft, y = r.top + el.clientTop;
        let own = false; try { own = !!el.contentDocument; } catch {}
        const seen = r.width >= 20 && r.height >= 20 && r.right > 0 && r.bottom > 0 && x < innerWidth && y < innerHeight && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
        return { index: Array.prototype.indexOf.call(window, el.contentWindow), x, y, w: el.clientWidth, h: el.clientHeight, own, seen };
      });
    })()`);
    for (const b of boxes || []) {
      const child = b.seen ? frame.frames[b.index] : null;
      if (!child || out.length >= 8) continue;
      const x = dx + b.x, y = dy + b.y;
      const snap = await ask(child, `(${src})(document,${JSON.stringify({ maxChars: 800, maxLinks: 10, maxControls: 30, viewportOnly: true, ...(outline === true ? { outline: true, maxChars: 2500 } : {}) })})`);
      if (snap && (snap.text || snap.controls?.length || snap.links?.length)) {
        const move = c => ({ ...c, ...(Array.isArray(c.rect) ? { rect: [Math.round(c.rect[0] + x), Math.round(c.rect[1] + y), c.rect[2], c.rect[3]] } : {}) });
        out.push({ url: snap.url, rect: [Math.round(x), Math.round(y), b.w, b.h], text: snap.text, ...(snap.outline ? { outline: snap.outline } : {}), controls: snap.controls.map(move), links: snap.links.map(move) });
      }
      if (depth < 3) await visit(child, x, y, depth + 1);
    }
  };
  await visit(wc.mainFrame, 0, 0, 0);
  return out;
});
// The browser's command bar: say what you want, and the pilot does it on that page (browser-pilot.js).
let pilotHost = null;
const pilots = () => pilotHost ??= new (require('./browser-pilot').PilotHost)({
  rpc: (method, params) => dispatchAgentRequest({ method, params: { ...params, as: 'claude' } }), // whose logo rides with the cursor
  launch: () => {
    const env = providers.envFor('claude', terminalEnv()), bin = providers.detect(['claude'], env).claude;
    if (!bin) return null;
    const l = require('./chat-sdk').resolveLaunch(bin, providers.argsFor('claude')), cwd = path.join(CONFIG_DIR, 'scratch', 'browser-task');
    fs.mkdirSync(cwd, { recursive: true });
    return { command: l.file, args: l.args, env: { ...env, PWD: cwd }, cwd };
  },
  emit: (target, event) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('browser:pilot-event', target, event); },
});
ipcMain.handle('browser:pilot', async (event, op, target, text) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Not the main window');
  if (!target || typeof target.paneId !== 'string') throw new Error('No page');
  const at = { paneId: target.paneId, ...(typeof target.tabId === 'string' ? { tabId: target.tabId } : {}) };
  try {
    if (op === 'say') return await pilots().say(at, String(text || '').slice(0, 8000));
    if (op === 'warm') pilots().warm(at); else if (op === 'stop') pilotHost?.stop(at); else if (op === 'close') pilotHost?.close(at);
    return { ok: true };
  } catch (err) { return { ok: false, report: err.message }; }
});
ipcMain.handle('browser:logs', (event, target) => require('./browser-logs').readLogs(resolveAgentGuest(event, target)));
ipcMain.handle('browser:net-idle', (event, target, opts) => require('./browser-logs').netIdle(resolveAgentGuest(event, target), opts));
// CDP targetId of an embedded page, for browser-harness: Electron exposes no direct
// webContents->targetId mapping, but attaching our debugger to the guest marks exactly
// its target attached:true in Target.getTargets (verified). Cached per guest lifetime.
const harnessTargetIds = new Map();
ipcMain.handle('browser:targetId', async (event, target) => {
  const wc = resolveAgentGuest(event, target);
  const cached = harnessTargetIds.get(wc.id);
  if (cached) return { targetId: cached, webContentsId: wc.id };
  const wasAttached = wc.debugger.isAttached();
  if (!wasAttached) wc.debugger.attach('1.3');
  try {
    const { targetInfos } = await wc.debugger.sendCommand('Target.getTargets');
    const self = (targetInfos || []).find(t => t.attached);
    if (!self?.targetId) throw new Error('Browser page target not found over CDP');
    harnessTargetIds.set(wc.id, self.targetId);
    wc.once('destroyed', () => harnessTargetIds.delete(wc.id));
    return { targetId: self.targetId, webContentsId: wc.id };
  } finally { if (!wasAttached) { try { wc.debugger.detach(); } catch {} } }
});
// browser_run: start a script on the page, wait for one that is going, or stop it (browser-run.js).
ipcMain.handle('browser:run', async (event, target, req = {}) => {
  const wc = resolveAgentGuest(event, target);
  const mod = require('./browser-run');
  if (req.stopAny) return { stopped: !!mod.stop(wc, req.reason) };
  if (req.runId) {
    const run = mod.get(wc, req.runId);
    if (req.stop && run.status === 'running') mod.stop(wc, 'Stopped by the agent');
    return mod.report(run, req.waitMs);
  }
  return mod.report(mod.start(wc, req, cursorStream(event.sender, target).emit), req.waitMs);
});
ipcMain.handle('browser:input-abort', async (event, target) => {
  const wc = resolveAgentGuest(event, target);
  browserInputMod().abortInput?.(wc);
  return { aborted: true };
});
// Renderer pushes the agent-lock blocked state per guest (see attachAgentCursor).
ipcMain.on('browser:agent-lock', (event, target, blocked) => {
  try {
    const wc = resolveAgentGuest(event, target);
    browserInputMod().setAgentBlocked(wc, blocked === true);
  } catch {}
});
async function captureBrowserPageNow(event, target, opts = {}) {
  const wc = resolveAgentGuest(event, target);
  const format = opts?.format === 'png' ? 'png' : 'jpeg';
  const quality = Math.max(10, Math.min(100, Math.round(Number(opts?.quality)) || 65));
  let maxWidth = Math.max(100, Math.min(2560, Math.round(Number(opts?.maxWidth)) || 1024));
  const zoom = typeof wc.getZoomFactor === 'function' ? (wc.getZoomFactor() || 1) : 1;
  // A grid answers in text: one character per cell, for boards and other things drawn on a canvas.
  if (opts?.grid) {
    const run = require('./browser-run');
    const rect = opts.grid.rect || opts.rect;
    const g = await run.readGrid(wc, { ...opts.grid, rect }, 'grid');
    return { grid: { cols: g.cols, rows: g.rows, ...(rect ? { rect, cell: { w: +(rect.width / g.cols).toFixed(2), h: +(rect.height / g.rows).toFixed(2) } } : {}), ...run.gridText(g.rgb, g.cols, g.rows, opts.grid.tolerance) }, zoom };
  }
  let captureRect;
  if (opts?.rect && typeof opts.rect === 'object') {
    const r = opts.rect;
    captureRect = {
      x: Math.max(0, Math.round(Number(r.x) * zoom)),
      y: Math.max(0, Math.round(Number(r.y) * zoom)),
      width: Math.max(1, Math.round(Number(r.width) * zoom)),
      height: Math.max(1, Math.round(Number(r.height) * zoom)),
    };
  }
  // Back/forward and fast navigations briefly race Viz surface swap (UnknownVizError /
  // unavailable display surface / empty frame); retry up to 3 times with 30ms backoff.
  // A wedged guest makes capturePage hang forever: bound the whole capture by a deadline.
  const timeoutMs = Math.max(1000, Math.min(60000, Number.isFinite(Number(opts?.timeoutMs)) && opts.timeoutMs !== undefined ? Number(opts.timeoutMs) : 5000));
  // Viewport/DPR probe fired NOW (guest-side, concurrent with capture+encode in
  // main) instead of as a sequential round-trip after the encode. The 600ms
  // race is applied at AWAIT time below (not from creation): capture retries
  // must not eat the probe budget, and a busy guest (game loop, loading) whose
  // eval queues for seconds falls back to derivation instead of stalling.
  const vpPromise = typeof wc.executeJavaScript === 'function'
    ? wc.executeJavaScript('({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 })').catch(() => null)
    : Promise.resolve(null);
  const deadline = Date.now() + timeoutMs;
  let img;
  for (let attempt = 0; ; attempt++) {
    const remain = deadline - Date.now();
    if (remain <= 0) throw new Error(`Screenshot timed out after ${timeoutMs}ms`);
    try {
      // A copy request can get stuck while the page isn't being painted. Asking again after a forced
      // repaint usually answers at once, so ask anew every second and take whichever comes first.
      img = await new Promise((resolve, reject) => {
        const ask = () => { (captureRect ? wc.capturePage(captureRect) : wc.capturePage()).then(v => { stop(); resolve(v); }, err => { stop(); reject(err); }); };
        const again = setInterval(() => { try { wc.invalidate?.(); ask(); } catch {} }, 1000);
        const timer = setTimeout(() => { stop(); reject(new Error(`Screenshot timed out after ${timeoutMs}ms`)); }, remain);
        const stop = () => { clearInterval(again); clearTimeout(timer); };
        try { ask(); } catch (err) { stop(); reject(err); }
      });
      if (!img.isEmpty() || attempt >= 3) break;
    } catch (err) {
      if (/Screenshot timed out/.test(err?.message || '')) throw err;
      if (attempt >= 3 || !/UnknownVizError|display surface not available/i.test(err?.message || '')) throw err;
    }
    await new Promise(r => setTimeout(r, Math.min([30, 150, 450][attempt] ?? 450, Math.max(0, deadline - Date.now()))));
  }
  if (img.isEmpty()) throw new Error('Browser page has no painted frame yet');
  const orig = img.getSize();
  const origImg = img;
  let guestVp = null;
  try {
    const info = await Promise.race([
      vpPromise,
      new Promise(resolve => setTimeout(() => resolve(null), 600)),
    ]);
    if (info && Number.isFinite(Number(info.w)) && Number(info.w) > 0 && Number.isFinite(Number(info.h)) && Number(info.h) > 0) {
      guestVp = { w: Math.round(Number(info.w)), h: Math.round(Number(info.h)), dpr: Number(info.dpr) > 0 ? Number(info.dpr) : 1 };
    }
  } catch { guestVp = null; }
  // A full-page shot comes out at one image pixel per CSS pixel, whatever the page zoom or display scale: agents
  // read a position off the picture and click it. (Very wide pages, and an explicit maxWidth, still scale down.)
  if (!captureRect && opts?.maxWidth === undefined && guestVp && guestVp.w >= 100) maxWidth = Math.min(1440, guestVp.w);
  if (orig.width > maxWidth || (guestVp && orig.width < maxWidth && maxWidth === guestVp.w && !captureRect && opts?.maxWidth === undefined)) img = img.resize({ width: maxWidth, quality: 'good' });
  let sz = img.getSize();
  let buf = format === 'png' ? img.toPNG() : img.toJPEG(quality);
  // Byte-budget shrink loop (DeskDive realtime pattern): when maxBytes is set
  // and the JPEG overshoots, re-encode at 3/4 size from the ORIGINAL capture
  // (never stack resizes), max 3 rounds, stopping early if it stops shrinking.
  const maxBytes = Number(opts?.maxBytes);
  if (format !== 'png' && Number.isFinite(maxBytes) && maxBytes > 0 && buf && typeof buf.length === 'number') {
    let curW = sz.width;
    for (let round = 0; round < 3 && buf.length > maxBytes && curW > 100; round++) {
      curW = Math.max(100, Math.floor(curW * 0.75));
      const sized = orig.width > curW ? origImg.resize({ width: curW, quality: 'good' }) : origImg;
      const nbuf = sized.toJPEG(quality);
      if (!nbuf || nbuf.length >= buf.length) break;
      img = sized; sz = sized.getSize(); buf = nbuf;
    }
  }
  // Coordinate contract for the agent: image px per CSS px ("scale") must be
  // explicit, not derivable-by-guessing. Under a clip, `viewport` stays the FULL
  // guest viewport (asked of the guest, best-effort) and the clip is echoed in
  // CSS px as `rect`; fall back to the capture-size derivation when unavailable.
  // Fallback derivation: orig/zoom conflates DPR on clipped captures (orig is
  // clip-sized), so for clips prefer the view's own DIP size over zoom.
  let fallbackVp = { w: Math.round(orig.width / zoom), h: Math.round(orig.height / zoom) };
  if (!guestVp && captureRect) {
    try {
      const gs = typeof wc.getSize === 'function' ? wc.getSize() : null;
      if (gs && gs.width > 0 && gs.height > 0) fallbackVp = { w: Math.max(1, Math.round(gs.width / zoom)), h: Math.max(1, Math.round(gs.height / zoom)) };
    } catch {}
  }
  const viewport = guestVp ? { w: guestVp.w, h: guestVp.h } : fallbackVp;
  const rectCss = captureRect ? {
    x: Math.round(captureRect.x / zoom), y: Math.round(captureRect.y / zoom),
    width: Math.max(1, Math.round(captureRect.width / zoom)), height: Math.max(1, Math.round(captureRect.height / zoom)),
  } : null;
  const cssCaptureW = rectCss ? rectCss.width : viewport.w;
  const scale = cssCaptureW > 0 ? Math.round((sz.width / cssCaptureW) * 10000) / 10000 : zoom;
  const dpr = guestVp?.dpr;
  // DeskDive-style since_observation dedup: every capture carries a content hash;
  // a caller passing the last hash back gets {unchanged:true} with no image
  // payload when the frame is byte-identical (polling loops on static pages).
  let hash = null;
  try {
    if (buf && typeof buf.length === 'number') {
      // Dependency-free FNV-1a pair over the encoded bytes. Typed arrays are
      // detected via ArrayBuffer.isView (realm-safe); strings feed BOTH bytes
      // of each UTF-16 code unit (no 8-bit truncation collisions). Production
      // bufs are Buffers; the string path only serves test doubles.
      let h1 = 0x811c9dc5, h2 = (0x01000193 ^ buf.length) >>> 0;
      const feed = b => {
        h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (b + 1), 0x85ebca6b) >>> 0;
      };
      if (typeof buf === 'string') {
        for (let i = 0; i < buf.length; i++) { const c = buf.charCodeAt(i); feed(c & 0xff); feed((c >> 8) & 0xff); }
      } else if (ArrayBuffer.isView(buf)) {
        for (let i = 0; i < buf.length; i++) feed(buf[i]);
      }
      if (h1 !== null) hash = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
    }
  } catch {}
  const meta = {
    mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
    width: sz.width, height: sz.height,
    viewport,
    zoom,
    scale,
    ...(dpr ? { dpr } : {}),
    ...(rectCss ? { clipped: true, rect: rectCss } : {}),
    ...(hash ? { hash } : {}),
    coords: {
      viewport,
      image: { w: sz.width, h: sz.height },
      scale,
      zoom,
      ...(dpr ? { dpr } : {}),
      ...(rectCss ? { rect: rectCss } : {}),
      ...(hash ? { hash } : {}),
    },
  };
  if (hash && typeof opts?.sinceHash === 'string' && opts.sinceHash === hash) return { ...meta, unchanged: true };
  return { data: buf.toString('base64'), ...meta };
}
// Single-flight: identical concurrent captures (same target+opts) share ONE
// capturePage+encode instead of piling parallel captures onto a busy compositor
// (DeskDive latest-only coalescing). Different opts still run independently.
const captureFlights = new Map();
ipcMain.handle('browser:capture', async (event, target, opts = {}) => {
  let key = null;
  try { key = JSON.stringify([target, opts?.format, opts?.quality, opts?.maxWidth, opts?.rect, opts?.sinceHash, opts?.maxBytes, opts?.timeoutMs, opts?.grid]); } catch {}
  if (key) {
    const existing = captureFlights.get(key);
    if (existing) return existing;
  }
  const run = captureBrowserPageNow(event, target, opts);
  if (key) {
    captureFlights.set(key, run);
    const clear = () => { if (captureFlights.get(key) === run) captureFlights.delete(key); };
    run.then(clear, clear);
  }
  return run;
});
// A browser tab's DevTools render in a native view laid over the tab's drawer
// placeholder. Not a second <webview>: a webview-hosted DevTools frontend loads
// but never attaches to the page (empty Elements, dead Console).
const devtoolsViews = new Map(); // page webContents id -> DevTools view and its current host
function closeDevToolsView(pageId) {
  const state = devtoolsViews.get(pageId);
  if (!state) return;
  devtoolsViews.delete(pageId);
  const { page, view, host, external, cleanup } = state;
  page.removeListener('destroyed', cleanup);
  page.removeListener('devtools-closed', cleanup);
  if (!host.isDestroyed()) host.contentView.removeChildView(view);
  if (external && !external.isDestroyed()) external.destroy();
  if (!view.webContents.isDestroyed()) view.webContents.close();
}
ipcMain.handle('browser:devtools', (event, pageId, open, dock = 'bottom') => {
  const wc = Number.isInteger(pageId) && webContents.fromId(pageId);
  const page = wc && !wc.isDestroyed() && wc.getType() === 'webview' && wc.hostWebContents?.id === event.sender.id ? wc : null;
  if (!page) throw new Error('Unknown browser tab');
  if (!open) { page.closeDevTools(); closeDevToolsView(pageId); return false; }
  if (!['right', 'left', 'bottom', 'external'].includes(dock)) throw new Error('Unknown DevTools dock');
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) throw new Error('Browser window is unavailable');
  let state = devtoolsViews.get(pageId);
  const opening = !state;
  if (opening) {
    const view = new WebContentsView();
    const cleanup = () => closeDevToolsView(pageId);
    state = { page, view, host: window, external: null, cleanup };
    devtoolsViews.set(pageId, state);
    page.once('destroyed', cleanup);
    page.once('devtools-closed', cleanup);
    view.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && (input.key === 'F12' || ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i'))) {
        e.preventDefault();
        if (!event.sender.isDestroyed()) event.sender.send('browser:devtools-toggle', pageId);
      }
    });
  }
  const { view } = state;
  if (dock === 'external') {
    if (state.external) { state.external.focus(); return true; }
    const external = new BaseWindow({ title: 'Developer Tools', width: 1000, height: 700, show: false });
    state.host.contentView.removeChildView(view);
    state.host = state.external = external;
    external.contentView.addChildView(view);
    const resize = () => {
      const { width, height } = external.getContentBounds();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    external.on('resize', resize);
    external.on('closed', () => {
      if (state.external !== external || devtoolsViews.get(pageId) !== state) return;
      if (!page.isDestroyed()) page.closeDevTools();
      closeDevToolsView(pageId);
    });
    resize();
    view.setVisible(true);
    external.show();
  } else {
    view.setVisible(false);
    if (state.external) {
      const external = state.external;
      state.external = null;
      external.contentView.removeChildView(view);
      external.destroy();
    }
    state.host = window;
    window.contentView.addChildView(view);
  }
  if (opening) {
    page.setDevToolsWebContents(view.webContents);
    page.openDevTools();
  }
  return true;
});
ipcMain.handle('browser:devtools-preview', async (event, pageId) => {
  const state = devtoolsViews.get(pageId);
  if (!state || state.external || state.page.hostWebContents?.id !== event.sender.id) return null;
  const image = await state.view.webContents.capturePage();
  return image.isEmpty() ? null : image.toDataURL();
});
ipcMain.on('browser:devtools-bounds', (event, pageId, rect) => {
  const state = devtoolsViews.get(pageId);
  if (!state || state.external || state.page.hostWebContents?.id !== event.sender.id) return;
  const { view } = state;
  if (rect && rect.width > 0 && rect.height > 0) {
    view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    view.setVisible(true);
  } else view.setVisible(false);
});
// A browser tab's right-click menu (native): link, image, selection or editing actions, then navigation, Find and
// Inspect. "Open in new tab" and Find go to the renderer (it owns the tabs); Inspect opens the tab's DevTools drawer.
function browserContextMenu(wc) {
  wc.on('context-menu', (_event, p) => {
    if (_browserInputMod?.isAgentInputActive(wc)) return;
    const host = wc.hostWebContents, win = host && !host.isDestroyed() && BrowserWindow.fromWebContents(host);
    if (!win) return;
    const nav = wc.navigationHistory || wc;
    const openTab = url => { if (!host.isDestroyed()) host.send('browser:open-tab', { id: wc.id, url }); };
    const web = u => /^https?:\/\//i.test(u || '');
    const items = [];
    const group = list => { if (list.length) items.push(...(items.length ? [{ type: 'separator' }] : []), ...list); };
    if (p.linkURL) group([
      ...(web(p.linkURL) ? [{ label: 'Open link in new tab', click: () => openTab(p.linkURL) },
        { label: 'Open link in default browser', click: () => { shell.openExternal(p.linkURL).catch(() => {}); } }] : []),
      { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
    ]);
    if (p.mediaType === 'image' && p.srcURL) group([
      ...(web(p.srcURL) ? [{ label: 'Open image in new tab', click: () => openTab(p.srcURL) }] : []),
      { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
    ]);
    if (p.isEditable) {
      group((p.dictionarySuggestions || []).map(word => ({ label: word, click: () => wc.replaceMisspelling(word) })));
      const f = p.editFlags || {};
      group([{ label: 'Undo', enabled: !!f.canUndo, click: () => wc.undo() }, { label: 'Redo', enabled: !!f.canRedo, click: () => wc.redo() }]);
      group([{ label: 'Cut', enabled: !!f.canCut, click: () => wc.cut() }, { label: 'Copy', enabled: !!f.canCopy, click: () => wc.copy() },
        { label: 'Paste', enabled: !!f.canPaste, click: () => wc.paste() }, { label: 'Select all', click: () => wc.selectAll() }]);
    } else if (p.selectionText?.trim()) group([{ label: 'Copy', click: () => wc.copy() }]);
    group([
      { label: 'Back', enabled: nav.canGoBack(), click: () => nav.goBack() },
      { label: 'Forward', enabled: nav.canGoForward(), click: () => nav.goForward() },
      { label: 'Reload', click: () => wc.reload() },
    ]);
    group([
      { label: 'Find in page', accelerator: 'CmdOrCtrl+F', registerAccelerator: false, click: () => { if (!host.isDestroyed()) host.send('browser:find', wc.id); } },
      { label: 'Inspect', click: () => inspectBrowserAt(wc, p.x, p.y) },
    ]);
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}
// Inspect: open the tab's DevTools drawer (the renderer places it), then select the element once it's there.
function inspectBrowserAt(wc, x, y) {
  const host = wc.hostWebContents;
  if (!host || host.isDestroyed() || wc.isDestroyed()) return;
  if (devtoolsViews.has(wc.id)) { wc.inspectElement(x, y); return; }
  host.send('browser:devtools-toggle', wc.id);
  let tries = 0;
  const wait = setInterval(() => {
    if (wc.isDestroyed() || ++tries > 40) { clearInterval(wait); return; }
    if (devtoolsViews.has(wc.id)) { clearInterval(wait); wc.inspectElement(x, y); }
  }, 50);
}
function matchBrowserShortcut(input) {
  return browserShortcuts.some(s => s && s.key && (s.ctrl || s.alt || s.meta)
    && (s.key.length === 1 ? input.key.toLowerCase() === s.key.toLowerCase() : input.key === s.key || input.code === s.key)
    && !!input.control === !!s.ctrl && !!input.shift === !!s.shift
    && !!input.alt === !!s.alt && !!input.meta === !!s.meta);
}

function destroyAllBrowserViews() {
  for (const [id, view] of bviews) {
    try { mainWindow.contentView.removeChildView(view); } catch {}
    try { view.webContents.close(); } catch {}
    bviews.delete(id);
  }
}

const bviewState = new Map(); // id -> { bounds, visible, url } (survives guest recreation)
function createBrowserView(id, url) {
  if (bviews.has(id)) return bviews.get(id);
  const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, disableDialogs: true } });
  view.setBackgroundColor('#ffffff');
  bviews.set(id, view);
  bviewOwner.set(view.webContents, id);
  require('./browser-logs').watchPage(view.webContents);
  const st = bviewState.get(id) || { bounds: null, visible: false, url: url || '' };
  if (url) st.url = url;
  bviewState.set(id, st);
  const gc = view.webContents;
  gc.once('destroyed', () => { if (bviews.get(id) === view) bviews.delete(id); });
  // Agent/user navigations must not be cancelled by a page's beforeunload prompt (Draw.io-style
  // guards auto-cancel embedder navigations, which reads as a hang).
  try { gc.on('will-prevent-unload', e => { e.preventDefault(); }); } catch {}
  // Blocked agent workflow: physical keys go to the host pane, never the guest
  // (view guests have no other before-input-event handler).
  gc.on('before-input-event', (event, input) => { blockedGuestKeyGuard(gc, event, input); });
  const sendEvent = (evt, data) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('browser:event', { id, evt, ...data });
  };
  gc.setWindowOpenHandler(({ url: u }) => { if (/^https?:\/\//i.test(u)) shell.openExternal(u).catch(() => {}); return { action: 'deny' }; });
  gc.on('did-start-loading', () => sendEvent('did-start-loading'));
  gc.on('did-stop-loading', () => sendEvent('did-stop-loading'));
  gc.on('did-navigate', (_, u) => { st.url = u; sendEvent('did-navigate', { url: u }); });
  gc.on('did-navigate-in-page', (_, u) => { st.url = u; sendEvent('did-navigate-in-page', { url: u }); });
  gc.on('did-fail-load', (_e2, code, desc, u) => sendEvent('did-fail-load', { code, desc, url: u }));
  gc.on('page-title-updated', (_e2, title) => sendEvent('page-title-updated', { title }));
  if (st.bounds) { try { view.setBounds(st.bounds); } catch {} }
  if (st.visible) { try { mainWindow.contentView.addChildView(view); } catch {} }
  if (url) gc.loadURL(url).catch(() => {}); // a failed/aborted navigation rejects: never an unhandled rejection
  return view;
}
// A wedged native guest (spinning main thread) never runs reload()/loadURL(): destroy and
// recreate it at the same URL/bounds/visibility instead.
async function recreateBrowserView(id) {
  const old = bviews.get(id);
  const st = bviewState.get(id) || { bounds: null, visible: false, url: '' };
  let url = st.url || '';
  let bounds = st.bounds || null;
  if (old && !old.webContents.isDestroyed()) {
    if (!url) { try { url = old.webContents.getURL() || ''; } catch {} }
    if (!bounds) { try { const b = old.getBounds?.(); if (b) bounds = { x: Math.round(Number(b.x) || 0), y: Math.round(Number(b.y) || 0), width: Math.round(Number(b.width) || 0), height: Math.round(Number(b.height) || 0) }; } catch {} }
  }
  const visible = !!st.visible;
  if (old) {
    if (visible) { try { mainWindow.contentView.removeChildView(old); } catch {} }
    try { old.webContents.close(); } catch {}
    bviews.delete(id);
  }
  bviewState.set(id, { bounds, visible, url });
  return createBrowserView(id, url);
}
ipcMain.on('browser:create', (_e, id, url) => { createBrowserView(id, url); });
ipcMain.on('browser:resize', (_e, id, rect) => {
  const view = bviews.get(id);
  if (!rect) return;
  const bounds = { x: Math.round(Number(rect.x) || 0), y: Math.round(Number(rect.y) || 0), width: Math.round(Number(rect.width) || 0), height: Math.round(Number(rect.height) || 0) };
  let st = bviewState.get(id); if (!st) { st = { bounds: null, visible: false, url: '' }; bviewState.set(id, st); }
  st.bounds = bounds;
  if (view) { try { view.setBounds(bounds); } catch {} }
});
ipcMain.on('browser:show', (_e, id) => {
  const view = bviews.get(id);
  let st = bviewState.get(id); if (!st) { st = { bounds: null, visible: false, url: '' }; bviewState.set(id, st); }
  st.visible = true;
  if (view) { try { mainWindow.contentView.addChildView(view); } catch {} }
});
ipcMain.on('browser:hide', (_e, id) => {
  const view = bviews.get(id);
  const st = bviewState.get(id); if (st) st.visible = false;
  if (view) { try { mainWindow.contentView.removeChildView(view); } catch {} }
});
ipcMain.on('browser:navigate', (_e, id, url) => {
  const view = bviews.get(id);
  if (url) { let st = bviewState.get(id); if (!st) { st = { bounds: null, visible: false, url: '' }; bviewState.set(id, st); } st.url = url; }
  if (view && url && !view.webContents.isDestroyed()) view.webContents.loadURL(url).catch(() => {});
});
ipcMain.on('browser:back', (_e, id) => { const v = bviews.get(id); if (v && !v.webContents.isDestroyed() && v.webContents.canGoBack()) v.webContents.goBack(); });
ipcMain.on('browser:forward', (_e, id) => { const v = bviews.get(id); if (v && !v.webContents.isDestroyed() && v.webContents.canGoForward()) v.webContents.goForward(); });
ipcMain.handle('browser:reload', async (_e, id) => {
  const v = bviews.get(id);
  if (!v || v.webContents.isDestroyed()) return;
  const wc = v.webContents;
  let wedged = false;
  try {
    await Promise.race([
      wc.executeJavaScript('1'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('reload ping timed out')), 1200)),
    ]);
  } catch { wedged = true; }
  if (wedged) await recreateBrowserView(id);
  else wc.reload();
});
ipcMain.on('browser:zoom', (_e, id, level) => { const v = bviews.get(id); if (v && !v.webContents.isDestroyed() && Number.isFinite(Number(level))) v.webContents.setZoomLevel(Number(level)); });
ipcMain.on('browser:destroy', (_e, id) => {
  const view = bviews.get(id);
  bviewState.delete(id);
  if (view) {
    try { mainWindow.contentView.removeChildView(view); } catch {}
    try { view.webContents.close(); } catch {}
    bviews.delete(id);
  }
});

// ── App lifecycle ──
const cliArgs = parseCli();
app.on('before-quit', () => pilotHost?.closeAll());

// Disable the native Close and Quit accelerators while still delivering these
// keys to the focused terminal, input, or webview.
app.on('web-contents-created', (_event, contents) => {
  contents.on('before-input-event', (_inputEvent, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    const primaryModifier = (input.control && !input.meta)
      || (process.platform === 'darwin' && input.meta && !input.control);
    contents.setIgnoreMenuShortcuts(primaryModifier && !input.shift && !input.alt && (key === 'w' || key === 'q'));
  });
});

app.whenReady().then(async () => {
  if (cliArgs.cmd === 'help') { console.log(CLI_USAGE); app.quit(); return; }
  // Skip building Chromium's default application menu on Windows/Linux (titleBarStyle: 'hidden'
  // hides it anyway; macOS keeps its default menu for standard Cmd+C/V/Q accelerators).
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  ensureConfigDir();
  const { protocol, net } = require('electron');
  sttModels.setupSttModels({ protocol, ipcMain, net, dir: path.join(CONFIG_DIR, 'models') });
  initActiveProfile();
  if (cliArgs.cmd === 'list') {
    try { headlessList(cliArgs); } catch (err) { console.error('[cli] list:', err.message); }
    app.quit();
    return;
  }
  if (cliArgs.cmd === 'close') {
    try { headlessClose(cliArgs); } catch (err) { console.error('[cli] close:', err.message); }
    app.quit();
    return;
  }
  if (cliArgs.cmd === 'attach') {
    if (headlessAttach(cliArgs)) {
      try { agentControl = await startAgentControl({ directory: path.join(CONFIG_DIR, 'control'), dispatch: dispatchAgentRequest, cdpPort: cdpPort() }); }
      catch (err) { console.error('[agent-control]', err); }
      createWindow();
  require('./claude-voice').setupClaudeVoice({ ipcMain, dir: path.join(CONFIG_DIR, 'voice'), env: () => providers.envFor('claude', terminalEnv()) });
    }
    else app.quit();
    return;
  }
  // new / create / no-subcommand → open the GUI (new/create pre-build state)
  if (cliArgs.cmd === 'new' || cliArgs.cmd === 'create') {
    try { setupCliLaunch(cliArgs); } catch (err) { console.error('[cli]', err.message); app.quit(); return; } // e.g. create -f missing.yaml: report, don't die on an unhandled rejection
  }
  createWindow();
  startShellsEarly();
  require('./claude-voice').setupClaudeVoice({ ipcMain, dir: path.join(CONFIG_DIR, 'voice'), env: () => providers.envFor('claude', terminalEnv()) });
  // Phone companion app (TerminalVibe-mobile): LAN API over the renderer's threads. Off with "enabled": false in mobile.json.
  // Loaded only when enabled (checked by reading the config file, no module load); the pairing handlers
  // load/start it on first use if it was off at boot.
  let mobileMod = null, mobileServer = null, mobileTried = false;
  const loadMobile = () => {
    if (!mobileTried) {
      mobileTried = true;
      mobileMod = require('./mobile-server');
      try { mobileServer = mobileMod.start({ getWindow: () => mainWindow, configDir: CONFIG_DIR }); } catch (err) { console.error('[mobile]', err.message); }
    }
    return mobileServer;
  };
  ipcMain.handle('mobile:pairing', () => loadMobile()?.pairing() || null);
  ipcMain.handle('mobile:new-token', () => loadMobile()?.newToken() || null);
  ipcMain.handle('mobile:firewall', () => { const server = loadMobile(); return server ? mobileMod.firewallStatus(server.pairing().port) : null; });
  ipcMain.handle('mobile:allow-firewall', () => { const server = loadMobile(); return server ? mobileMod.allowFirewall(server.pairing().port) : null; });
  // Warm the lazily-loaded modules in idle time so the first chat open / first terminal spawn doesn't pay the
  // require()s at click time (chat-sdk ~15ms, node-pty + node:sqlite load, provider --version probes ~0.5s).
  // 2.5s after ready, the renderer has booted and the splash is gone; unref'd so it never delays shutdown.
  // Anchored to whenReady (not ready-to-show) so the warm-up lands in the same idle window as before:
  // ready-to-show + 2.5s pushed it onto the first interactive spawn.
  setTimeout(() => {
    try { loadChatSdk(); } catch {}
    try { require('./threads'); require('node:sqlite'); } catch {}
    try { pty ??= require('node-pty'); } catch {}
    try { providers.status(['claude', 'codex', 'agy', 'opencode'], terminalEnv()).catch(() => {}); } catch {}
  }, 2500).unref?.();
  // Deferred boot tasks: agent control and the phone server's initial load wait
  // until the window's first paint (ready-to-show) plus an idle tick, so
  // splash/first-terminal boot doesn't compete with them. The mobile handlers
  // above still load on first use.
  let deferredBootStarted = false;
  const startDeferredBootTasks = () => {
    if (deferredBootStarted) return;
    deferredBootStarted = true;
    startAgentControl({ directory: path.join(CONFIG_DIR, 'control'), dispatch: dispatchAgentRequest, cdpPort: cdpPort() })
      .then(ctl => { agentControl = ctl; })
      .catch(err => console.error('[agent-control]', err));
    try { if (JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'mobile.json'), 'utf8')).enabled !== false) loadMobile(); }
    catch { loadMobile(); } // no/invalid config: start() defaults to enabled and creates it
    try { getSkillManager().syncBundled(); } catch {} // deferred from module load: not needed to paint the first window
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.once('ready-to-show', () => setTimeout(startDeferredBootTasks, 0).unref?.());
    // Safety net: never leave deferred tasks unstarted if ready-to-show was
    // already emitted before the listener attached.
    setTimeout(startDeferredBootTasks, 10000).unref?.();
  } else {
    startDeferredBootTasks();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // Suppress ERR_ABORTED (-3) from webview guest navigations / redirects.
  // Electron throws this as an unhandled rejection in the main process;
  // it's benign — the new navigation already took over.
  app.on('web-contents-created', (_e, wc) => {
    wc.on('did-fail-load', (_e2, code) => {
      if (code === -3) _e2.preventDefault();
    });
    if (wc.getType() === 'webview') {
      browserContextMenu(wc);
      require('./browser-logs').watchPage(wc);
      // Agent/user navigations must not be cancelled by a page's beforeunload prompt.
      wc.on('will-prevent-unload', e => { e.preventDefault(); });
      // What an agent's click opens in a new window would be out of its sight: it opens here instead.
      wc.setWindowOpenHandler(({ url, referrer }) => {
        if (!/^https?:/i.test(url) || !(_browserInputMod?.isAgentBlocked(wc) || _browserInputMod?.isAgentInputActive(wc))) return { action: 'allow' };
        setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(url, { httpReferrer: referrer }).catch(() => {}); });
        return { action: 'deny' };
      });
      // Page zoom, as in Chrome: Ctrl+wheel and Ctrl+= / Ctrl+- / Ctrl+0 (level steps of 0.5, factor 1.2^level).
      // The tab's toolbar shows the level (its zoom indicator), so it hears about each change.
      const zoomBy = d => {
        if (browserInputMod().sharesAppZoom(wc)) return;
        const level = d ? Math.max(-5, Math.min(5, wc.getZoomLevel() + d)) : 0;
        wc.setZoomLevel(level);
        const host = wc.hostWebContents;
        if (host && !host.isDestroyed()) host.send('browser:zoomed', wc.id, level);
      };
      // Real sound only (a muted video doesn't count): the tab shows a speaker while it lasts.
      wc.on('audio-state-changed', e => {
        const host = wc.hostWebContents;
        if (host && !host.isDestroyed()) host.send('browser:audible', wc.id, e.audible);
      });
      wc.on('zoom-changed', (_e, dir) => zoomBy(dir === 'in' ? 0.5 : -0.5));
      wc.on('before-mouse-event', event => blockedGuestMouseGuard(wc, event));
      wc.on('before-input-event', (event, input) => {
        if (blockedGuestKeyGuard(wc, event, input)) return;
        if (_browserInputMod?.isAgentInputActive(wc)) return;
        const zoomKey = input.type === 'keyDown' && (input.control || input.meta) && !input.alt
          ? { '=': 0.5, '+': 0.5, '-': -0.5, '0': 0 }[input.key] : undefined;
        if (zoomKey !== undefined) { event.preventDefault(); zoomBy(zoomKey); return; }
        // F12 / Ctrl+Shift+I in a browser tab, or in its DevTools drawer, toggles that tab's drawer.
        if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
          event.preventDefault();
          const host = wc.hostWebContents;
          if (host && !host.isDestroyed()) host.send('browser:devtools-toggle', wc.id);
          return;
        }
        // Ctrl+F (Cmd+F) in a page: the tab's find bar (the page never sees it).
        if (input.type === 'keyDown' && input.key.toLowerCase() === 'f' && !input.shift && !input.alt
            && (process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta)) {
          event.preventDefault();
          const host = wc.hostWebContents;
          if (host && !host.isDestroyed()) host.send('browser:find', wc.id);
          return;
        }
        // Ctrl+H in a page: the tab's history drawer, as in Chrome.
        if (input.type === 'keyDown' && input.key.toLowerCase() === 'h' && input.control && !input.shift && !input.alt && !input.meta) {
          event.preventDefault();
          const host = wc.hostWebContents;
          if (host && !host.isDestroyed()) host.send('browser:history', wc.id);
          return;
        }
        const host = wc.hostWebContents;
        if (input.type !== 'keyDown' || !host || host.isDestroyed() || !matchBrowserShortcut(input)) return;
        event.preventDefault();
        host.focus();
        host.send('browser:key', {
          key: input.key, code: input.code,
          ctrlKey: input.control, shiftKey: input.shift, altKey: input.alt, metaKey: input.meta,
        });
      });
    }
  });
});

app.on('window-all-closed', () => {
  ipcMain.emit('terminal:kill-all');
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  require('./agent-login').cancel();
  if (agentControl) agentControl.close();
  ipcMain.emit('terminal:kill-all');
  if (_cliTempProfile) {
    const meta = readProfilesMeta();
    meta.profiles = meta.profiles.filter(p => p.id !== _cliTempProfile);
    if (meta.active === _cliTempProfile) meta.active = meta.profiles[0] ? meta.profiles[0].id : null;
    writeConfigFile(CONFIG_PROFILES_META, meta);
    const fp = profileStatePath(_cliTempProfile);
    if (fp) { try { fs.unlinkSync(fp); } catch {} }
    _cliTempProfile = null;
  }
});
process.on('exit', () => ipcMain.emit('terminal:kill-all'));
