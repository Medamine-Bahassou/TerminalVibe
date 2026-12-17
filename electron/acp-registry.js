'use strict';
// The official ACP Registry (https://agentclientprotocol.com/get-started/registry), T3 Code-style:
// agents are discovered dynamically from the registry index — never a hardcoded list — then resolved
// to a distribution for this platform (binary / npx / uvx), installed on demand into
// ~/.terminalvibe/tools/<agent id>/<version>/<platform>/, and spawned as a generic ACP stdio agent.
// A locally installed agent that isn't in the registry uses a `local` provider instead (providers.js):
// { source: 'local', bin: <command>, args: [<literal args>] }.
// Settings in: { source = 'acp-registry', agentId, distribution = 'auto', bin = executable override,
// args = extra launch args (registry) or the literal command args (local) }.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const MAX_REGISTRY_BYTES = 1024 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const REGISTRY_MAX_AGENTS = 1024;
const REGISTRY_TIMEOUT_MS = 30000;
const ARCHIVE_TIMEOUT_MS = 20 * 60 * 1000;
// Searches reuse an index fetched this recently; prepare always fetches the latest (as in T3 Code).
const REGISTRY_SEARCH_MAX_AGE_MS = 5 * 60 * 1000;

const AGENT_ID = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const EXACT_VERSION = 'v?[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?';
const EXACT_NPX_PACKAGE = new RegExp(`^(?:@[^/@\\s]+/[^@\\s]+|[a-z0-9][a-z0-9._-]*)@${EXACT_VERSION}$`, 'iu');
const EXACT_UVX_PACKAGE = new RegExp(`^[a-z0-9][a-z0-9._-]*(?:@|==)${EXACT_VERSION}$`, 'iu');

const isHttpsUrl = v => {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; }
};
const boundedStr = (v, max, { nonEmpty = false } = {}) =>
  typeof v === 'string' && v.length <= max && (!nonEmpty || v.trim()) ? v : null;
const strList = (v, maxItems, maxLen) =>
  Array.isArray(v) && v.length <= maxItems && v.every(x => typeof x === 'string' && x.length <= maxLen) ? [...v] : null;

// One registry agent, validated like T3 Code's schema: invalid entries are dropped, not fatal.
function normalizeAgent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = boundedStr(raw.id, 128, { nonEmpty: true });
  const name = boundedStr(raw.name, 160, { nonEmpty: true })?.trim();
  const version = boundedStr(raw.version, 128, { nonEmpty: true })?.trim();
  const description = boundedStr(raw.description, 1024);
  if (!id || !AGENT_ID.test(id) || !name || !version || !VERSION.test(version) || version === '.' || version === '..' || description === null) return null;
  const agent = { id, name, version, description, distribution: {} };
  const authors = strList(raw.authors, 16, 256);
  if (authors) agent.authors = authors;
  for (const key of ['website', 'repository', 'icon']) if (isHttpsUrl(raw[key])) agent[key] = raw[key];
  const dist = raw.distribution && typeof raw.distribution === 'object' && !Array.isArray(raw.distribution) ? raw.distribution : {};
  if (dist.binary && typeof dist.binary === 'object' && !Array.isArray(dist.binary)) {
    const binary = {};
    for (const [target, t] of Object.entries(dist.binary)) {
      if (!t || typeof t !== 'object' || !isHttpsUrl(t.archive)) continue;
      const cmd = boundedStr(t.cmd, 1024, { nonEmpty: true });
      if (!cmd) continue;
      const entry = { archive: t.archive, cmd };
      if (typeof t.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(t.sha256)) entry.sha256 = t.sha256.toLowerCase();
      const args = strList(t.args, 64, 1024); if (args) entry.args = args;
      if (t.env && typeof t.env === 'object' && !Array.isArray(t.env)) {
        const env = {};
        for (const [k, v] of Object.entries(t.env)) if (/^[^\s=]{1,256}$/.test(k) && typeof v === 'string' && v.length <= 1024) env[k] = v;
        entry.env = env;
      }
      binary[target] = entry;
    }
    if (Object.keys(binary).length) agent.distribution.binary = binary;
  }
  if (dist.npx && typeof dist.npx === 'object' && typeof dist.npx.package === 'string' && EXACT_NPX_PACKAGE.test(dist.npx.package)) {
    agent.distribution.npx = { package: dist.npx.package };
    const args = strList(dist.npx.args, 64, 1024); if (args) agent.distribution.npx.args = args;
    if (dist.npx.env && typeof dist.npx.env === 'object') agent.distribution.npx.env = dist.npx.env;
  }
  if (dist.uvx && typeof dist.uvx === 'object' && typeof dist.uvx.package === 'string' && EXACT_UVX_PACKAGE.test(dist.uvx.package)) {
    agent.distribution.uvx = { package: dist.uvx.package };
    const args = strList(dist.uvx.args, 64, 1024); if (args) agent.distribution.uvx.args = args;
    if (dist.uvx.env && typeof dist.uvx.env === 'object') agent.distribution.uvx.env = dist.uvx.env;
  }
  return agent;
}
function normalizeRegistryIndex(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.agents) || raw.agents.length > REGISTRY_MAX_AGENTS) {
    throw new Error('ACP Registry returned an invalid index.');
  }
  const version = boundedStr(raw.version, 128) || 'unknown';
  const agents = raw.agents.map(normalizeAgent).filter(Boolean);
  return { version, agents, discarded: raw.agents.length - agents.length };
}

