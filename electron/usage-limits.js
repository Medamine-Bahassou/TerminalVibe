'use strict';
// Plan usage limits of the agent CLIs, asked through each CLI with its own login (as T3 Code does):
// Claude Code's get_usage control request, Codex app-server's account/rateLimits/read, Antigravity's `agy -p /usage`.
// Each window: { label, used (0-100), resetsAt (ms), mins (window length) }.
const { spawn, execFile } = require('child_process');
const { resolveLaunch } = require('./chat-sdk');

// One JSON-lines exchange with a CLI: write `lines`, resolve with the first reply `pick` accepts (null on
// timeout, exit or error). `onLine` may answer along the way.
function ask(bin, args, env, lines, pick, onLine, timeoutMs = 15000, opts = {}) {
  return new Promise(resolve => {
    const launch = resolveLaunch(bin, args);
    let cleaned = false;
    const cleanup = () => { if (cleaned) return; cleaned = true; try { opts.onExit?.(); } catch {} };
    if (!launch) { cleanup(); resolve(null); return; }
    let p;
    try { p = spawn(launch.file, launch.args, { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); }
    catch { cleanup(); resolve(null); return; }
    let buf = '', done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(timer); try { p.kill(); } catch {} resolve(v); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    p.on('error', () => { cleanup(); finish(null); });
    p.on('exit', () => { cleanup(); finish(null); });
    p.stdin.on('error', () => {});
    p.stdout.on('data', d => {
      buf += d;
      let start = 0;
      for (let i; (i = buf.indexOf('\n', start)) >= 0;) {
        const line = buf.slice(start, i); start = i + 1;
        let j; try { j = JSON.parse(line); } catch { continue; }
        // A bare `null`/scalar line (or a pick/onLine that chokes on an odd shape) must not
        // throw out of this data handler and crash the app: skip the line instead.
        if (!j || typeof j !== 'object') continue;
        try { onLine?.(j, p); } catch {}
        let v; try { v = pick(j); } catch { continue; }
        if (v !== undefined) { finish(v); break; }
      }
      if (start) buf = buf.slice(start);
    });
    for (const l of lines) p.stdin.write(JSON.stringify(l) + '\n');
  });
}

const number = n => (typeof n === 'number' || typeof n === 'string' && n.trim()) && Number.isFinite(Number(n)) ? Number(n) : null;
const pct = n => { const v = number(n); return v == null || v < 0 || v > 100 ? null : Math.round(v); };
const resetTime = value => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : null;
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

async function claudeUsage(bin, env) {
  let email = null; // the signed-in account, from the initialize reply
  const res = await ask(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'], env,
    [{ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } },
      { type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } }],
    j => j.type === 'control_response' && j.response?.request_id === 'usage' ? (j.response.response || null) : undefined,
    j => { if (j.type === 'control_response' && j.response?.request_id === 'init') email = j.response.response?.account?.email || null; });
  const usage = parseClaudeUsage(res);
  return usage || email ? { ...(usage || { plan: null, windows: [] }), email } : null;
}
const cap = s => s[0].toUpperCase() + s.slice(1);
function parseClaudeUsage(res) {
  if (!res?.rate_limits_available || !res.rate_limits) return null;
  // The session and weekly windows, then any per-model weekly one (seven_day_opus → "Weekly · Opus").
  const keys = ['five_hour', 'seven_day', ...Object.keys(res.rate_limits).filter(k => /^seven_day_(opus|sonnet|haiku|fable)$/.test(k))];
  const windows = keys.map(k => {
    const w = res.rate_limits[k];
    const used = pct(w?.utilization);
    if (used == null) return null;
    const label = k === 'five_hour' ? 'Session' : k === 'seven_day' ? 'Weekly' : `Weekly · ${cap(k.slice(10))}`;
    return { label, used, resetsAt: resetTime(w.resets_at), mins: k === 'five_hour' ? 300 : 10080 };
  }).filter(Boolean);
  return windows.length ? { plan: res.subscription_type || null, windows } : null;
}

