#!/usr/bin/env node
/**
 * TerminalVibe WebSocket PTY server + static file server.
 *
 * WebSocket server  ws://127.0.0.1:7681   — PTY multiplexer
 * HTTP server       http://127.0.0.1:6969 — serves index.html + static files + local file serving
 */

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const url = require("url");
const os = require("os");
const { WebSocketServer } = require("ws");
const pty = require("node-pty");
const { hasRunningProcess, runningProcessInfo, runningProcessDetails, processWorkingDirectory } = require("./electron/proc");
const { startAgentControl, validateLaunch, dispatchWithCapabilities, canReplaceSession } = require('./electron/agent-control');
const { createSecretStore, validateSecretRequestParams, validateSecretName } = require('./electron/secrets');
const { listRunningServers, killServer } = require('./electron/servers');
const { terminalEnv } = require('./electron/terminal-env');
const { prepareShellStartup } = require('./electron/shell-startup');
const { resolveExecutable } = require('./electron/shells');
const { randomUUID, createHash, timingSafeEqual } = require('crypto');
let agentControl;
const agentClients = new Set();
const agentRequests = new Map();
const secretStore = createSecretStore();
const pendingSecretRequests = new Map();
let capsCache = null; // { client, caps } — browser-mode capability pre-flight cache
let capsInflight = null; // { client, promise }
const controlReady = startAgentControl({
  directory: path.join(os.homedir(), '.terminalvibe', 'control'),
  async dispatch(request) {
    if (!request || !['list', 'launch', 'read', 'send', 'focus', 'arrange', 'resize', 'place', 'navigate', 'act', 'actAbort', 'evaluate', 'run', 'screenshot', 'closeTab', 'browserTarget', 'secret-request', 'secret-list', 'secret-exec'].includes(request.method)) throw new Error('Unknown method');
    if (request.method === 'secret-list') {
      const paneId = typeof request.params?.paneId === 'string' && request.params.paneId.trim() ? request.params.paneId.trim() : null;
      return { secrets: secretStore.listNames(paneId) };
    }
    if (request.method === 'secret-exec') {
      return secretStore.exec(request.params);
    }
    if (request.method === 'launch') validateLaunch(request.params);
    if (request.method === 'secret-request') {
      const parsed = validateSecretRequestParams(request.params);
      if (!parsed.replace && secretStore.has(parsed.paneId, parsed.name)) {
        return { approved: true, name: parsed.name, envVar: parsed.name, alreadySet: true };
      }
    }
    const clients = [...agentClients].filter(client => client.readyState === client.OPEN);
    if (clients.length !== 1) throw new Error(clients.length ? 'Multiple browser tabs connected. Keep one TerminalVibe browser tab open for orchestration.' : 'No ready browser tab. Open or refresh TerminalVibe in your browser.');
    const client = clients[0];
    const sendClient = req => new Promise((resolve, reject) => {
      if (client.readyState !== client.OPEN || !agentClients.has(client) || agentClients.size !== 1) return reject(new Error('Browser connection changed; inspect list before retrying'));
      const id = randomUUID();
      const longBrowser = req.method === 'evaluate' || req.method === 'run' || req.method === 'screenshot'
        || (req.method === 'act' && (Array.isArray(req.params?.steps) || req.params?.action === 'waitFor' || req.params?.action === 'drag' || req.params?.action === 'type' || req.params?.action === 'upload'))
        || (req.method === 'navigate' && !!(req.params?.wait || req.params?.read || req.params?.screenshot));
      const timer = setTimeout(() => {
        agentRequests.delete(id);
        reject(new Error('Browser request timed out; inspect list before retrying a mutation'));
      }, longBrowser ? 90000 : 15000);
      agentRequests.set(id, { client, resolve, reject, timer });
      client.send(JSON.stringify({ ...req, id, type: 'agent:request' }));
    });
    const result = await dispatchWithCapabilities(request, req => {
      if (req.method === 'secret-request') {
        const parsed = validateSecretRequestParams(req.params);
        return new Promise((resolve, reject) => {
          if (client.readyState !== client.OPEN || !agentClients.has(client) || agentClients.size !== 1) return reject(new Error('Browser connection changed; inspect list before retrying'));
          const id = randomUUID();
          const timer = setTimeout(() => {
            pendingSecretRequests.delete(id);
            reject(new Error('Secret request timed out waiting for user input'));
          }, 300000);
          pendingSecretRequests.set(id, { client, resolve, reject, timer, paneId: parsed.paneId, name: parsed.name });
          client.send(JSON.stringify({ type: 'secret:request', id, name: parsed.name, reason: parsed.reason, paneId: parsed.paneId, replace: parsed.replace }));
        });
      }
      if (req.method === 'launch') {
        return sendClient({ ...req, params: secretStore.prepareLaunch(req.params) });
      }
      // Caps pre-flight cache (mirrors electron/main.js): dispatchWithCapabilities
      // probes `list` before every browser op; browser-mode used to pay a full
      // list serialization on EVERY call. Keyed by client identity (reconnect = new client).
      if (req.method === 'list' && request.method !== 'list') {
        if (capsCache?.client === client) return { capabilities: capsCache.caps };
        if (capsInflight?.client === client) return capsInflight.promise;
        const probe = sendClient(req).then(res => {
          if (res?.capabilities && typeof res.capabilities === 'object' && capsInflight?.promise === probe) capsCache = { client, caps: res.capabilities };
          return res?.capabilities ? { capabilities: res.capabilities } : res;
        }).finally(() => { if (capsInflight?.promise === probe) capsInflight = null; });
        capsInflight = { client, promise: probe };
        return probe;
      }
      return sendClient(req).then(res => {
        if (req.method === 'list' && res?.capabilities && typeof res.capabilities === 'object') capsCache = { client, caps: res.capabilities };
        return res;
      });
    });
    if (request.method === 'read' && result && typeof result.text === 'string') {
      return { ...result, text: secretStore.redact(result.text) };
    }
    return result;
  }
}).then(control => {
  agentControl = control;
  console.log(`[agent-control] Ready: ${control.file}`);
  return control;
}).catch(err => {
  console.error('[agent-control]', err.message);
  process.exit(1);
});