// T3 Code's ranking: exact id/name, prefix, token prefixes, substring, authors, then description.
function searchRank(agent, query) {
  const normalized = String(query || '').trim().toLowerCase();
  if (!normalized) return 100;
  const id = agent.id.toLowerCase(), name = agent.name.toLowerCase();
  const authors = (agent.authors || []).join(' ').toLowerCase(), description = agent.description.toLowerCase();
  const terms = normalized.split(/\s+/u);
  if (id === normalized || name === normalized) return 0;
  if (id.startsWith(normalized) || name.startsWith(normalized)) return 10;
  const identityTokens = `${id} ${name}`.split(/[^a-z0-9]+/u).filter(Boolean);
  if (terms.every(t => identityTokens.some(tok => tok.startsWith(t)))) return 20;
  if (terms.every(t => id.includes(t) || name.includes(t))) return 30;
  if (terms.every(t => authors.includes(t))) return 40;
  if (terms.every(t => `${id} ${name} ${authors} ${description}`.includes(t))) return 50;
  return undefined;
}
const agentSummary = a => ({
  id: a.id, name: a.name, version: a.version, description: a.description, authors: a.authors || [],
  website: a.website || null, repository: a.repository || null, icon: a.icon || null,
  distributions: ['binary', 'npx', 'uvx'].filter(k => a.distribution[k]),
});
function searchAgents(agents, query, limit = 20) {
  return agents
    .map(a => ({ a, rank: searchRank(a, query) }))
    .filter(x => x.rank !== undefined)
    .sort((x, y) => x.rank - y.rank || x.a.id.localeCompare(y.a.id))
    .slice(0, limit)
    .map(x => agentSummary(x.a));
}

const linuxLibc = () => {
  if (process.platform !== 'linux') return undefined;
  try { return process.report?.getReport?.().header?.glibcVersionRuntime ? 'gnu' : 'musl'; } catch { return 'gnu'; }
};
function platformTargetFor(platform = process.platform, arch = process.arch, libc = platform === 'linux' ? linuxLibc() : undefined) {
  const osName = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[platform];
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : undefined;
  if (!osName || !cpu) return undefined;
  return `${osName}-${cpu}${osName === 'linux' && libc === 'musl' ? '-musl' : ''}`;
}
// Windows 11 ARM can emulate x86_64 binaries when no native build exists.
const platformCandidates = target => !target ? [] : target === 'windows-aarch64' ? ['windows-aarch64', 'windows-x86_64'] : [target];

function resolveDistribution(agent, { preference = 'auto', target, commandOverride = false } = {}) {
  const binaryTargets = platformCandidates(target).flatMap(t => commandOverride ? [t, t.replace('-musl', '')] : [t]);
  const binaryFor = binaryTargets.map(t => agent.distribution.binary?.[t] && { target: t, entry: agent.distribution.binary[t] }).find(Boolean);
  const order = preference === 'auto' ? ['binary', 'npx', 'uvx'] : [preference];
  for (const kind of order) {
    if (kind === 'binary' && binaryFor) return { kind, target: binaryFor.target, args: binaryFor.entry.args || [], env: binaryFor.entry.env || {}, binaryTarget: binaryFor.entry };
    if (kind === 'npx' && agent.distribution.npx) return { kind, args: agent.distribution.npx.args || [], env: agent.distribution.npx.env || {}, package: agent.distribution.npx.package };
    if (kind === 'uvx' && agent.distribution.uvx) return { kind, args: agent.distribution.uvx.args || [], env: agent.distribution.uvx.env || {}, package: agent.distribution.uvx.package };
  }
  return undefined;
}

