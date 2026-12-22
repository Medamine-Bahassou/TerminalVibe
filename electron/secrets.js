'use strict';
// In-memory secret vault for agent secret requests.
// Secrets stay in main-process memory only (never written to disk, never returned
// to agents, never exposed to renderer after submission, and wiped on pane close / exit).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { terminalEnv } = require('./terminal-env');
const { resolveExecutable } = require('./shells');

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

// Environment variables that can hijack execution, process loaders, shells, git,
// proxies, TLS trust, or TerminalVibe / agent harness internals.
const BLOCKED_EXACT = new Set([
  'PATH', 'PATHEXT', 'COMSPEC', 'IFS', 'ENV', 'BASH_ENV', 'PROMPT_COMMAND',
  'ZDOTDIR', 'SHELL', 'SHELLOPTS', 'BASHOPTS', 'PS4', 'CDPATH', 'GLOBIGNORE',
  'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED',
  'PYTHONSTARTUP', 'PYTHONPATH', 'PYTHONHOME', 'RUBYOPT', 'RUBYLIB', 'PERL5OPT', 'PERL5LIB',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM',
  'EDITOR', 'VISUAL', 'PAGER', 'BROWSER',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_HOME',
  'HOME', 'USER', 'USERNAME', 'LOGNAME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'WSLENV',
  'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'COLORTERM',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OPENCODE_CONFIG_CONTENT', 'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE',
  'MCP_TOOL_TIMEOUT',
]);

const BLOCKED_PREFIXES = ['TERMINALVIBE_', 'LD_', 'DYLD_', 'ELECTRON_', 'CLAUDE_CODE_'];

const MAX_SECRETS_PER_PANE = 64;
const MAX_SECRET_BYTES = 16384;
const MAX_EXEC_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_EXEC_TIMEOUT_MS = 60000;
const MAX_EXEC_TIMEOUT_MS = 300000;
const GRANT_TTL_MS = 30000;

function validateSecretName(name) {
  if (typeof name !== 'string' || !ENV_NAME_RE.test(name)) {
    throw new Error('Secret variable name must match /^[A-Za-z_][A-Za-z0-9_]{0,127}$/');
  }
  const upper = name.toUpperCase();
  if (BLOCKED_EXACT.has(upper) || BLOCKED_PREFIXES.some(p => upper.startsWith(p))) {
    throw new Error(`Environment variable ${name} is reserved and cannot be used as a secret`);
  }
  return name;
}

function validateSecretNames(list) {
  if (!Array.isArray(list) || !list.length || list.length > 16) {
    throw new Error('secrets must be a non-empty array of 1–16 variable names');
  }
  const unique = [];
  const seen = new Set();
  for (const item of list) {
    const valid = validateSecretName(item);
    if (!seen.has(valid)) { seen.add(valid); unique.push(valid); }
  }
  return unique;
}

function validateSecretRequestParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Secret request parameters are required');
  }
  const name = validateSecretName(params.name);
  const reason = params.reason === undefined ? '' : typeof params.reason === 'string' ? params.reason.trim() : null;
  if (reason === null || reason.length > 500) {
    throw new Error('reason must be a string up to 500 characters');
  }
  if (params.replace !== undefined && typeof params.replace !== 'boolean') {
    throw new Error('replace must be a boolean');
  }
  const paneId = typeof params.paneId === 'string' && params.paneId.trim() ? params.paneId.trim().slice(0, 128) : null;
  return { name, reason, replace: params.replace === true, paneId };
}

function validateSecretExecParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('secret-exec parameters are required');
  }
  const secrets = validateSecretNames(params.secrets);
  const hasArgv = params.argv !== undefined;
  const hasCommand = params.command !== undefined;
  if (hasArgv === hasCommand) {
    throw new Error('Specify either argv (array) or command (string), not both');
  }
  let argv = null, command = null;
  if (hasArgv) {
    if (!Array.isArray(params.argv) || !params.argv.length || params.argv.some(x => typeof x !== 'string' || x.includes('\0')) || !params.argv[0]) {
      throw new Error('argv must be a non-empty array of strings');
    }
    argv = params.argv;
  } else {
    if (typeof params.command !== 'string' || !params.command.trim() || params.command.includes('\0') || params.command.length > 32768) {
      throw new Error('command must be a non-empty string');
    }
    command = params.command;
  }
  if (typeof params.cwd !== 'string' || !path.isAbsolute(params.cwd)) {
    throw new Error('cwd must be an existing absolute directory');
  }
  try {
    if (!fs.statSync(params.cwd).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Error('cwd must be an existing absolute directory');
  }
  let timeoutMs = DEFAULT_EXEC_TIMEOUT_MS;
  if (params.timeoutMs !== undefined) {
    if (!Number.isFinite(params.timeoutMs) || params.timeoutMs < 1000 || params.timeoutMs > MAX_EXEC_TIMEOUT_MS) {
      throw new Error(`timeoutMs must be between 1000 and ${MAX_EXEC_TIMEOUT_MS}`);
    }
    timeoutMs = Math.floor(params.timeoutMs);
  }
  const paneId = typeof params.paneId === 'string' && params.paneId.trim() ? params.paneId.trim().slice(0, 128) : null;
  return { secrets, argv, command, cwd: params.cwd, timeoutMs, paneId };
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
  }
}