const HOST = "127.0.0.1";
const PORT = parseInt(process.env.WS_PORT || "7681", 10); // WebSocket PTY
// Opt-in remote access for the mobile app: with a token set, the PTY socket
// listens on TV_HOST (default all interfaces) and every client must send it.
const REMOTE_TOKEN = process.env.TV_REMOTE_TOKEN || "";
if (REMOTE_TOKEN && REMOTE_TOKEN.length < 16) { console.error("TV_REMOTE_TOKEN must be at least 16 characters"); process.exit(1); }
const WS_HOST = REMOTE_TOKEN ? (process.env.TV_HOST || "0.0.0.0") : HOST;
const sha = (value) => createHash("sha256").update(String(value)).digest();
function remoteTokenOk(req) {
  if (!REMOTE_TOKEN) return true;
  const header = req.headers.authorization || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  return timingSafeEqual(sha(given), sha(REMOTE_TOKEN));
}
const APP_PORT = parseInt(process.env.APP_PORT || "6969", 10); // HTTP app server

const SESSIONS = {};
const ID_LEN = 36;

const APP_DIR = __dirname;

const MIME_TYPES = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
};

// ─────────────────────────────────────────────────────────────
//  STATIC APP SERVER (with local file serving)
// ─────────────────────────────────────────────────────────────

const skillManager = require('./electron/skill-manager').createSkillManager();
try { skillManager.syncBundled(); } catch {}

// Static-file cache: path -> { mtimeMs, size, body }. Revalidated by stat on
// every request, re-read only when the file changed (dev rebuilds stay fresh).
// Bounded: serving many distinct files must not grow it without limit.
const staticCache = new Map();
const STATIC_CACHE_LIMIT = 128;