// A registry `cmd` (e.g. "./kilo.exe"): safe relative segments, or undefined when it escapes.
function normalizeCommandPath(cmd) {
  if (typeof cmd !== 'string') return undefined;
  const normalized = cmd.trim().replaceAll('\\', '/').replace(/^\.\//u, '');
  const segments = normalized.split('/').filter(Boolean);
  if (!segments.length || normalized.startsWith('/') || /^[a-zA-Z]:/u.test(normalized) || segments.some(s => s === '.' || s === '..')) return undefined;
  return segments;
}
const archiveKind = url => /\.tar\.gz$|\.tgz$/i.test(url) ? 'tar_gz' : /\.tar\.bz2$/i.test(url) ? 'tar_bz2' : /\.zip$/i.test(url) ? 'zip' : 'raw';
const expand = p => p.replace(/^~(?=$|[\\/])/, os.homedir());

// Every ACP CLI owns its sign-in flow, and the registry carries no login command. Detect it from
// the CLI's own --help output instead of hardcoding providers: a direct `login`/`signin` command,
// or an `auth` group whose subcommands include `login` (kilo auth login, claude auth login, ...).
const HELP_TIMEOUT_MS = 6000;
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const LOGIN_COMMANDS = new Set(['login', 'signin', 'sign-in', 'log-in']);
const AUTH_GROUPS = /^(?:auth|authentication|account|accounts|oauth)$/i;
const parseHelpEntries = text => {
  const entries = [];
  let section = '';
  let sawSection = false;
  for (const raw of String(text || '').replace(ANSI_RE, '').split(/\r?\n/u)) {
    const line = raw.replace(/\s+$/u, '');
    const header = /^\s*([A-Za-z][A-Za-z ]*):\s*$/u.exec(line);
    if (header) { section = header[1].toLowerCase(); sawSection = true; continue; }
    // Commander/yargs/oclif list commands under a "Commands:" heading; only read that section.
    if (sawSection && !/\bcommands?\b/.test(section)) continue;
    if (!sawSection && !/^\s{2,}[A-Za-z0-9]/.test(line)) continue;
    const m = /^\s{2,}(\S(?:.*?\S)?)\s{2,}(\S.*)$/u.exec(line);
    if (!m) continue;
    const phrase = m[1].trim();
    if (phrase.startsWith('-')) continue; // option lines, not commands
    const tokens = phrase.split(/\s+/u).filter(t => /^[a-z][a-z0-9-]*$/i.test(t));
    if (tokens.length) entries.push({ tokens, desc: m[2] });
  }
  return entries;
};
function helpCommands(text, program = '', prefix = []) {
  let entries = parseHelpEntries(text);
  if (!entries.length) return [];
  // Some CLIs print every command with the binary name ("kilo auth", "kilo login"); strip it when
  // it's the program name or when every row starts with the same leading token.
  const low = s => s.toLowerCase();
  const prog = String(program || '').split(/[\\/]/u).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/iu, '');
  const first = entries[0].tokens[0];
  const allStart = tok => entries.every(e => low(e.tokens[0]) === low(tok));
  const common = prog && allStart(prog) ? prog
    : prefix.length ? ''
    : allStart(first) ? low(first) : '';
  if (common) {
    entries = entries.flatMap(e => {
      const rest = low(e.tokens[0]) === common ? e.tokens.slice(1) : e.tokens;
      return rest.length ? [{ tokens: rest, desc: e.desc }] : [];
    });
  }
  const p = prefix.map(low);
  const out = [];
  for (const e of entries) {
    let tokens = e.tokens;
    if (p.length) {
      if (tokens.length <= p.length || !p.every((x, i) => low(tokens[i]) === x)) continue;
      tokens = tokens.slice(p.length);
    }
    if (tokens.length) out.push({ name: tokens[0], desc: e.desc });
  }
  return out;
}
// Run `<file> <prefix...> <args...> --help`; resolve the combined output even when the tool exits
// non-zero (many print help on stderr or reject unknown flags with usage).
function createHelpRunner(execFileImpl, env) {
  return (file, prefix, args) => new Promise(resolve => {
    let done = false;
    const finish = (stdout, stderr) => {
      if (done) return;
      done = true;
      resolve(`${String(stdout || '')}\n${String(stderr || '')}`);
    };
    const cmdArgs = [...prefix, ...args, '--help'];
    const opts = { timeout: HELP_TIMEOUT_MS, windowsHide: true, maxBuffer: 2 * 1024 * 1024, env };
    try {
      // .cmd/.bat shims (npx.cmd) need cmd.exe; execFile can't launch them directly on Windows.
      if (process.platform === 'win32' && /\.(?:cmd|bat)$/iu.test(file)) {
        const quote = s => /[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        const line = [quote(file), ...cmdArgs.map(quote)].join(' ');
        execFileImpl(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], opts,
          (err, stdout, stderr) => finish(stdout, stderr));
      } else {
        execFileImpl(file, cmdArgs, opts, (err, stdout, stderr) => finish(stdout, stderr));
      }
    } catch { finish('', ''); }
  });
}
// An agent already installed on this PC runs instead of a registry download when its command is on
// PATH under the registry's name (or the agent id) and its --help knows the registry's leading ACP
// args: a same-named other program (Antigravity's IDE launcher) or a CLI too old for them (gemini
// with only --experimental-acp) falls back to the registry distribution.
function localCommandNames(agent) {
  const names = Object.values(agent.distribution.binary || {}).map(e => path.basename(String(e.cmd || '').replaceAll('\\', '/')).replace(/\.exe$/i, ''));
  return [...new Set([...names, agent.id])].filter(n => /^[\w.-]+$/.test(n));
}
function helpKnowsAcpArgs(help, args = [], name = '') {
  const text = String(help || '').replace(ANSI_RE, '');
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!args.length) return /acp/i.test(name); // ACP-only adapters (claude-agent-acp, vibe-acp) take no args
  // The first arg turns the CLI into an ACP agent: a subcommand (`kilo acp`) or a flag (`gemini --acp`).
  return new RegExp(`(^|[^\\w-])${esc(args[0].split('=')[0])}(?![\\w-])`, 'm').test(text);
}
async function detectLoginArgs(runHelp, file, prefix = []) {
  const topText = await runHelp(file, prefix, []);
  const program = path.basename(file);
  const top = helpCommands(topText, program);
  const direct = top.find(c => LOGIN_COMMANDS.has(c.name.toLowerCase()));
  if (direct) return [direct.name];
  const auth = top.find(c => AUTH_GROUPS.test(c.name));
  if (auth) {
    const authText = await runHelp(file, prefix, [auth.name]);
    const sub = helpCommands(authText, program, [auth.name]);
    const login = sub.find(c => LOGIN_COMMANDS.has(c.name.toLowerCase()));
    return login ? [auth.name, login.name] : [auth.name];
  }
  // A command whose own help description promises sign-in (e.g. `configure`).
  const hinted = top.find(c => /\b(?:log ?in|sign ?in|authenticate|authentication)\b/i.test(c.desc)
    && !/^(?:status|list|show|logout|whoami|version|help)$/i.test(c.name));
  return hinted ? [hinted.name] : null;
}