function buildNeedles(entries) {
  const needles = [];
  const seen = new Set();
  const push = (needle, name) => {
    if (!needle || seen.has(needle)) return;
    seen.add(needle);
    needles.push({ needle, tag: `[REDACTED:${name}]` });
  };
  for (const { name, value } of entries) {
    if (typeof value !== 'string' || !value) continue;
    if (value.length >= 3) push(value, name);
    const trimmed = value.trim();
    if (trimmed.length >= 3 && trimmed !== value) push(trimmed, name);
    if (value.length >= 4) {
      try { const enc = encodeURIComponent(value); if (enc !== value) push(enc, name); } catch {}
      const buf = Buffer.from(value, 'utf8');
      push(buf.toString('base64'), name);
      const b64url = buf.toString('base64url');
      if (b64url) push(b64url, name);
      const hex = buf.toString('hex');
      push(hex, name);
      push(hex.toUpperCase(), name);
      const jsonEsc = JSON.stringify(value).slice(1, -1);
      if (jsonEsc !== value) push(jsonEsc, name);
    }
  }
  needles.sort((a, b) => b.needle.length - a.needle.length);
  return needles;
}

// Where to end truncated output so it never stops partway through a secret, which redact() would not recognize.
function safeEnd(text, needles) {
  let end = text.length;
  for (const { needle } of needles) {
    for (let n = Math.min(needle.length, text.length); n > text.length - end; n--) {
      if (text.endsWith(needle.slice(0, n))) { end = text.length - n; break; }
    }
  }
  // Moving the end back must not split another secret that overlaps it.
  for (let prev = -1; prev !== end;) {
    prev = end;
    for (const { needle } of needles) {
      const at = text.indexOf(needle, Math.max(0, end - needle.length + 1));
      if (at !== -1 && at < end) end = at;
    }
  }
  return end;
}