const appServer = http.createServer((req, res) => {
  // Refuse DNS-rebinding: a hostile page resolving its own name to 127.0.0.1 could otherwise read /local/* and kill servers.
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || '')) { res.writeHead(403); res.end(); return; }
  // Only the pathname is used below: slice it out instead of a full legacy url.parse
  // (query object included) on every request. Absolute-form URLs keep the old parse.
  const rawUrl = req.url || '/';
  const parsed = { pathname: /^https?:\/\//i.test(rawUrl) ? (url.parse(rawUrl).pathname || '/') : (rawUrl.split(/[?#]/, 1)[0] || '/') };
  if (parsed.pathname === '/api/skills') {
    require('./electron/skill-http').handleSkillRequest(req, res, skillManager);
    return;
  }
  if (parsed.pathname === '/api/tasks' || parsed.pathname === '/api/tasks/end') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) { res.writeHead(403); res.end(JSON.stringify({ error: 'Invalid origin' })); return; }
    const tasks = require('./electron/tasks');
    const roots = Object.entries(SESSIONS).map(([id, s]) => ({ id, pid: s?._proc?.pid || 0 }));
    if (parsed.pathname === '/api/tasks') {
      if (req.method !== 'GET') { res.writeHead(405); res.end(JSON.stringify({ error: 'Use GET' })); return; }
      tasks.listTasks(roots).then(list => res.end(JSON.stringify({ tasks: list, system: tasks.systemStats() })), error => {
        console.error('[tasks]', error.message);
        res.writeHead(500); res.end(JSON.stringify({ error: 'Could not list processes.' }));
      });
      return;
    }
    // Same guard as /api/servers/kill: JSON forces a CORS preflight, and the origin must be ours.
    if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] || '')) { res.writeHead(405); res.end(JSON.stringify({ error: 'Use POST with JSON' })); return; }
    if (origin !== `http://${req.headers.host}`) { res.writeHead(403); res.end(JSON.stringify({ error: 'Invalid origin' })); return; }
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try { await tasks.endTask(JSON.parse(body || '{}').key, roots); res.end(JSON.stringify({ ok: true })); }
      catch (error) { res.writeHead(400); res.end(JSON.stringify({ error: error.message })); }
    });
    return;
  }
  if (parsed.pathname === '/api/servers/kill') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    // JSON content type forces a CORS preflight; a foreign origin is refused outright.
    if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] || '')) { res.writeHead(405); res.end(JSON.stringify({ error: 'Use POST with JSON' })); return; }
    if (req.headers.origin !== `http://${req.headers.host}`) { res.writeHead(403); res.end(JSON.stringify({ error: 'Invalid origin' })); return; }
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        const { pid, port } = JSON.parse(body || '{}');
        await killServer(pid, port);
        res.end(JSON.stringify({ ok: true }));
      } catch (error) { res.writeHead(400); res.end(JSON.stringify({ error: error.message })); }
    });
    return;
  }
  if (parsed.pathname === '/api/servers') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') { res.writeHead(405); res.end(JSON.stringify({ error: 'Use GET' })); return; }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) { res.writeHead(403); res.end(JSON.stringify({ error: 'Invalid origin' })); return; }
    listRunningServers(process.pid).then(servers => res.end(JSON.stringify({ servers })), error => {
      console.error('[servers]', error.message);
      res.writeHead(500); res.end(JSON.stringify({ error: 'Could not list servers. Check that the system network tools are available.' }));
    });
    return;
  }

  // Local file serving: /local/<encoded-path>
  if (parsed.pathname.startsWith("/local/")) {
    let filePath;
    try { filePath = decodeURIComponent(parsed.pathname.slice(7)); } catch { res.writeHead(400); res.end(); return; }
    let stat;
    try { stat = fs.statSync(filePath); } catch { res.writeHead(404); res.end("Not found"); return; }
    if (!stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    // The file can vanish between stat and open: an unhandled stream 'error' would crash the server.
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => { if (!res.headersSent) { res.writeHead(404); res.end("Not found"); } else res.destroy(); });
    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": stat.size,
    });
    stream.pipe(res);
    return;
  }

  // Static file serving
  let filePath = parsed.pathname.replace(/^\//, "");
  if (!filePath) filePath = "index.html";

  const fullPath = path.resolve(path.join(APP_DIR, filePath));

  if (fullPath !== APP_DIR && !fullPath.startsWith(APP_DIR + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }

  let stat;
  try { stat = fs.statSync(fullPath); } catch { stat = null; }
  if (!stat || !stat.isFile()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  let cached = staticCache.get(fullPath);
  if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
    let fresh;
    try { fresh = fs.readFileSync(fullPath); }
    catch { res.writeHead(404); res.end("Not found"); return; }
    cached = { mtimeMs: stat.mtimeMs, size: stat.size, body: fresh };
    if (staticCache.size >= STATIC_CACHE_LIMIT) staticCache.delete(staticCache.keys().next().value);
    staticCache.set(fullPath, cached);
  } else {
    staticCache.delete(fullPath); staticCache.set(fullPath, cached); // LRU refresh
  }
  const body = cached.body;

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": body.length,
    "Cache-Control": "no-cache",
  });
  res.end(body);
});

