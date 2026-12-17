'use strict';
// Mobile companion API: a token-protected HTTP server on the LAN for the TerminalVibe phone app.
// Every call runs in the renderer (window.__tvMobile in app.js), so the phone uses the chat's own logic.
// Pairing details (port + token) live in ~/.terminalvibe/mobile.json.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_PORT = 7690;
const MAX_BODY = 30 * 1024 * 1024; // a few phone photos as base64
// The phone renders OpenUI with the desktop's own renderer (openui.js + its CSS) in a web view: /openui/ serves that page
// and only these public app files from dist/ (no token: they hold no user data).
const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const readDistOrRoot = async rel =>
  await fs.promises.readFile(path.join(DIST, rel)).catch(() => fs.promises.readFile(path.join(ROOT, rel)).catch(() => null));
const OPENUI_FILES = /^(openui\.js|vendor\/openui\.min\.js|vendor\/highlight\.min\.js|style\.css|workspace\.css|vendor\/lucide\/[\w.-]+|fonts\/[\w.-]+)$/;
const STATIC_TYPES = { '.js': 'text/javascript', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };
const OPENUI_PAGE = path.join(__dirname, 'mobile-openui.html');
const TERM_PAGE = path.join(__dirname, 'mobile-term.html');
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };

// A menu action's argument: a name, pasted text or an on/off, nothing else.
const actValue = v => typeof v === 'boolean' ? v : typeof v === 'string' ? v.slice(0, 65536) : null;

function loadConfig(configDir) {
  const file = path.join(configDir, 'mobile.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {}; // a hand-edited "null"/"5" must not throw below
  if (typeof cfg.token !== 'string' || cfg.token.length < 16) {
    cfg = { port: DEFAULT_PORT, enabled: true, ...cfg, token: crypto.randomBytes(12).toString('hex') };
    try { fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 }); } catch {} // unwritable dir: pair in-memory this run
  }
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) cfg.port = DEFAULT_PORT;
  return { port: DEFAULT_PORT, enabled: true, ...cfg, file };
}

const lanAddresses = () => Object.values(os.networkInterfaces()).flat()
  .filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);