function createCatalog(opts = {}) {
  const cacheDir = opts.cacheDir || path.join(os.homedir(), '.terminalvibe', 'acp-registry');
  const toolsDir = opts.toolsDir || path.join(os.homedir(), '.terminalvibe', 'tools');
  const registryUrl = opts.registryUrl || ACP_REGISTRY_URL;
  const fetchImpl = opts.fetchImpl || fetch;
  const target = 'target' in opts ? opts.target : platformTargetFor(opts.platform || process.platform, opts.arch || process.arch, opts.libc);
  const exec = opts.execFileImpl || execFile;
  const detectImpl = opts.detectImpl || ((name, env) => require('./threads').detectAgents([name], env)[name] || null);
  const cachePath = path.join(cacheDir, 'registry.json');
  const state = { index: undefined, fetchedAtMs: undefined, failedAtMs: undefined, inflight: null };
  const installing = new Map(); // agent id -> in-flight prepare
  const helpRunner = createHelpRunner(opts.execFileImpl || execFile, opts.env || process.env);
  const loginCache = new Map(); // `${file}\0${prefix}` -> args | null
  const localProbe = new Map(); // `${agent id}\0${version}\0${path}` -> boolean, or the in-flight probe

  const runFile = (file, args, options = {}) => new Promise((resolve, reject) => {
    exec(file, args, { timeout: ARCHIVE_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options },
      (err, stdout) => err ? reject(err) : resolve(String(stdout || '')));
  });

  function readDiskIndex() {
    try {
      const index = normalizeRegistryIndex(JSON.parse(fs.readFileSync(cachePath, 'utf8')));
      if (index.discarded) console.warn(`[acp-registry] ignored ${index.discarded} invalid ACP Registry entries`);
      return index;
    } catch { return undefined; }
  }
  function writeDiskIndex(text) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const tmp = `${cachePath}.${process.pid}-${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, cachePath);
    } catch {}
  }
  async function fetchIndex() {
    const response = await fetchImpl(registryUrl, { signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) })
      .catch(err => { throw new Error(`Could not fetch the ACP Registry index from ${registryUrl}.`); });
    if (!response.ok) throw new Error(`Could not fetch the ACP Registry index from ${registryUrl}.`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_REGISTRY_BYTES) throw new Error('ACP Registry index is too large.');
    const text = buffer.toString('utf8');
    const index = normalizeRegistryIndex(JSON.parse(text));
    if (index.discarded) console.warn(`[acp-registry] ignored ${index.discarded} invalid ACP Registry entries`);
    writeDiskIndex(text);
    return index;
  }
  // Fetch the latest index, falling back to memory then disk when the network fails.
  function refreshIndex({ force = false } = {}) {
    if (state.inflight) return state.inflight;
    state.inflight = (async () => {
      try {
        const index = await fetchIndex();
        state.index = index; state.fetchedAtMs = Date.now(); state.failedAtMs = undefined;
        return index;
      } catch (err) {
        state.failedAtMs = Date.now();
        const fallback = state.index || readDiskIndex();
        if (fallback) { state.index = fallback; return fallback; }
        throw err;
      } finally { state.inflight = null; }
    })();
    if (!force && state.index && state.fetchedAtMs && Date.now() - state.fetchedAtMs < REGISTRY_SEARCH_MAX_AGE_MS) return Promise.resolve(state.index);
    return state.inflight;
  }
  async function recentIndex() {
    if (state.index && state.fetchedAtMs && Date.now() - state.fetchedAtMs < REGISTRY_SEARCH_MAX_AGE_MS) return state.index;
    return refreshIndex();
  }
  function cachedIndex() {
    if (state.index) return state.index;
    const disk = readDiskIndex();
    if (disk) state.index = disk;
    return disk;
  }

  const resolveExecutable = (command, env) => {
    if (!command || typeof command !== 'string') return null;
    if (/[\\/]/.test(command)) {
      const p = expand(command.trim());
      try { return fs.statSync(p).isFile() ? p : null; } catch { return null; }
    }
    return detectImpl(command.trim(), env || process.env);
  };

  const binaryInstallRoot = (agent, targetKey) => path.join(toolsDir, agent.id, encodeURIComponent(agent.version), targetKey);
  const binaryExePath = (agent, dist) => {
    const segments = dist?.binaryTarget && normalizeCommandPath(dist.binaryTarget.cmd);
    return segments && dist.target ? path.join(binaryInstallRoot(agent, dist.target), ...segments) : null;
  };

  const autoDist = settings => !settings.distribution || settings.distribution === 'auto';
  const hasOverride = settings => !!String(settings.commandPath || settings.bin || '').trim();
  // The PC's own copy, once a probe has vouched for it (sync); probeLocal runs the --help checks.
  function localFor(agent, env) {
    for (const n of localCommandNames(agent)) {
      const p = resolveExecutable(n, env);
      if (p && localProbe.get(`${agent.id}\0${agent.version}\0${p}`) === true) return p;
    }
    return null;
  }
  async function probeLocal(agent, settings, env) {
    if (!agent || !autoDist(settings) || hasOverride(settings)) return null;
    const dist = resolveDistribution(agent, { target });
    if (!dist) return null;
    for (const n of localCommandNames(agent)) {
      const p = resolveExecutable(n, env);
      if (!p || p.startsWith(toolsDir + path.sep)) continue;
      const key = `${agent.id}\0${agent.version}\0${p}`;
      if (!localProbe.has(key)) {
        localProbe.set(key, helpRunner(p, [], []).then(help => helpKnowsAcpArgs(help, dist.args, n), () => false)
          .then(ok => { localProbe.set(key, ok); return ok; }));
      }
      if (await localProbe.get(key)) return p;
    }
    return null;
  }

  // Sync inspection against the cached index only (no network): the providers-status path.
  // An unprobed PC copy is checked in the background; the next status read sees it.
  function inspectSync(settings = {}, env = process.env) {
    const source = settings.source === 'local' ? 'local' : 'acp-registry';
    if (source === 'local') {
      const command = String(settings.commandPath || settings.bin || '').trim();
      if (!command) return { status: 'unconfigured', distribution: 'local', agentId: command };
      const pathFound = resolveExecutable(command, env);
      return pathFound
        ? { status: 'ready', distribution: 'local', agentId: command, version: null, path: pathFound }
        : { status: 'missing_runner', distribution: 'local', agentId: command, version: null, path: null };
    }
    const agentId = String(settings.agentId || settings.id || '').trim();
    if (!agentId) return { status: 'unconfigured', agentId };
    const index = cachedIndex();
    if (!index) return { status: 'unknown', agentId, path: null };
    void probeLocal(index.agents.find(a => a.id === agentId), settings, env).catch(() => {});
    return inspectAgainst(index, agentId, settings, env);
  }
  function inspectAgainst(index, agentId, settings, env) {
    const agent = index.agents.find(a => a.id === agentId);
    if (!agent) return { status: 'not_found', agentId, path: null };
    const override = String(settings.commandPath || settings.bin || '').trim();
    const dist = resolveDistribution(agent, { preference: settings.distribution || 'auto', target, commandOverride: !!override });
    if (!dist) return { status: 'unsupported', agentId, version: agent.version, path: null, documentationUrl: agent.website || agent.repository || null };
    const base = { agentId, version: agent.version, distribution: dist.kind, documentationUrl: agent.website || agent.repository || null };
    if (override) {
      const p = resolveExecutable(override, env);
      return p ? { ...base, status: 'ready', path: p } : { ...base, status: 'missing_runner', runner: override, path: null };
    }
    const pc = autoDist(settings) && localFor(agent, env);
    if (pc) return { ...base, distribution: 'installed on this PC', version: null, status: 'ready', path: pc, local: true };
    if (dist.kind === 'binary') {
      const exe = binaryExePath(agent, dist);
      return exe && fs.existsSync(exe) ? { ...base, status: 'ready', path: exe } : { ...base, status: 'unprepared', path: null };
    }
    const runner = dist.kind; // 'npx' | 'uvx'
    const runnerPath = resolveExecutable(runner, env);
    return runnerPath ? { ...base, status: 'ready', path: runnerPath, runner } : { ...base, status: 'missing_runner', runner, path: null };
  }

  async function inspect(settings = {}, env = process.env) {
    if (settings.source === 'local') return inspectSync(settings, env);
    const agentId = String(settings.agentId || settings.id || '').trim();
    if (!agentId) return { status: 'unconfigured', agentId };
    let index;
    try { index = await recentIndex(); } catch (err) { return { status: 'unavailable', agentId, path: null, error: err.message }; }
    await probeLocal(index.agents.find(a => a.id === agentId), settings, env);
    return inspectAgainst(index, agentId, settings, env);
  }

  function listArchive(archive, kind) {
    const attempts = kind === 'zip' ? [['tar', ['-tf', archive]], ['unzip', ['-Z1', archive]]] : [['tar', ['-tf', archive]]];
    const tryNext = i => i >= attempts.length
      ? Promise.reject(new Error('Could not inspect the downloaded archive.'))
      : runFile(attempts[i][0], attempts[i][1]).catch(() => tryNext(i + 1));
    return tryNext(0);
  }
  async function extractArchive(archive, dest, kind) {
    try { await runFile('tar', ['-xf', archive, '-C', dest]); }
    catch (err) { if (kind !== 'zip') throw err; await runFile('unzip', ['-o', archive, '-d', dest]); }
  }

  async function downloadBinary(agent, dist, onProgress) {
    const { archive } = dist.binaryTarget;
    const response = await fetchImpl(archive, { signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Could not download ${agent.name} (${response.status}).`);
    onProgress?.({ stage: 'downloading' });
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_ARCHIVE_BYTES) throw new Error(`${agent.name} download is too large.`);
    const expected = dist.binaryTarget.sha256;
    if (expected && crypto.createHash('sha256').update(buffer).digest('hex') !== expected) {
      throw new Error(`Downloaded ${agent.name} failed its SHA-256 check.`);
    }
    return buffer;
  }

  function prepare(settings = {}, env = process.env, onProgress) {
    const agentId = String(settings.agentId || settings.id || '').trim();
    if (installing.has(agentId)) return installing.get(agentId);
    const run = (async () => {
      if (settings.source === 'local') return inspectSync(settings, env);
      let index;
      try { index = await refreshIndex({ force: true }); } catch (err) { return { status: 'unavailable', agentId, path: null, error: err.message }; }
      await probeLocal(index.agents.find(a => a.id === agentId), settings, env); // a PC copy needs no download
      const insp = inspectAgainst(index, agentId, settings, env);
      if (insp.status !== 'unprepared') return insp;
      const agent = index.agents.find(a => a.id === agentId);
      const dist = resolveDistribution(agent, { preference: settings.distribution || 'auto', target, commandOverride: !!String(settings.commandPath || settings.bin || '').trim() });
      const segments = dist && normalizeCommandPath(dist.binaryTarget.cmd);
      if (!dist || !segments) return { ...insp, status: 'unsupported' };
      onProgress?.({ stage: 'downloading' });
      const buffer = await downloadBinary(agent, dist, onProgress);
      onProgress?.({ stage: 'extracting' });
      const staging = path.join(toolsDir, `.staging-${agent.id}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
      fs.mkdirSync(staging, { recursive: true });
      try {
        const kind = archiveKind(dist.binaryTarget.archive);
        const exeStaged = path.join(staging, ...segments);
        if (kind === 'raw') {
          fs.mkdirSync(path.dirname(exeStaged), { recursive: true });
          fs.writeFileSync(exeStaged, buffer);
        } else {
          const archivePath = path.join(staging, `.archive-${agent.id}`);
          fs.writeFileSync(archivePath, buffer);
          const listing = await listArchive(archivePath, kind);
          const valid = listing.split(/\r?\n/u).map(s => s.trim()).filter(Boolean)
            .every(entry => entry === './' || normalizeCommandPath(entry) !== undefined);
          if (!valid) throw new Error(`Downloaded ${agent.name} archive contains unsafe paths.`);
          await extractArchive(archivePath, staging, kind);
          fs.rmSync(archivePath, { force: true });
        }
        if (!fs.existsSync(exeStaged)) throw new Error(`Downloaded ${agent.name} archive did not contain ${dist.binaryTarget.cmd}.`);
        if (process.platform !== 'win32') try { fs.chmodSync(exeStaged, 0o755); } catch {}
        onProgress?.({ stage: 'installing' });
        const installRoot = binaryInstallRoot(agent, dist.target);
        fs.mkdirSync(path.dirname(installRoot), { recursive: true });
        fs.rmSync(installRoot, { recursive: true, force: true });
        fs.renameSync(staging, installRoot);
      } catch (err) {
        try { fs.rmSync(staging, { recursive: true, force: true }); } catch {}
        throw err;
      }
      return inspectAgainst(index, agentId, settings, env);
    })();
    installing.set(agentId, run);
    run.finally(() => installing.delete(agentId)).catch(() => {});
    return run;
  }

  // The launch for a chat session: distribution args/env included, provider extra args appended.
  // Local providers: config args are the literal command args. Resolves (prepares) on first use.
  async function resolveLaunch(settings = {}, env = process.env, { prepare: shouldPrepare = true, onProgress } = {}) {
    const extra = Array.isArray(settings.args) ? settings.args.filter(a => typeof a === 'string' && a !== '') : [];
    if (settings.source === 'local') {
      const insp = inspectSync(settings, env);
      if (insp.status !== 'ready') throw new Error(insp.status === 'unconfigured' ? 'No local ACP command set.' : `Local ACP command not found: ${settings.commandPath || settings.bin || ''}`);
      return { file: insp.path, args: [...extra], env: {} };
    }
    const agentId = String(settings.agentId || settings.id || '').trim();
    let insp = await inspect(settings, env);
    if (insp.status === 'unprepared' && shouldPrepare) insp = await prepare(settings, env, onProgress);
    if (insp.status !== 'ready') {
      const why = {
        unconfigured: 'No ACP agent selected.',
        not_found: `ACP agent not found in the registry: ${agentId}`,
        unsupported: `ACP agent has no distribution for this platform: ${agentId}`,
        missing_runner: `ACP agent needs ${insp.runner || 'a package runner'} on PATH: ${agentId}`,
        unprepared: `ACP agent is not installed yet: ${agentId}`,
        unavailable: insp.error || 'The ACP Registry could not be read.',
      }[insp.status] || `Could not start the ACP agent: ${agentId}`;
      throw new Error(why);
    }
    const index = await recentIndex();
    const agent = index.agents.find(a => a.id === agentId);
    // Same commandOverride test inspectAgainst uses (commandPath counts too), or a musl host with a
    // commandPath override loses the gnu-binary fallback here and dist comes back undefined.
    const dist = agent && resolveDistribution(agent, { preference: settings.distribution || 'auto', target, commandOverride: !!String(settings.commandPath || settings.bin || '').trim() });
    if (!dist) throw new Error(`ACP agent has no distribution for this platform: ${agentId}`);
    const args = [...dist.args];
    if (dist.kind === 'npx' && !insp.local) args.unshift('-y', dist.package);
    if (dist.kind === 'uvx' && !insp.local) args.unshift(dist.package);
    return { file: insp.path, args: [...args, ...extra], env: { ...dist.env } };
  }

  // The command that opens this provider's interactive sign-in in a terminal: built from the
  // installed distribution (binary exe, or npx/uvx package) and the CLI's own help output.
  async function login(settings = {}, env = process.env) {
    let file, prefix = [];
    if (settings.source === 'local') {
      const insp = inspectSync(settings, env);
      if (insp.status !== 'ready' || !insp.path) return null;
      file = insp.path;
    } else {
      let insp;
      try { insp = await inspect(settings, env); } catch { return null; }
      if (insp.status !== 'ready' || !insp.path) return null;
      file = insp.path;
      const override = String(settings.commandPath || settings.bin || '').trim();
      if (!override && !insp.local) {
        const agentId = String(settings.agentId || settings.id || '').trim();
        const agent = cachedIndex()?.agents.find(a => a.id === agentId);
        const dist = agent && resolveDistribution(agent, { preference: settings.distribution || 'auto', target });
        if (dist?.kind === 'npx') prefix = ['-y', dist.package];
        else if (dist?.kind === 'uvx') prefix = [dist.package];
      }
    }
    const key = `${file}\0${prefix.join('\0')}`;
    if (loginCache.has(key)) return loginCache.get(key) && { file, args: [...prefix, ...loginCache.get(key)] };
    const args = await detectLoginArgs(helpRunner, file, prefix);
    loginCache.set(key, args);
    return args ? { file, args: [...prefix, ...args] } : null;
  }

  async function search(query = '', limit = 20) {
    const index = await recentIndex();
    return searchAgents(index.agents, query, limit);
  }

  return { search, inspect, inspectSync, prepare, resolveLaunch, login, refreshIndex, cachedIndex, target, cacheDir, toolsDir };
}

const catalog = createCatalog();

// Detect interactive CLI flags (--session / --resume / --conversation, --model, --auto) from --help
// so switching an ACP chat thread (e.g. Kilo) to Terminal mode resumes the exact same session.
const _cliResumeCache = new Map();
function parseCliResumeFlags(helpText) {
  const clean = String(helpText || '').replace(ANSI_RE, '');
  const sessionFlag = /(?:^|[\s,])--session\b/m.test(clean) ? '--session'
    : /(?:^|[\s,])--resume\b/m.test(clean) ? '--resume'
    : /(?:^|[\s,])--conversation\b/m.test(clean) ? '--conversation'
    : null;
  const modelFlag = /(?:^|[\s,])--model\b/m.test(clean) ? '--model' : null;
  const effortFlag = /(?:^|[\s,])--effort\b/m.test(clean) ? '--effort'
    : /(?:^|[\s,])--reasoning-effort\b/m.test(clean) ? '--reasoning-effort'
    : null;
  const autoFlag = /(?:^|[\s,])--auto\b/m.test(clean) ? '--auto'
    : /(?:^|[\s,])--dangerously-skip-permissions\b/m.test(clean) ? '--dangerously-skip-permissions'
    : null;
  return { sessionFlag, modelFlag, effortFlag, autoFlag };
}
function detectCliResumeFlags(file, env = process.env) {
  if (!file || typeof file !== 'string') return Promise.resolve({ sessionFlag: null, modelFlag: null, effortFlag: null, autoFlag: null });
  if (_cliResumeCache.has(file)) return Promise.resolve(_cliResumeCache.get(file));
  const runner = createHelpRunner(execFile, env);
  return runner(file, ['--help']).then(text => {
    const flags = parseCliResumeFlags(text);
    _cliResumeCache.set(file, flags);
    return flags;
  }, () => ({ sessionFlag: null, modelFlag: null, effortFlag: null, autoFlag: null }));
}
function buildCliResumeArgs(flags, { sessionId, model, effort, access } = {}) {
  const args = [];
  if (flags?.modelFlag && model && model !== 'default') args.push(flags.modelFlag, model);
  if (flags?.effortFlag && effort && effort !== 'default') args.push(flags.effortFlag, effort);
  if (flags?.autoFlag && access === 'full') args.push(flags.autoFlag);
  if (flags?.sessionFlag && sessionId) args.push(flags.sessionFlag, sessionId);
  return args;
}

module.exports = {
  ACP_REGISTRY_URL, REGISTRY_SEARCH_MAX_AGE_MS,
  createCatalog, catalog,
  search: (...a) => catalog.search(...a),
  inspect: (...a) => catalog.inspect(...a),
  inspectSync: (...a) => catalog.inspectSync(...a),
  prepare: (...a) => catalog.prepare(...a),
  resolveLaunch: (...a) => catalog.resolveLaunch(...a),
  login: (...a) => catalog.login(...a),
  normalizeAgent, normalizeRegistryIndex, searchRank, searchAgents, agentSummary,
  platformTargetFor, platformCandidates, resolveDistribution, normalizeCommandPath, archiveKind,
  helpCommands, detectLoginArgs, localCommandNames, helpKnowsAcpArgs,
  parseCliResumeFlags, detectCliResumeFlags, buildCliResumeArgs,
};

if (require.main === module) {
  const assert = require('assert');
  const agents = [
    { id: 'kilo', name: 'Kilo', version: '1.2.3', description: 'The open source coding agent', authors: ['Kilo Code'], icon: 'https://example.com/kilo.svg', distribution: { binary: { 'linux-x86_64': { archive: 'https://example.com/kilo.tar.gz', cmd: './kilo', args: ['acp'] }, 'windows-x86_64': { archive: 'https://example.com/kilo.zip', cmd: './kilo.exe', args: ['acp'] } }, npx: { package: '@kilocode/cli@1.2.3', args: ['acp'] } } },
    { id: 'zed-acp', name: 'Zed', version: '2.0.0', description: 'Editor agent', distribution: { uvx: { package: 'zed-acp@2.0.0' } } },
    { id: 'bad id', name: '', version: '..', description: 5, distribution: {} },
  ];
  const index = normalizeRegistryIndex({ version: '1.0.0', agents });
  assert.equal(index.agents.length, 2, 'invalid agents dropped');
  assert.equal(searchRank(agents[0], 'kilo'), 0);
  assert.equal(searchRank(agents[0], 'kil'), 10);
  assert.equal(searchRank(agents[0], 'coding'), 50);
  assert.equal(searchRank(agents[0], 'missing'), undefined);
  assert.deepStrictEqual(searchAgents(index.agents, '').map(a => a.id), ['kilo', 'zed-acp']);
  assert.equal(searchAgents(index.agents, 'kilo')[0].icon, 'https://example.com/kilo.svg', 'the registry icon rides along for the dialog logos');
  assert.equal(platformTargetFor('linux', 'x64', 'gnu'), 'linux-x86_64');
  assert.equal(platformTargetFor('linux', 'arm64', 'musl'), 'linux-aarch64-musl');
  assert.equal(platformTargetFor('win32', 'arm64'), 'windows-aarch64');
  const kilo = index.agents[0];
  assert.equal(resolveDistribution(kilo, { target: 'linux-x86_64' }).kind, 'binary');
  assert.equal(resolveDistribution(kilo, { target: 'windows-aarch64' }).target, 'windows-x86_64', 'ARM falls back to x86_64 emulation');
  assert.equal(resolveDistribution(kilo, { target: 'darwin-x86_64', preference: 'npx' }).package, '@kilocode/cli@1.2.3');
  assert.equal(resolveDistribution(index.agents[1], { target: 'linux-x86_64' }).kind, 'uvx');
  assert.equal(resolveDistribution(index.agents[1], { target: 'linux-x86_64', preference: 'binary' }), undefined);
  assert.deepStrictEqual(normalizeCommandPath('./bin/kilo.exe'), ['bin', 'kilo.exe']);
  assert.equal(normalizeCommandPath('../evil'), undefined);
  assert.equal(normalizeCommandPath('/abs/path'), undefined);

  (async () => {
    const fs2 = require('fs'), os2 = require('os'), path2 = require('path'), zlib = require('zlib');
    const tmp = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'tv-acp-registry-'));
    try {
      // A raw binary distribution: download, sha256 check, install, inspect ready.
      const exeBody = Buffer.from('#!/bin/sh\necho acp\n');
      const sha = crypto.createHash('sha256').update(exeBody).digest('hex');
      const rawIndex = { version: '1', agents: [{ id: 'tiny', name: 'Tiny', version: '0.1.0', description: '', distribution: { binary: { 'linux-x86_64': { archive: 'https://example.com/tiny', cmd: './tiny', sha256: sha } } } }] };
      const fakeFetch = async url => {
        if (url === ACP_REGISTRY_URL) return { ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify(rawIndex)) };
        if (url.endsWith('/tiny')) return { ok: true, arrayBuffer: async () => exeBody };
        return { ok: false, status: 404, arrayBuffer: async () => Buffer.alloc(0) };
      };
      const cat = createCatalog({ cacheDir: path2.join(tmp, 'cache'), toolsDir: path2.join(tmp, 'tools'), target: 'linux-x86_64', fetchImpl: fakeFetch, detectImpl: () => null });
      assert.deepStrictEqual((await cat.search('tiny')).map(a => a.id), ['tiny']);
      assert.equal((await cat.inspect({ agentId: 'tiny' })).status, 'unprepared');
      const prepared = await cat.prepare({ agentId: 'tiny' });
      assert.equal(prepared.status, 'ready');
      assert.ok(fs2.existsSync(path2.join(tmp, 'tools', 'tiny', '0.1.0', 'linux-x86_64', 'tiny')));
      assert.equal(cat.inspectSync({ agentId: 'tiny' }).status, 'ready');
      const launch = await cat.resolveLaunch({ agentId: 'tiny' });
      assert.deepStrictEqual(launch.args, []);
      // sha256 mismatch rejects and leaves nothing installed.
      const badFetch = async url => url === ACP_REGISTRY_URL
        ? { ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify({ version: '1', agents: [{ ...rawIndex.agents[0], version: '0.2.0' }] })) }
        : { ok: true, arrayBuffer: async () => Buffer.from('tampered') };
      const cat2 = createCatalog({ cacheDir: path2.join(tmp, 'cache2'), toolsDir: path2.join(tmp, 'tools2'), target: 'linux-x86_64', fetchImpl: badFetch, detectImpl: () => null });
      await assert.rejects(cat2.prepare({ agentId: 'tiny' }), /SHA-256/);
      assert.equal(fs2.existsSync(path2.join(tmp, 'tools2', 'tiny')), false);
      // npx without a runner is missing_runner; with one it resolves through npx -y.
      const npxIndex = { version: '1', agents: [{ id: 'tiny', name: 'Tiny', version: '0.1.0', description: '', distribution: { npx: { package: 'tiny@0.1.0', args: ['acp'] } } }] };
      const fetchNpx = async () => ({ ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify(npxIndex)) });
      const noRunner = createCatalog({ cacheDir: path2.join(tmp, 'c3'), toolsDir: path2.join(tmp, 't3'), target: 'linux-x86_64', fetchImpl: fetchNpx, detectImpl: () => null });
      assert.equal((await noRunner.inspect({ agentId: 'tiny' })).status, 'missing_runner');
      const withRunner = createCatalog({ cacheDir: path2.join(tmp, 'c4'), toolsDir: path2.join(tmp, 't4'), target: 'linux-x86_64', fetchImpl: fetchNpx, detectImpl: () => '/usr/bin/npx' });
      const npxLaunch = await withRunner.resolveLaunch({ agentId: 'tiny' });
      assert.deepStrictEqual([npxLaunch.file, ...npxLaunch.args], ['/usr/bin/npx', '-y', 'tiny@0.1.0', 'acp']);
      // Local providers resolve their command and literal args.
      const exe = path2.join(tmp, 'my-acp');
      fs2.writeFileSync(exe, 'x');
      const local = await cat.resolveLaunch({ source: 'local', bin: exe, args: ['acp', '--profile', 'x'] });
      assert.deepStrictEqual([local.file, ...local.args], [exe, 'acp', '--profile', 'x']);
      assert.equal((await cat.inspect({ source: 'local', bin: path2.join(tmp, 'nope') })).status, 'missing_runner');
      // A PC copy whose --help knows the ACP arg runs in place of the download / npx; one that
      // doesn't (a same-named other program) falls back to the registry distribution.
      const helpExec = text => (file, args, opts, cb) => cb(null, text, '');
      const pcIndex = { version: '1', agents: [{ id: 'tiny', name: 'Tiny', version: '0.1.0', description: '', distribution: { npx: { package: 'tiny@0.1.0', args: ['--acp'] } } }] };
      const fetchPc = async () => ({ ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify(pcIndex)) });
      const detectPc = name => ({ tiny: '/usr/bin/tiny', npx: '/usr/bin/npx' })[name] || null;
      const pcCat = createCatalog({ cacheDir: path2.join(tmp, 'c5'), toolsDir: path2.join(tmp, 't5'), target: 'linux-x86_64', fetchImpl: fetchPc, detectImpl: detectPc, execFileImpl: helpExec('  --acp   Start in ACP mode') });
      const pcLaunch = await pcCat.resolveLaunch({ agentId: 'tiny' });
      assert.deepStrictEqual([pcLaunch.file, ...pcLaunch.args], ['/usr/bin/tiny', '--acp']);
      assert.equal(pcCat.inspectSync({ agentId: 'tiny' }).local, true);
      const oldCat = createCatalog({ cacheDir: path2.join(tmp, 'c6'), toolsDir: path2.join(tmp, 't6'), target: 'linux-x86_64', fetchImpl: fetchPc, detectImpl: detectPc, execFileImpl: helpExec('  --experimental-acp   Old ACP mode') });
      const oldLaunch = await oldCat.resolveLaunch({ agentId: 'tiny' });
      assert.deepStrictEqual([oldLaunch.file, ...oldLaunch.args], ['/usr/bin/npx', '-y', 'tiny@0.1.0', '--acp']);
      assert.equal((await pcCat.inspect({ agentId: 'tiny', distribution: 'npx' })).path, '/usr/bin/npx'); // an explicit distribution wins
      assert.equal(helpKnowsAcpArgs('Commands:\n  kilo acp   start the ACP server', ['acp'], 'kilo'), true);
      assert.equal(helpKnowsAcpArgs('  --experimental-acp', ['acp'], 'x'), false);
    } finally { fs2.rmSync(tmp, { recursive: true, force: true }); }
    console.log('acp-registry ok');
  })().catch(err => { console.error(err); process.exit(1); });
}