// ─────────────────────────────────────────────────────────────
//  PTY SESSION
// ─────────────────────────────────────────────────────────────

class PTYSession {
  constructor(sessionId, cols, rows, sendCb, cwd, executable, argv, returnToShell = false, secretEnv = null, bufferedAmount = null) {
    this.id = sessionId;
    this.cols = cols;
    this.rows = rows;
    this._send = sendCb;
    this._bufferedAmount = bufferedAmount;
    this._bpTimer = null;
    this._proc = null;
    this._running = false;
    this.shell = process.env.SHELL || (process.platform === "win32" ? "powershell.exe" : "/bin/bash");
    this.cwd = cwd;
    this._tmpDir = null;
    this.executable = executable;
    this.argv = argv;
    this.returnToShell = returnToShell;
    this.secretEnv = secretEnv;
  }

  start() {
    const homeDir = os.homedir() || process.env.HOME || "/root";
    let spawnCwd = this.cwd;
    if (!spawnCwd) {
      spawnCwd = homeDir;
    } else if (spawnCwd.startsWith("~")) {
      spawnCwd = path.join(homeDir, spawnCwd.slice(1));
    }
    try {
      if (!fs.existsSync(spawnCwd)) spawnCwd = homeDir;
    } catch {}

    const { args: shellArgs, env: extraEnv, tmpDir } = this.executable
      ? { args: [], env: {}, tmpDir: null }
      : prepareShellStartup(this.shell);
    this._tmpDir = tmpDir;

    this._proc = pty.spawn(resolveExecutable(this.executable || this.shell), this.executable ? this.argv || [] : shellArgs, {
      name: "xterm-256color",
      cols: this.cols,
      rows: this.rows,
      cwd: spawnCwd,
      env: {
        ...terminalEnv(),
        ...extraEnv,
        ...(this.secretEnv || {}),
        TERMINALVIBE_PANE_ID: this.id,
        ...(agentControl ? { TERMINALVIBE_CONTROL_FILE: agentControl.file } : {}),
      },
    });

    this._running = true;
    if (this._bpTimer) { clearTimeout(this._bpTimer); this._bpTimer = null; }

    const sidBuf = Buffer.alloc(ID_LEN);
    sidBuf.write(this.id, 0, ID_LEN, "utf-8");

    // WS backpressure, mirroring electron/pty-flow.js semantics (pause above
    // HIGH, resume below LOW, stall safety) but on ws.bufferedAmount bytes:
    // a slow browser client otherwise buffers PTY output unboundedly.
    // Pause/resume only — output is never dropped.
    const BP_HIGH = 100000, BP_LOW = 50000, BP_STALL_MS = 5000, BP_POLL_MS = 10;
    let bpPausedAt = 0;
    const resumePty = () => {
      if (this._bpTimer) { clearTimeout(this._bpTimer); this._bpTimer = null; }
      try { this._proc && this._proc.resume(); } catch {}
    };
    const pollDrain = () => {
      this._bpTimer = null;
      if (!this._running || !this._proc) return;
      let buffered = 0;
      try { buffered = this._bufferedAmount() || 0; } catch {}
      if (buffered >= BP_LOW) {
        if (Date.now() - bpPausedAt > BP_STALL_MS) { resumePty(); return; }
        this._bpTimer = setTimeout(pollDrain, BP_POLL_MS);
        return;
      }
      resumePty();
    };
    const applyBackpressure = () => {
      if (!this._bufferedAmount || this._bpTimer || !this._running || !this._proc) return;
      let buffered = 0;
      try { buffered = this._bufferedAmount() || 0; } catch { return; }
      if (buffered <= BP_HIGH) return;
      bpPausedAt = Date.now();
      try { this._proc.pause(); } catch { return; }
      this._bpTimer = setTimeout(pollDrain, BP_POLL_MS);
    };

    // Coalesce output: first chunk sent immediately (echo latency), bursts
    // within 5ms batched into one frame.
    let outBuf = "", outTimer = null;
    const sendOut = (data) => {
      const len = Buffer.byteLength(data, "utf-8");
      const frame = Buffer.allocUnsafe(ID_LEN + len);
      sidBuf.copy(frame, 0);
      frame.write(data, ID_LEN, len, "utf-8");
      this._send(frame);
      applyBackpressure();
    };
    const flushOut = () => {
      if (!outBuf || !this._running) { outTimer = null; return; }
      sendOut(outBuf);
      outBuf = "";
      outTimer = setTimeout(flushOut, 5);
    };
    this._proc.onData((data) => {
      if (!this._running) return;
      if (outTimer) { outBuf += data; return; }
      sendOut(data);
      outTimer = setTimeout(flushOut, 5);
    });

    this._proc.onExit(({ exitCode, signal }) => {
      clearTimeout(outTimer);
      if (outBuf && this._running) sendOut(outBuf);
      outBuf = "";
      const wasRunning = this._running;
      this._running = false;
      if (SESSIONS[this.id] && SESSIONS[this.id] !== this) return;
      // History replaces the shell with Claude. Once Claude exits, keep the
      // same pane alive with a shell; explicit close/replacement must stay closed.
      if (wasRunning && this.executable && this.returnToShell) {
        this._send(JSON.stringify({ type: "agent-exit", id: this.id, name: this.executable }));
        this.executable = null;
        this.argv = null;
        this.returnToShell = false;
        try { this.start(); return; }
        catch (error) { this._send(JSON.stringify({ type: 'error', id: this.id, msg: error.message })); }
      }
      const code =
        exitCode != null ? exitCode : signal != null ? -signal : null;
      this._send(
        JSON.stringify({ type: "exit", id: this.id, code })
      );
    });
  }