async function codexUsage(bin, env) {
  // Rate limits (id 2) and the signed-in account (id 3); an error reply to either still counts as answered.
  let limits, email = null, replies = 0;
  const res = await ask(bin, ['app-server'], env,
    [{ method: 'initialize', id: 1, params: { clientInfo: { name: 'terminalvibe', title: 'TerminalVibe', version: '1.0.0' } } }],
    j => {
      if (j.id === 2) { limits = j.result || null; replies++; }
      else if (j.id === 3) { email = j.result?.account?.email || null; replies++; }
      return replies === 2 ? limits : undefined;
    },
    (j, p) => {
      if (j.id !== 1) return;
      p.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
      p.stdin.write(JSON.stringify({ method: 'account/rateLimits/read', id: 2, params: null }) + '\n');
      p.stdin.write(JSON.stringify({ method: 'account/read', id: 3, params: { refreshToken: false } }) + '\n');
    });
  const usage = parseCodexUsage(res);
  return usage || email ? { ...(usage || { plan: null, windows: [] }), email } : null;
}
function parseCodexUsage(res) {
  // The keyed Codex bucket is authoritative when multiple quota pools exist.
  const rl = res?.rateLimitsByLimitId?.codex || res?.rateLimits;
  if (!rl) return null;
  const label = mins => !mins ? 'Limit' : mins === 300 ? 'Session' : mins === 10080 ? 'Weekly' : mins === 43200 ? 'Monthly' : mins < 60 ? `${mins}-minute` : `${mins / 60}-hour`;
  const windows = [rl.primary, rl.secondary].filter(w => w && pct(w.usedPercent) != null)
    .map(w => { const mins = number(w.windowDurationMins); return { label: label(mins > 0 ? mins : null), used: pct(w.usedPercent), resetsAt: resetTime(w.resetsAt), mins: mins > 0 ? mins : null }; });
  return windows.length ? { plan: rl.planType || null, windows } : null;
}