function start({ getWindow, configDir }) {
  const cfg = loadConfig(configDir);
  if (!cfg.enabled) return null;
  let tokenBuf = Buffer.from(cfg.token);
  const authed = req => {
    const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    return got.length === tokenBuf.length && crypto.timingSafeEqual(got, tokenBuf);
  };
  // Only the renderer's API methods, with JSON arguments.
  const call = async (method, ...args) => {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw Object.assign(new Error('TerminalVibe window is not open'), { status: 503 });
    return win.webContents.executeJavaScript(`window.__tvMobile.${method}(...${JSON.stringify(args)})`, true);
  };
  const readBody = req => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const v = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}; resolve(v && typeof v === 'object' ? v : {}); } catch { reject(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
  const json = (req, res, status, data) => {
    if (res.writableEnded || res.destroyed) return; // client already gone (or answered): writing again throws
    const body = JSON.stringify(data ?? null);
    // Polling clients send the last ETag back: unchanged history costs a 304, not the whole transcript.
    const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url') + '"';
    if (status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ETag: etag, 'Cache-Control': 'no-cache' });
    res.end(body);
  };

  const server = http.createServer(async (req, res) => {
    // A phone vanishing mid-request must not surface as an unhandled 'error' EventEmitter throw.
    req.on('error', () => {});
    res.on('error', () => {});
    // The mobile app's web build (expo start --web) calls from another origin. Any origin is fine: the bearer
    // token, not a cookie, is what grants access.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'ETag');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match', 'Access-Control-Max-Age': '86400' });
      return res.end();
    }
    try {
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); // ['api', 'threads', id, action]; malformed % escapes throw here, inside the try
      if (parts[0] === 'term' && req.method === 'GET') {
        const rel = parts.slice(1).join('/');
        if (!rel) {
          // The desktop's terminal settings (theme, font, scrollback), so the phone's xterm looks like the desktop's.
          const opts = await call('termOptions').catch(() => null);
          const page = String(await fs.promises.readFile(TERM_PAGE))
            .replace('<!--TV_OPTS-->', opts ? `<script>window.TV_OPTS = ${JSON.stringify(opts).replace(/</g, '\\u003c')};</script>` : '');
          // No-store: the injected TV_OPTS (theme) must never be served from a stale cached page.
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(page);
        }
        const data = /^vendor\/xterm\/[\w.-]+$/.test(rel) && await readDistOrRoot(rel);
        if (!data) return json(req, res, 404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': STATIC_TYPES[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'max-age=3600' });
        return res.end(data);
      }
      if (parts[0] === 'openui' && req.method === 'GET') {
        const rel = parts.slice(1).join('/');
        if (!rel) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(await fs.promises.readFile(OPENUI_PAGE)); }
        const data = OPENUI_FILES.test(rel) && await readDistOrRoot(rel);
        if (!data) return json(req, res, 404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': STATIC_TYPES[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'max-age=3600' });
        return res.end(data);
      }
      if (parts[0] !== 'api') return json(req, res, 404, { error: 'Not found' });
      if (!authed(req)) { await new Promise(r => setTimeout(r, 400)); return json(req, res, 401, { error: 'Bad token' }); }
      const [, what, id, action] = parts, m = req.method;
      if (what === 'ping') return json(req, res, 200, { ok: true, name: os.hostname() });
      if (what === 'project-icon' && m === 'GET') return json(req, res, 200, { src: await call('projectIcon', url.searchParams.get('cwd') || '') });
      if (what === 'threads' && m === 'GET' && !id) return json(req, res, 200, await call('threads'));
      if (what === 'threads' && m === 'POST' && !id) return json(req, res, 200, { id: await call('create', (await readBody(req)).cwd || null) });
      if (what === 'threads' && m === 'GET' && id && !action) return json(req, res, 200, await call('history', id));
      if (what === 'threads' && m === 'GET' && action === 'openui-image') {
        const kind = url.searchParams.get('kind'), q = String(url.searchParams.get('q') || '').slice(0, 4096);
        if (!['load', 'search', 'preview'].includes(kind) || !q) return json(req, res, 400, { error: 'Bad request' });
        return json(req, res, 200, { src: await call('openuiImage', id, kind, q) });
      }
      if (what === 'threads' && m === 'POST' && id) {
        const b = await readBody(req);
        if (action === 'send') {
          const images = Array.isArray(b.images) ? b.images.filter(i => typeof i?.base64 === 'string').map(i => ({ name: path.basename(String(i.name || 'photo.jpg')), base64: i.base64 })) : [];
          if (typeof b.text !== 'string' || (!b.text.trim() && !images.length)) return json(req, res, 400, { error: 'Empty message' });
          const mode = ['send', 'steer', 'queue', 'schedule'].includes(b.mode) ? b.mode : 'send';
          return json(req, res, 200, await call('send', id, b.text, images, mode, Number(b.sendAt) || 0, b.scheduleMode === 'clock' ? 'clock' : 'countdown'));
        }
        if (action === 'stop') return json(req, res, 200, await call('stop', id));
        if (action === 'continue') return json(req, res, 200, await call('continue', id));
        if (action === 'side') return json(req, res, 200, { id: await call('sideChat', id, typeof b.text === 'string' ? b.text : '') });
        if (action === 'bring-back') return json(req, res, 200, await call('bringBack', id));
        if (action === 'stop-task' && typeof b.task === 'string') return json(req, res, 200, await call('stopTask', id, b.task));
        if (action === 'stop-proc' && Number.isInteger(b.pid)) return json(req, res, 200, await call('stopProc', id, b.pid));
        if (action === 'subagent' && b.sub && typeof b.sub.subCall === 'string') {
          const sub = {};
          for (const k of ['subCall', 'subHarness', 'subSession', 'subTitle', 'subModel', 'subDelegated', 'subSince', 'subStatus']) if (b.sub[k] != null) sub[k] = String(b.sub[k]);
          return json(req, res, 200, { id: await call('openSubagent', id, sub) });
        }
        if (action === 'fork' && Number.isInteger(b.seg) && Number.isInteger(b.item)) return json(req, res, 200, { id: await call('fork', id, b.seg, b.item) });
        if (action === 'queue' && ['send', 'pause', 'edit', 'remove'].includes(b.act)) return json(req, res, 200, await call('queue', id, b.act, typeof b.msgId === 'string' ? b.msgId : null));
        if (action === 'respond') return json(req, res, 200, await call('respond', id, b.answer));
        if (action === 'opts') {
          const o = {};
          for (const k of ['harness', 'model', 'effort', 'access']) if (typeof b[k] === 'string') o[k] = b[k];
          if (typeof b.fast === 'boolean') o.fast = b.fast;
          return json(req, res, 200, await call('setOpts', id, o));
        }
        if (action === 'settle') return json(req, res, 200, await call('settle', id, !!b.on));
        if (action === 'act' && typeof b.act === 'string') return json(req, res, 200, await call('threadAct', id, b.act, actValue(b.value)));
        // A tapped chip in the history: a $skill//command's card, a file's preview, an image for the viewer.
        if (action === 'complete') return json(req, res, 200, await call('complete', id, b.kind, String(b.query || '').slice(0, 4096)));
        if (action === 'chip-info') return json(req, res, 200, await call('chipInfo', id, String(b.ref || '').slice(0, 200)));
        if (action === 'chip-file') return json(req, res, 200, await call('chipFile', id, String(b.path || '').slice(0, 4096)));
        if (action === 'chip-image') return json(req, res, 200, { src: await call('chipImage', id, String(b.path || '').slice(0, 4096)) });
      }
      if (what === 'agents') return json(req, res, 200, { agents: await call('agents', url.searchParams.get('id') || null, url.searchParams.get('harness') || null, url.searchParams.get('light') === '1'), efforts: await call('efforts') });
      if (what === 'projects') return json(req, res, 200, await call('projects'));
      if (what === 'ssh-hosts') return json(req, res, 200, await call('sshHosts'));
      if (what === 'workspaces' && m === 'GET') return json(req, res, 200, await call('workspaces'));
      if (what === 'workspaces' && m === 'POST') { const b = await readBody(req); return json(req, res, 200, await call('createWorkspace', b.label || null)); }
      if (what === 'terminals' && m === 'GET' && !id) return json(req, res, 200, await call('terminals'));
      if (what === 'terminals' && m === 'GET' && id && (!action || action === 'screen')) return json(req, res, 200, await call('termScreen', id));
      if (what === 'terminals' && m === 'GET' && id && action === 'history') return json(req, res, 200, await call('termHistory', id));
      if (what === 'terminals' && m === 'GET' && id && action === 'stream') return json(req, res, 200, await call('termStream', id, Number(url.searchParams.get('since')) || 0));
      if (what === 'terminals' && m === 'POST' && !id) { const b = await readBody(req); return json(req, res, 200, { id: await call('termCreate', b.wsId || null, b.shell || null, b.cwd || null) }); }
      if (what === 'terminals' && m === 'POST' && id) {
        const b = await readBody(req);
        if (action === 'input') return json(req, res, 200, await call('termInput', id, String(b.text || '').slice(0, 65536)));
        if (action === 'resize') return json(req, res, 200, await call('termResize', id, Number(b.cols) || 0, Number(b.rows) || 0));
        if (action === 'release') return json(req, res, 200, await call('termRelease', id));
        if (action === 'close') return json(req, res, 200, await call('termClose', id));
        if (action === 'act' && typeof b.act === 'string') return json(req, res, 200, await call('termAct', id, b.act, actValue(b.value)));
      }
      if (what === 'image') {
        // Pasted / attached images of threads only: never an arbitrary file.
        const file = path.resolve(url.searchParams.get('path') || '');
        const type = IMG_TYPES[path.extname(file).toLowerCase()];
        if (!type || !file.startsWith(path.resolve(configDir) + path.sep)) return json(req, res, 403, { error: 'Forbidden' });
        const data = await fs.promises.readFile(file).catch(() => null);
        if (!data) return json(req, res, 404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' });
        return res.end(data);
      }
      json(req, res, 404, { error: 'Not found' });
    } catch (err) {
      try { json(req, res, err.status || 500, { error: String(err?.message || err) }); } catch {}
    }
  });
  server.on('error', err => console.error('[mobile] server:', err.message));
  server.listen(cfg.port, '0.0.0.0', () => {
    console.log(`[mobile] companion API on ${lanAddresses().map(a => `http://${a}:${cfg.port}`).join(', ') || `port ${cfg.port}`} — token in ${cfg.file}`);
  });
  // Settings → Phone app shows these and can replace the key (paired phones then need the new one).
  server.pairing = () => ({ port: cfg.port, token: cfg.token, addresses: lanAddresses().map(a => `http://${a}:${cfg.port}`), listening: server.listening, file: cfg.file });
  server.newToken = () => {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(cfg.file, 'utf8')); } catch {}
    cfg.token = crypto.randomBytes(12).toString('hex');
    try { fs.writeFileSync(cfg.file, JSON.stringify({ ...saved, token: cfg.token }, null, 2), { mode: 0o600 }); } catch {}
    tokenBuf = Buffer.from(cfg.token);
    return server.pairing();
  };
  return server;
}