  write(data) {
    if (this._proc && this._running) {
      try { this._proc.write(data); } catch {}
    }
  }

  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    // node-pty resize throws after the process exits (ioctl EBADF): a late resize must not crash the server.
    if (this._proc && this._running) {
      try { this._proc.resize(cols, rows); } catch {}
    }
  }

  close() {
    this._running = false;
    if (this._bpTimer) { clearTimeout(this._bpTimer); this._bpTimer = null; }
    if (this._proc) {
      try { this._proc.kill(); } catch {}
      this._proc = null;
    }
    // Clean up temp shell integration files
    if (this._tmpDir) {
      try { fs.rmSync(this._tmpDir, { recursive: true, force: true }); } catch {}
      this._tmpDir = null;
    }
  }
}

// ─────────────────────────────────────────────────────────────
//  WEBSOCKET HANDLER
// ─────────────────────────────────────────────────────────────

const wss = new WebSocketServer({ port: PORT, host: WS_HOST, maxPayload: 128 * 1024 * 1024, // Workspace exports allow 64 MiB plus JSON escaping.
  verifyClient: ({ origin, req }) => {
    if (!remoteTokenOk(req)) return false;
    if (!origin) return true; // Local CLI/test clients do not send Origin.
    try {
      const parsed = new URL(origin);
      return parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) &&
        [String(APP_PORT), process.env.DEV_APP_PORT || '7769'].includes(parsed.port);
    } catch { return false; }
  }
});