// Antigravity's per-model quotas from `agy -p /usage --output-format json` (answered without starting an agent).
// Only explicit numeric quota fields count; a reset time alone does not report usage.
function parseAgyUsage(res) {
  const windows = new Map();
  const pick = (o, ...ks) => ks.map(k => o[k]).find(v => v != null);
  (function walk(o, name) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(x => walk(x, name)); return; }
    if (o.disabled === true) return;
    const own = pick(o, 'display_name', 'displayName', 'label', 'model_name', 'modelName', 'model', 'name');
    if (typeof own === 'string') name = own;
    // Quota-summary buckets all share a displayName like "Weekly Limit Remaining": name them by bucketId/id and window,
    // as t3code does (gemini-* → Gemini, 3p-* → Claude & GPT, one shared pool).
    const bucketId = typeof o.bucketId === 'string' ? o.bucketId : (typeof o.window === 'string' && typeof o.id === 'string' ? o.id : null);
    let mins = null, group = null;
    if (bucketId) {
      const id = bucketId;
      const family = /^gemini-(argon|carbon)-/.test(id) ? `Gemini ${cap(id.split('-')[1])}` : id.startsWith('gemini-') ? 'Gemini' : id.startsWith('3p-') ? 'Claude & GPT' : null;
      const span = o.window === 'weekly' ? 'Weekly' : o.window === '5h' ? 'Session' : own || 'Quota';
      mins = o.window === '5h' ? 300 : o.window === 'weekly' ? 10080 : null;
      group = id.startsWith('gemini-') ? 'gemini' : id.startsWith('3p-') ? '3p' : null;
      name = family ? `${family} · ${span}` : `${own || id}`;
    }
    const frac = pick(o, 'remaining_fraction', 'remainingFraction'), left = pick(o, 'remaining_percentage', 'remainingPercentage');
    const reset = pick(o, 'reset_time', 'resetTime', 'resets_at', 'resetsAt'), secs = pick(o, 'reset_in_seconds', 'resetInSeconds');
    const fraction = number(frac), remaining = number(left);
    const used = pct(frac != null ? (fraction != null && fraction >= 0 && fraction <= 1 ? 100 - fraction * 100 : null)
      : left != null ? (remaining != null && remaining >= 0 && remaining <= 100 ? 100 - remaining : null)
      : pick(o, 'used_percentage', 'usedPercentage'));
    if (used != null && name && !windows.has(name)) {
      const seconds = number(secs);
      windows.set(name, { label: name, used, resetsAt: resetTime(reset) || (seconds != null && seconds >= 0 ? Date.now() + seconds * 1000 : null), mins, ...(group ? { group } : {}) });
    }
    // A models map is keyed by model id ({ models: { 'gpt-5': { quotaInfo, weeklyQuotaInfo } } }): the key names the
    // child, and the weekly quota is its own window instead of a duplicate of the model's name.
    for (const [k, v] of Object.entries(o)) {
      const keyed = v && typeof v === 'object' && !Array.isArray(v) && ('quotaInfo' in v || 'weeklyQuotaInfo' in v) && !pick(v, 'display_name', 'displayName', 'label', 'name');
      walk(v, keyed ? k : k === 'weeklyQuotaInfo' ? `${name} · Weekly` : name);
    }
  })(res);
  return windows.size ? { plan: parseAgyTier(res), windows: [...windows.values()] } : null;
}
function parseAgyTier(res) {
  const tier = res?._meta?.antigravity?.tier ?? res?.tier;
  if (typeof tier === 'string') return tier.trim() || null;
  if (tier && typeof tier === 'object') {
    const name = typeof tier.name === 'string' ? tier.name.trim() : '';
    if (name) return name;
    const id = typeof tier.id === 'string' ? tier.id.trim() : '';
    if (id) return id.replace(/^g1-/, '').replace(/-tier$/, '').replace(/[-_]+/g, ' ').trim() || null;
  }
  const plan = res?.plan_tier ?? res?.command?.data?.plan_tier;
  return typeof plan === 'string' && plan.trim() ? plan.trim() : null;
}
// Antigravity's subscription tier from `agy acp` (`session/new` returns `_meta.antigravity.tier`);
// runs in its own isolated temp home so it never boots MCP servers or saves a session to real home.
async function agyTier(bin, env) {
  const fs = require('fs');
  const tmpHome = prepareAgyUsageHome(env);
  const tierEnv = { ...env, HOME: tmpHome, ...(process.platform === 'win32' ? { USERPROFILE: tmpHome } : {}) };
  let tier = null;
  const res = await ask(bin, ['acp'], tierEnv,
    [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } }],
    j => {
      if (j.id === 1) return j.error || !j.result?.agentCapabilities?._meta?.antigravity?.tier ? null : undefined;
      if (j.id === 2) {
        tier = parseAgyTier(j.result);
        return j.result?.sessionId ? undefined : tier;
      }
      if (j.id === 3) return tier;
    },
    (j, p) => {
      if (j.id === 1 && !j.error && j.result?.agentCapabilities?._meta?.antigravity?.tier) {
        p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: tmpHome, mcpServers: [] } }) + '\n');
      } else if (j.id === 2 && j.result?.sessionId) {
        p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/close', params: { sessionId: j.result.sessionId } }) + '\n');
      }
    },
    15000,
    { cwd: tmpHome, onExit: () => fs.rmSync(tmpHome, { recursive: true, force: true }) });
  return res ?? tier;
}
// Antigravity stores OAuth credentials in the OS keyring (not a JSON file), so ask it to write this run's
// log to a temp file and read the authenticated email from there, falling back to the file-backed token.
function parseAgyLogEmail(log) {
  if (typeof log !== 'string' || !log) return null;
  for (const re of [/applyAuthResult:\s*email=([^\s,]+@[^\s,]+)/g, /authenticated successfully as\s+([^\s,]+@[^\s,]+)/g]) {
    let email = null;
    for (const m of log.matchAll(re)) email = m[1].replace(/[.,;)]+$/, '');
    if (email && email.includes('@')) return email;
  }
  return null;
}
// Build an isolated temp home for `agy -p /usage` so it never boots configured MCP servers (plugins/mcp_config.json)
// or its detached `--bg-updater` child (both spawn console processes without CREATE_NO_WINDOW and flash a console on Windows).
// Keyring OAuth works directly; file-backed OAuth logins get only the token file copied over.
function prepareAgyUsageHome(env, tmpBase = require('os').tmpdir()) {
  const fs = require('fs'), os = require('os'), path = require('path');
  const dir = fs.mkdtempSync(path.join(tmpBase, 'tv-agy-usage-'));
  const appData = path.join(dir, '.gemini', 'antigravity-cli');
  fs.mkdirSync(appData, { recursive: true });
  // Touch last_check.timestamp so agy skips spawning `agy --bg-updater`.
  fs.writeFileSync(path.join(appData, 'last_check.timestamp'), '');
  const realHome = env?.HOME || env?.USERPROFILE || os.homedir();
  const tokenSrc = path.join(realHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  try {
    if (fs.existsSync(tokenSrc)) fs.writeFileSync(path.join(appData, 'antigravity-oauth-token'), fs.readFileSync(tokenSrc), { mode: 0o600 });
  } catch {}
  return dir;
}
async function agyUsage(bin, env) {
  const fs = require('fs'), path = require('path');
  const tierPromise = agyTier(bin, env).catch(() => null);
  const tmpHome = prepareAgyUsageHome(env);
  const logFile = path.join(tmpHome, 'usage.log');
  const usageEnv = { ...env, HOME: tmpHome, ...(process.platform === 'win32' ? { USERPROFILE: tmpHome } : {}) };
  const run = args => new Promise(resolve => {
    const launch = resolveLaunch(bin, args);
    if (!launch) { resolve({ err: Error(`Cannot run ${bin}`), stdout: '', stderr: '' }); return; }
    const p = execFile(launch.file, launch.args, { cwd: tmpHome, env: usageEnv, timeout: 20000, windowsHide: true, maxBuffer: 4 << 20 },
      (err, stdout, stderr) => resolve({ err, stdout: stdout || '', stderr: stderr || '' }));
    p.stdin?.end(); // signed out, it waits for a login code: answer nothing
  });
  let out = '', err = null, stderr = '', log = '';
  try {
    let r = await run(['-p', '/usage', '--output-format', 'json', '--log-file', logFile]);
    if (r.err && /log-file/i.test(r.stderr)) r = await run(['-p', '/usage', '--output-format', 'json']);
    ({ err, stdout: out, stderr } = r);
    try { log = fs.readFileSync(logFile, 'utf8'); } catch {}
  } finally {
    try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
  }
  let res;
  try { res = JSON.parse(out); } catch { res = out.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
  const usage = parseAgyUsage(res);
  const signedIn = !err && (res?.status === 'SUCCESS' || !!usage);
  const authFailed = !!err && /auth|logged in|login/i.test(stderr);
  const email = parseAgyLogEmail(log) || (authFailed ? null : agyEmail(env));
  // No quotas but signed in: still report the account (the Usage modal skips entries without windows).
  if (!usage && !email && !signedIn) return null;
  const plan = usage?.plan || (!authFailed ? await tierPromise : null);
  return { ...(usage || { windows: [] }), plan, email, ...(signedIn && !email ? { signedIn: true } : {}) };
}
// Fallback for file-backed OAuth logins (older agy or environments without an OS keyring; tokens are never used).
function agyEmail(env) {
  try {
    const home = env?.HOME || env?.USERPROFILE || require('os').homedir();
    const file = require('path').join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    const email = JSON.parse(require('fs').readFileSync(file, 'utf8')).id_token_email;
    return typeof email === 'string' && email.includes('@') ? email : null;
  } catch { return null; }
}

// { claude?: {plan, windows}, codex?: … } for the installed agents that report limits.
// ponytail: cached for a minute; every refresh spawns each CLI briefly (~1-2s, no model call).
let cache = null, pending = null, readSequence = 0;
// envFor(id): each provider's env (its config folder and env vars from Settings > Providers).
async function usageLimits(found, envFor, fresh = false) {
  const scope = JSON.stringify([found, ...['claude', 'codex', 'antigravity'].map(id => envFor(id))]);
  if (pending?.scope === scope) return pending.promise;
  if (!fresh && cache?.scope === scope && Date.now() - cache.at < 60000) return cache.value;
  const sequence = ++readSequence;
  const promise = (async () => {
    const [claude, codex, antigravity] = await Promise.all([
      found.claude ? claudeUsage(found.claude, envFor('claude')).catch(() => null) : null,
      found.codex ? codexUsage(found.codex, envFor('codex')).catch(() => null) : null,
      found.agy ? agyUsage(found.agy, envFor('antigravity')).catch(() => null) : null,
    ]);
    const value = { ...(claude ? { claude } : {}), ...(codex ? { codex } : {}), ...(antigravity ? { antigravity } : {}) };
    if (sequence === readSequence) cache = { scope, at: Date.now(), value };
    return value;
  })();
  pending = { scope, promise };
  try { return await promise; } finally { if (pending?.promise === promise) pending = null; }
}

module.exports = { usageLimits, prepareAgyUsageHome };

if (require.main === module) {
  const assert = require('assert');
  const u = parseAgyUsage({ models: [
    { label: 'Gemini 3 Pro', quotaInfo: { remainingFraction: 0.25, resetTime: '2030-01-01T00:00:00Z' } },
    { label: 'Claude Sonnet', quotaInfo: { remainingFraction: 0, resetTime: '2030-01-01T00:00:00Z' } },
    { label: 'No quota' }] });
  assert.deepStrictEqual(u.windows.map(w => [w.label, w.used]), [['Gemini 3 Pro', 75], ['Claude Sonnet', 100]]);
  assert.strictEqual(u.windows[0].resetsAt, Date.parse('2030-01-01T00:00:00Z'));
  assert.strictEqual(parseAgyUsage([{ display_name: 'x', remaining_percentage: 40 }]).windows[0].used, 60);
  assert.strictEqual(parseAgyUsage({}), null);
  const summary = parseAgyUsage({ groups: [{ displayName: 'Limits', buckets: [
    { bucketId: 'gemini-weekly', window: 'weekly', displayName: 'Weekly Limit Remaining', remainingFraction: 1 },
    { bucketId: '3p-weekly', window: 'weekly', displayName: 'Weekly Limit Remaining', remainingFraction: 0.4 },
    { bucketId: '3p-5h', window: '5h', displayName: '5h Limit Remaining', remainingFraction: 0.9 },
    { bucketId: 'gemini-off', disabled: true, remainingFraction: 0 }] }] });
  assert.deepStrictEqual(summary.windows.map(w => [w.label, w.used]), [['Gemini · Weekly', 0], ['Claude & GPT · Weekly', 60], ['Claude & GPT · Session', 10]]);
  const models = parseAgyUsage({ models: { 'gpt-5': { quotaInfo: { remainingFraction: 0.5 }, weeklyQuotaInfo: { remainingFraction: 0.2 } } } });
  assert.deepStrictEqual(models.windows.map(w => [w.label, w.used]), [['gpt-5', 50], ['gpt-5 · Weekly', 80]]);
  assert.strictEqual(parseAgyUsage({ label: 'Unknown quota', quotaInfo: { resetTime: '2030-01-01T00:00:00Z' } }), null, 'a reset alone must not invent exhausted usage');
  for (const value of [null, '', 'invalid', NaN, Infinity, -1, 101]) {
    assert.strictEqual(parseClaudeUsage({ rate_limits_available: true, rate_limits: { seven_day: { utilization: value } } }), null, 'invalid Claude values must not become zero');
    assert.strictEqual(parseCodexUsage({ rateLimits: { primary: { usedPercent: value } } }), null, 'invalid Codex values must not become zero');
  }
  const claude = parseClaudeUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 2 }, seven_day: { utilization: 97, resets_at: '2030-01-01T00:00:00Z' } } });
  assert.deepStrictEqual(claude.windows.map(w => [w.label, w.used, w.mins]), [['Session', 2, 300], ['Weekly', 97, 10080]]);
  const codex = parseCodexUsage({ rateLimits: { primary: { usedPercent: 99 } }, rateLimitsByLimitId: { codex: { planType: 'plus', primary: { usedPercent: 6, windowDurationMins: 10080, resetsAt: 1893456000 }, secondary: null } } });
  assert.deepStrictEqual(codex, { plan: 'plus', windows: [{ label: 'Weekly', used: 6, resetsAt: 1893456000000, mins: 10080 }] });
  assert.strictEqual(parseCodexUsage({ rateLimits: { primary: { usedPercent: 25, windowDurationMins: 15 } } }).windows[0].label, '15-minute');
  assert.strictEqual(parseCodexUsage({ rateLimits: { primary: { usedPercent: 0, windowDurationMins: 300 } } }).windows[0].used, 0, 'reported zero usage is valid');
  assert.strictEqual(parseAgyUsage({ name: 'Invalid model', remainingFraction: 'unknown' }), null);
  const v15 = parseAgyUsage({ command: { data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.99 },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.95 }] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1 },
      { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.8 }] }] } } });
  assert.deepStrictEqual(v15.windows.map(w => [w.label, w.used, w.mins, w.group]), [
    ['Gemini · Weekly', 1, 10080, 'gemini'], ['Gemini · Session', 5, 300, 'gemini'], ['Claude & GPT · Weekly', 0, 10080, '3p'], ['Claude & GPT · Session', 20, 300, '3p']]);
  assert.strictEqual(parseAgyLogEmail('I1209 20:59:42.731045 1 server_oauth.go:251] applyAuthResult: email=user@example.com, authMethod=consumer'), 'user@example.com');
  assert.strictEqual(parseAgyLogEmail('I1209 20:59:42.731057 1 server_oauth.go:258] OAuth: authenticated successfully as dev@example.org\n'), 'dev@example.org');
  assert.strictEqual(parseAgyLogEmail('applyAuthResult: email=, authMethod=consumer'), null);
  assert.strictEqual(parseAgyLogEmail('error getting token source: You are not logged into Antigravity.'), null);
  assert.strictEqual(parseAgyTier({ _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } } }), 'Google AI Pro');
  assert.strictEqual(parseAgyTier({ _meta: { antigravity: { tier: { id: 'g1-ultra-tier' } } } }), 'ultra');
  assert.strictEqual(parseAgyTier({ _meta: { antigravity: { tier: { id: 'free-tier' } } } }), 'free');
  assert.strictEqual(parseAgyTier({ plan_tier: 'Google AI Plus' }), 'Google AI Plus');
  assert.strictEqual(parseAgyTier({}), null);
  // Isolated agy usage home: includes last_check.timestamp (no --bg-updater) and file-backed token if present, never plugins/mcp_config.
  const fs = require('fs'), os = require('os'), path = require('path');
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ul-home-'));
  let isolated = null;
  try {
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config', 'plugins', 'context-mode'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), '{"id_token_email":"u@example.com"}');
    fs.writeFileSync(path.join(fakeHome, '.gemini', 'config', 'plugins', 'context-mode', 'mcp_config.json'), '{"mcpServers":{}}');
    isolated = prepareAgyUsageHome({ HOME: fakeHome });
    assert.strictEqual(fs.existsSync(path.join(isolated, '.gemini', 'antigravity-cli', 'last_check.timestamp')), true);
    assert.strictEqual(fs.readFileSync(path.join(isolated, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'utf8'), '{"id_token_email":"u@example.com"}');
    assert.strictEqual(fs.existsSync(path.join(isolated, '.gemini', 'config')), false, 'isolated usage home must not expose plugins or mcp_config');
  } finally {
    if (isolated) fs.rmSync(isolated, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
  console.log('usage-limits ok');
}