function createSecretStore() {
  // scope (paneId || '__unscoped__') -> Map<varName, { value, createdAt }>
  const scopes = new Map();
  // One-time opaque grants for `launch` leaves so secret values never pass through the renderer.
  // grantId -> { env: Record<string, string>, expiresAt: number }
  const grants = new Map();

  const scopeKey = paneId => (typeof paneId === 'string' && paneId.trim() ? paneId.trim() : '__unscoped__');

  function pruneGrants() {
    const now = Date.now();
    for (const [id, g] of grants) {
      if (g.expiresAt <= now) grants.delete(id);
    }
  }

  function set(paneId, name, value) {
    validateSecretName(name);
    if (typeof value !== 'string' || !value.length) throw new Error('Secret value must not be empty');
    if (Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES) {
      throw new Error(`Secret value exceeds ${MAX_SECRET_BYTES} bytes`);
    }
    const key = scopeKey(paneId);
    let bag = scopes.get(key);
    if (!bag) { bag = new Map(); scopes.set(key, bag); }
    if (!bag.has(name) && bag.size >= MAX_SECRETS_PER_PANE) {
      throw new Error(`Too many secrets stored for this pane (max ${MAX_SECRETS_PER_PANE})`);
    }
    bag.set(name, { value, createdAt: Date.now() });
    return name;
  }

  function has(paneId, name) {
    const bag = scopes.get(scopeKey(paneId));
    return !!bag && bag.has(name);
  }

  // Names only — NEVER returns values.
  function listNames(paneId) {
    const bag = scopes.get(scopeKey(paneId));
    return bag ? [...bag.keys()].sort() : [];
  }

  // Internal lookup for authorized execution/launch in the main process only.
  function resolveEnv(paneId, names) {
    const validated = validateSecretNames(names);
    const bag = scopes.get(scopeKey(paneId));
    const missing = validated.filter(n => !bag || !bag.has(n));
    if (missing.length) {
      throw new Error(`Secret(s) not available for this pane: ${missing.join(', ')}. Request them first with request_secret (or tv.js secret-request).`);
    }
    const out = Object.create(null);
    for (const n of validated) out[n] = bag.get(n).value;
    return out;
  }

  // Issue a single-use opaque grant ID for a `launch` terminal leaf.
  function issueGrant(paneId, names) {
    pruneGrants();
    const env = resolveEnv(paneId, names);
    const grantId = crypto.randomBytes(24).toString('hex');
    grants.set(grantId, { env, expiresAt: Date.now() + GRANT_TTL_MS });
    return grantId;
  }

  function consumeGrant(grantId) {
    pruneGrants();
    if (typeof grantId !== 'string' || !grantId) return null;
    const g = grants.get(grantId);
    if (!g) return null;
    grants.delete(grantId);
    return g.expiresAt > Date.now() ? g.env : null;
  }

  function allEntries() {
    const entries = [];
    for (const bag of scopes.values()) {
      for (const [name, rec] of bag) entries.push({ name, value: rec.value });
    }
    return entries;
  }

  function redact(text) {
    if (typeof text !== 'string' || !text) return text;
    const entries = allEntries();
    if (!entries.length) return text;
    let out = text;
    for (const { needle, tag } of buildNeedles(entries)) {
      if (out.includes(needle)) out = out.split(needle).join(tag);
    }
    return out;
  }

  function revokePane(paneId) {
    if (typeof paneId !== 'string' || !paneId.trim()) return;
    scopes.delete(paneId.trim());
  }

  function clear() {
    scopes.clear();
    grants.clear();
  }

  async function exec(params) {
    const { secrets, argv, command, cwd, timeoutMs, paneId } = validateSecretExecParams(params);
    const secretEnv = resolveEnv(paneId, secrets);
    const baseEnv = terminalEnv();
    // Never expose the control RPC descriptor or pane scope to commands executed with secrets.
    delete baseEnv.TERMINALVIBE_CONTROL_FILE;
    delete baseEnv.TERMINALVIBE_PANE_ID;
    const env = { ...baseEnv, ...secretEnv };

    let file, args;
    if (argv) {
      file = resolveExecutable(argv[0]);
      args = argv.slice(1);
    } else if (process.platform === 'win32') {
      file = resolveExecutable('powershell.exe');
      args = ['-NoProfile', '-NonInteractive', '-Command', command];
    } else {
      file = '/bin/sh';
      args = ['-c', command];
    }

    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(file, args, {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32',
        });
      } catch (err) {
        reject(new Error(redact(err.message)));
        return;
      }

      const out = { chunks: [], bytes: 0 }, err = { chunks: [], bytes: 0 };
      let truncated = false, timedOut = false, settled = false;
      const append = (stream, chunk) => {
        const room = MAX_EXEC_OUTPUT_BYTES - stream.bytes;
        if (room > 0) stream.chunks.push(chunk.subarray(0, room));
        stream.bytes += chunk.length;
        if (stream.bytes >= MAX_EXEC_OUTPUT_BYTES) truncated = true;
      };
      // Decode the whole output at once: a character split between two chunks would hide a secret from redact().
      const finalText = stream => {
        const buf = Buffer.concat(stream.chunks);
        if (stream.bytes < MAX_EXEC_OUTPUT_BYTES) return redact(buf.toString('utf8'));
        const text = new StringDecoder('utf8').write(buf); // leaves out a character cut at the limit
        return redact(text.slice(0, safeEnd(text, buildNeedles(allEntries()))));
      };

      child.stdout.on('data', chunk => append(out, chunk));
      child.stderr.on('data', chunk => append(err, chunk));

      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeoutMs);

      const finish = (error, exitCode, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          reject(new Error(redact(error.message)));
          return;
        }
        resolve({
          exitCode: typeof exitCode === 'number' ? exitCode : null,
          signal: signal || null,
          timedOut,
          truncated,
          secretsUsed: secrets,
          stdout: finalText(out),
          stderr: finalText(err),
        });
      };

      child.on('error', err => finish(err));
      child.on('close', (code, signal) => finish(null, code, signal));
    });
  }

  // Clone a launch plan and replace each leaf's `secrets: [...]` with a single-use opaque `secretGrant`
  // so secret values never leave the main process / server. Validates all leaves before issuing any grant.
  function prepareLaunch(plan) {
    const hasSecrets = node => !!node && (Array.isArray(node.secrets) && node.secrets.length > 0 ||
      (Array.isArray(node.children) && node.children.some(hasSecrets)));
    if (!plan || !hasSecrets(plan.layout)) return plan;
    const callerPaneId = typeof plan.paneId === 'string' && plan.paneId.trim() ? plan.paneId.trim() : null;
    const check = node => {
      if (node.split) { node.children.forEach(check); return; }
      if (node.secrets) resolveEnv(callerPaneId, node.secrets);
    };
    check(plan.layout);
    const clone = node => {
      if (node.split) return { ...node, children: node.children.map(clone) };
      if (!node.secrets) return node;
      const { secrets, ...rest } = node;
      return { ...rest, secretGrant: issueGrant(callerPaneId, secrets) };
    };
    return { ...plan, layout: clone(plan.layout) };
  }

  return { set, has, listNames, resolveEnv, issueGrant, consumeGrant, prepareLaunch, redact, revokePane, clear, exec };
}

module.exports = {
  ENV_NAME_RE,
  validateSecretName,
  validateSecretNames,
  validateSecretRequestParams,
  validateSecretExecParams,
  createSecretStore,
};