wss.on("error", (err) => console.error("[ws]", err.message));
wss.on("connection", (ws) => {
  // A malformed frame (bad RSV/opcode, oversize message) makes ws emit 'error' on this socket:
  // without a listener the EventEmitter throws and kills the server.
  ws.on("error", () => {});
  const localSessions = [];

  ws.send(JSON.stringify({ type: "ready", port: PORT, sessionContextDrop:true, workspaceContextDrop:true, fileDrop:true, platform:process.platform }));

  ws.on("message", async (message, isBinary) => {
    if (isBinary) {
      const buf = Buffer.isBuffer(message) ? message : Buffer.from(message);
      if (buf.length <= ID_LEN) return;
      const sid = buf.slice(0, ID_LEN).toString("utf-8").trim();
      const data = buf.slice(ID_LEN);
      const session = SESSIONS[sid];
      if (session?._running) session.write(data.toString("utf-8"));
      else ws.send(JSON.stringify({ type: 'error', id: sid, message: 'Session ended' }));
    } else {
      let msg;
      try {
        msg = JSON.parse(message.toString());
      } catch {
        return;
      }
      // Valid JSON can still be `null`/a scalar: msg.type would throw inside this async handler
      // and crash the process as an unhandled rejection.
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'file:save-temp': {
          try {
            if (!localSessions.includes(msg.id) || !SESSIONS[msg.id]?._running) throw new Error('The target terminal is no longer available');
            const {saveDroppedFile,decodeDroppedFile}=require('./electron/dropped-files');
            const file=await saveDroppedFile(msg.name,decodeDroppedFile(msg.data));
            ws.send(JSON.stringify({type:'file:result',requestId:msg.requestId,path:file}));
          } catch(error) {ws.send(JSON.stringify({type:'file:result',requestId:msg.requestId,error:error.message}));}
          break;
        }
        case 'workspace-context': {
          try {
            if (!localSessions.includes(msg.id)) throw new Error('Unknown chat target');
            const result=await require('./electron/session-context').attachWorkspaceContext({context:msg.workspaceContext,
              getTarget:()=>{const session=SESSIONS[msg.id];return session && {token:session,info:runningProcessInfo(session._proc?.pid || 0)};},
              write:(session,text)=>session.write(text)});
            ws.send(JSON.stringify({type:'workspace-context:result',requestId:msg.requestId,result}));
          } catch(error) {ws.send(JSON.stringify({type:'workspace-context:result',requestId:msg.requestId,error:error.message}));}
          break;
        }
        case 'session-context': {
          try {
            if (!localSessions.includes(msg.id)) throw new Error('Unknown chat target');
            const result=await require('./electron/session-context').attachSessionContext({sessionId:msg.sessionId,
              getTarget:()=>{const session=SESSIONS[msg.id];return session && {token:session,info:runningProcessInfo(session._proc?.pid || 0)};},
              write:(session,text)=>session.write(text)});
            ws.send(JSON.stringify({type:'session-context:result',requestId:msg.requestId,result}));
          } catch(error) {ws.send(JSON.stringify({type:'session-context:result',requestId:msg.requestId,error:error.message}));}
          break;
        }
        case 'agent:ready':
          agentClients.add(ws);
          break;
        case 'agent:result': {
          const pending = agentRequests.get(msg.id);
          if (!pending || pending.client !== ws) break;
          clearTimeout(pending.timer);
          agentRequests.delete(msg.id);
          if (msg.error) pending.reject(new Error(msg.error)); else pending.resolve(msg.result);
          break;
        }
        case 'secret:resolve': {
          const pending = pendingSecretRequests.get(msg.id);
          if (!pending || pending.client !== ws) break;
          clearTimeout(pending.timer);
          pendingSecretRequests.delete(msg.id);
          if (!msg.approved) {
            pending.resolve({ approved: false, denied: true });
            break;
          }
          try {
            const finalName = validateSecretName(typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : pending.name);
            secretStore.set(pending.paneId, finalName, typeof msg.value === 'string' ? msg.value : '');
            pending.resolve({ approved: true, name: finalName, envVar: finalName });
          } catch (err) {
            pending.reject(err);
          }
          break;
        }
        case "create": {
          await controlReady;
          const sid = msg.id || "";
          const cols = parseInt(msg.cols) || 80;
          const rows = parseInt(msg.rows) || 24;
          const inherited = localSessions.includes(msg.inheritFromId) ? SESSIONS[msg.inheritFromId] : null;
          const cwd = processWorkingDirectory(inherited?._proc?.pid) || msg.cwd || null;
          if (sid && msg.replaceIdle && SESSIONS[sid]) {
            if (!canReplaceSession(runningProcessInfo(SESSIONS[sid]._proc?.pid || 0), msg.replaceClaude === true)) {
              if (msg.requestId) ws.send(JSON.stringify({ type: 'agent:created', requestId: msg.requestId, started: false }));
              break;
            }
            const previous = SESSIONS[sid]; delete SESSIONS[sid]; previous._send = () => {}; previous.close();
          }
          if (sid && !SESSIONS[sid]) {
            try {
              let secretEnv = null;
              if (msg.secretGrant !== undefined) {
                secretEnv = secretStore.consumeGrant(msg.secretGrant);
                if (!secretEnv) {
                  if (msg.requestId) ws.send(JSON.stringify({ type: 'agent:created', requestId: msg.requestId, started: false }));
                  break;
                }
              }
              const session = new PTYSession(sid, cols, rows, (data) => {
                if (ws.readyState === ws.OPEN) ws.send(data);
              }, cwd, msg.executable, msg.argv, msg.returnToShell === true, secretEnv, () => ws.bufferedAmount);
              session.start();
              SESSIONS[sid] = session;
              if (!localSessions.includes(sid)) localSessions.push(sid);
              if (msg.requestId) ws.send(JSON.stringify({ type: 'agent:created', requestId: msg.requestId, started: true }));
            } catch (e) {
              ws.send(JSON.stringify({ type: "error", id: sid, msg: e.message }));
              if (msg.requestId) ws.send(JSON.stringify({ type: 'agent:created', requestId: msg.requestId, started: false }));
            }
          } else if (msg.requestId) ws.send(JSON.stringify({ type: 'agent:created', requestId: msg.requestId, started: false }));
          break;
        }
        case "resize": {
          const sid = msg.id || "";
          const cols = parseInt(msg.cols) || 80;
          const rows = parseInt(msg.rows) || 24;
          const session = SESSIONS[sid];
          if (session) session.resize(cols, rows);
          break;
        }
        case "close": {
          const sid = msg.id || "";
          secretStore.revokePane(sid);
          const session = SESSIONS[sid];
          if (session) {
            delete SESSIONS[sid];
            session.close();
            const idx = localSessions.indexOf(sid);
            if (idx !== -1) localSessions.splice(idx, 1);
          }
          break;
        }
        case "hasprocess": {
          const sid = msg.id || "";
          const session = SESSIONS[sid];
          const pid = session && session._proc ? session._proc.pid : 0;
          const info = runningProcessDetails(pid);
          ws.send(JSON.stringify({ type: "hasprocess", id: sid, running: info.running, name: info.name, pid: info.pid || null, command: info.command || null }));
          break;
        }
        case "ping":
          ws.send(JSON.stringify({ type: "pong" }));
          break;
      }
    }
  });

  ws.on("close", () => {
    agentClients.delete(ws);
    for (const [id, pending] of agentRequests) {
      if (pending.client !== ws) continue;
      clearTimeout(pending.timer);
      agentRequests.delete(id);
      pending.reject(new Error('Browser disconnected; inspect list before retrying a mutation'));
    }
    for (const [id, pending] of pendingSecretRequests) {
      if (pending.client !== ws) continue;
      clearTimeout(pending.timer);
      pendingSecretRequests.delete(id);
      pending.reject(new Error('Browser disconnected during secret request'));
    }
    for (const sid of localSessions) {
      secretStore.revokePane(sid);
      const session = SESSIONS[sid];
      if (session) {
        delete SESSIONS[sid];
        session.close();
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────
//  GRACEFUL SHUTDOWN — close all servers, kill sessions
// ─────────────────────────────────────────────────────────────

function shutdownGracefully() {
  for (const [id, pending] of pendingSecretRequests) {
    clearTimeout(pending.timer);
    pendingSecretRequests.delete(id);
    pending.reject(new Error('Server shutting down'));
  }
  secretStore.clear();
  if (agentControl) agentControl.close();
  console.log("[server] Shutting down gracefully...");

  // Close all PTY sessions
  for (const sid of Object.keys(SESSIONS)) {
    const session = SESSIONS[sid];
    if (session) {
      delete SESSIONS[sid];
      try { session.close(); } catch {}
    }
  }

  // Close servers
  let remaining = 0;
  function closeServer(server, name) {
    if (!server) return;
    // WebSocketServer uses internal _server; check that for listening state
    const isListening = server.listening || (server._server && server._server.listening);
    if (!isListening) return;
    remaining++;
    server.close(() => {
      console.log(`[server] ${name} closed`);
      remaining--;
      if (remaining === 0) process.exit(0);
    });
  }

  closeServer(appServer, "app");
  closeServer(wss, "websocket");

  // If nothing was listening, exit immediately
  if (remaining === 0) {
    process.exit(0);
  }

  // Safety timeout — force exit after 3 seconds
  setTimeout(() => {
    console.error("[server] Force exit after timeout");
    process.exit(1);
  }, 3000).unref();
}

process.on("SIGTERM", shutdownGracefully);
process.on("SIGINT", shutdownGracefully);
process.on("SIGQUIT", shutdownGracefully);
process.on("SIGHUP", shutdownGracefully);

// ─────────────────────────────────────────────────────────────
//  BOOT
// ─────────────────────────────────────────────────────────────

appServer.listen(APP_PORT, HOST, () => {
  console.log(`TerminalVibe app server listening on http://${HOST}:${APP_PORT}`);
});
console.log(`Open http://${HOST}:${APP_PORT} in your browser`);

console.log(`TerminalVibe PTY server listening on ws://${WS_HOST}:${PORT}${REMOTE_TOKEN ? " (remote access, token required)" : ""}`);