// Windows Firewall: a cancelled first-run prompt leaves inbound Block rules on this exe, which win over any Allow
// rule, so the phone can't connect. Settings → Phone app checks for them and fixes it in one elevated step.
const RULE = 'TerminalVibe mobile';
const psQuote = s => `'${String(s).replace(/'/g, "''")}'`;
const powershell = script => new Promise(resolve => require('child_process').execFile('powershell.exe',
  ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  { windowsHide: true, timeout: 120000 }, (err, out) => resolve({ ok: !err, out: String(out || '').trim() })));
const blockRules = `Get-NetFirewallApplicationFilter -Program ${psQuote(process.execPath)} -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' }`;

async function firewallStatus(port) {
  if (process.platform !== 'win32') return null;
  const r = await powershell(`$b = @(${blockRules} | Where-Object Enabled -eq 'True').Count
$a = @(Get-NetFirewallRule -DisplayName ${psQuote(RULE)} -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Allow' } | Get-NetFirewallPortFilter | Where-Object LocalPort -eq '${Number(port)}').Count
"$b $a"`);
  const [blocked, allowed] = r.out.split(/\s+/).map(Number);
  return r.ok ? { blocked: blocked > 0, allowed: allowed > 0 } : null;
}

// One UAC prompt; returns the new status (unchanged if the user says No).
async function allowFirewall(port) {
  if (process.platform !== 'win32') return null;
  const inner = `${blockRules} | Remove-NetFirewallRule
Get-NetFirewallRule -DisplayName ${psQuote(RULE)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName ${psQuote(RULE)} -Direction Inbound -Protocol TCP -LocalPort ${Number(port)} -Action Allow -Profile Private,Public | Out-Null`;
  const b64 = Buffer.from(inner, 'utf16le').toString('base64');
  await powershell(`Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${b64}'`);
  return firewallStatus(port);
}

module.exports = { start, loadConfig, lanAddresses, firewallStatus, allowFirewall };
