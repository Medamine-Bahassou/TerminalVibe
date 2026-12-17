// Token use and API-price estimates from the agents' own transcripts (Usage modal: Cost and Tokens tabs).
// Claude Code: ~/.claude/projects/**/*.jsonl, Codex: ~/.codex/{sessions,archived_sessions}/**/*.jsonl,
// Antigravity CLI: ~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript_full.jsonl.
// OpenCode: ~/.local/share/opencode/opencode.db.
// Every home it finds counts as an environment: this machine's, and on Windows each WSL distro's.
const fs = require('fs'), path = require('path'), os = require('os');
const { openCodeDbPath } = require('./threads');

// Prices, $ per million tokens: { input, output, cacheRead, cw5, cw1, long: { at, ...same } | null }. cw5/cw1: cache
// writes (Claude's 5-minute and 1-hour; Codex's count as cw5). `long`: the rates for a call whose prompt is over `at` tokens.
// The live list (LiteLLM's, fetched when the stats are computed, at most once a day, cached in ~/.terminalvibe) wins;
// BUILT_IN is the offline fallback. A model in neither is counted in tokens and left unpriced (never guessed).
const PRICE_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const DAY = 864e5, M = 1e6;
const fin = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const tier = (input, output, cacheRead) => ({ input, output, cacheRead, cw5: input * 1.25, cw1: input * 2 });
// [model, input, output, cache read, long tier [over N tokens, input, output, cache read]] — first match wins.
const BUILT_IN = [
  [/^claude-(fable|mythos)-5-2/, 8, 40, 0.2],
  [/^claude-(fable|mythos)-5/, 10, 50, 1],
  [/^claude-opus-5-5/, 4, 20, 0.2],
  [/^claude-opus-(5|4-[5-8])\b/, 5, 25, 0.5],
  [/^claude-opus-4/, 15, 75, 1.5],
  [/^claude-sonnet-5-5/, 2, 10, 0.1],
  [/^claude-sonnet-5\b/, 2, 10, 0.2],
  [/^claude-sonnet-4/, 3, 15, 0.3],
  [/^claude-haiku-5-5/, 0.1, 0.5, 0.01, [100000, 0.5, 2.5, 0.05]],
  [/^claude-haiku-4-5/, 1, 5, 0.1],
  [/^gpt-6(\.\d+)?-sol\b/, 2, 10, 0.1, [272000, 4, 15, 0.2]],
  [/^gpt-5\.6-luna\b/, 0.2, 1.2, 0.02, [272000, 0.4, 1.8, 0.04]],
  [/^gemini-4-neon\b/, 3, 15, 0.15],
  [/^gemini-3\.8-flash\b/, 0.75, 3.75, 0.075],
].map(([re, i, o, c, l]) => [re, { ...tier(i, o, c), long: l ? { at: l[0], ...tier(l[1], l[2], l[3]) } : null }]);

// One LiteLLM entry (per-token dollars) → a price; null when it has no plain text input/output rate.
function fromLiteLLM(e) {
  const rates = (s, base) => {
    const g = (f, d) => fin(e[f + s]) ? +(e[f + s] * M).toPrecision(12) : d;
    const input = g('input_cost_per_token', null), output = g('output_cost_per_token', base?.output ?? null);
    if (input == null || output == null) return null;
    return { input, output, cacheRead: g('cache_read_input_token_cost', base ? base.cacheRead : input),
      cw5: g('cache_creation_input_token_cost', input * 1.25), cw1: g('cache_creation_input_token_cost_above_1hr', input * 2) };
  };
  const p = e && typeof e === 'object' ? rates('') : null;
  if (!p) return null;
  const at = Math.min(...Object.keys(e).map(k => +(/^input_cost_per_token_above_(\d+)k_tokens$/.exec(k)?.[1] ?? Infinity)));
  const long = Number.isFinite(at) ? rates(`_above_${at}k_tokens`, p) : null;
  return { ...p, long: long && { at: at * 1000, ...long } };
}
// Only the agents' model families are kept (bare ids, and Google AI Studio's "gemini/…"): a small cache file.
function priceList(json) {
  const out = {};
  for (const [k, e] of Object.entries(json || {})) {
    if (!/^(gemini\/)?(claude|gpt|o\d|codex|gemini)/.test(k)) continue;
    const p = fromLiteLLM(e);
    if (p) out[k] = p;
  }
  return out;
}

const pricing = { live: null, at: 0, tried: 0, loading: null };
// Fresh list (< 1 day) → as is; else fetch; offline → the cached list even if old, or BUILT_IN. Never at app launch:
// only when the Usage modal asks for stats. The request carries nothing about the user.
function loadPrices(file, fetchImpl = globalThis.fetch, now = Date.now()) {
  return pricing.loading ||= (async () => {
    if (!pricing.live) {
      try { const c = JSON.parse(await fs.promises.readFile(file, 'utf8')); if (c?.prices) Object.assign(pricing, { live: c.prices, at: c.fetchedAt || 0 }); } catch {}
    }
    if (pricing.live && now - pricing.at < DAY) return;
    if (now - pricing.tried < 36e5 || typeof fetchImpl !== 'function') return; // offline: try again in an hour, not on every refresh
    pricing.tried = now;
    try {
      const res = await fetchImpl(PRICE_URL, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const prices = priceList(await res.json());
      if (!Object.keys(prices).some(k => k.startsWith('claude-'))) throw new Error('unexpected price list');
      Object.assign(pricing, { live: prices, at: now });
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, JSON.stringify({ fetchedAt: now, source: PRICE_URL, prices }));
    } catch {}
  })().finally(() => { pricing.loading = null; });
}

function priceOf(model) {
  const live = pricing.live;
  // Gemini's bare ids are Vertex rates (or missing): Google AI Studio's "gemini/…" first, as the CLI bills.
  const hit = live && (model.startsWith('gemini') ? live['gemini/' + model] || live[model] : live[model]);
  return hit || BUILT_IN.find(([re]) => re.test(model))?.[1] || null;
}
// One usage record's cost split by type (dollars). A cost the agent recorded itself (r.cost, OpenCode) is the total.
// shortcut: for a model in no price list its split by type (and cache savings) assumes the usual 1 : 5 : 0.1 rates,
// use OpenCode's own price list if that split must be exact.
function costOf(r) {
  const p = priceOf(r.model) || (r.cost != null ? tier(1, 5, 0.1) : null);
  if (!p) return null;
  const t = p.long && r.input + r.cacheRead + r.cw5 + r.cw1 > p.long.at ? p.long : p;
  const c = { input: r.input * t.input / M, cacheRead: r.cacheRead * t.cacheRead / M, cacheWrite: (r.cw5 * t.cw5 + r.cw1 * t.cw1) / M,
    output: r.output * t.output / M, savings: r.cacheRead * (t.input - t.cacheRead) / M };
  if (r.cost == null) return c;
  const k = r.cost / (c.input + c.cacheRead + c.cacheWrite + c.output || 1);
  return Object.fromEntries(Object.entries(c).map(([type, v]) => [type, v * k]));
}

// "claude-opus-5-5[1m]" / "claude-sonnet-4-5-20250929" / Antigravity's "gemini-4-neon-high" (effort suffix) → the priced id.
const normModel = m => String(m || 'unknown').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '').replace(/-(minimal|low|medium|high|xhigh|max)$/, '');
const num = v => Number.isFinite(v) && v > 0 ? v : 0;
const tsOf = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };

// Each parser: file text → records { key, ts, session, model, input, cacheRead, cw5, cw1, output, cost? }.
// key dedupes across files (a resumed/forked session copies earlier lines); the last copy wins.
function parseClaude(text, file) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const m = o.message, u = m?.usage;
    if (!u || o.type !== 'assistant' || m.model === '<synthetic>') continue;
    const ts = tsOf(o.timestamp);
    if (ts == null) continue;
    const cc = u.cache_creation || {}, cw = num(u.cache_creation_input_tokens);
    const cw1 = Math.min(cw, num(cc.ephemeral_1h_input_tokens));
    // One API response is written once per content block, each with the same usage: one record per message + request.
    out.push({ key: `c:${m.id || ''}:${o.requestId || ''}` + (m.id ? '' : `:${file}:${ts}`), ts, session: o.sessionId || path.basename(file, '.jsonl'), model: normModel(m.model),
      input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cw5: cw - cw1, cw1, output: num(u.output_tokens) });
  }
  return out;
}
// Codex logs running totals (token_count): each event adds its growth since the previous one. OpenAI counts cached
// (and cache-write) tokens inside input_tokens, and reasoning inside output_tokens.
function parseCodex(text, file) {
  const out = [];
  let model = 'unknown', session = null, prev = null;
  for (const line of text.split('\n')) {
    if (!line.includes('token_count') && !line.includes('turn_context') && !line.includes('session_meta')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const p = o.payload || {};
    if (o.type === 'session_meta') { session = p.id || session; continue; }
    if (o.type === 'turn_context') { model = normModel(p.model || p.collaboration_mode?.settings?.model || model); continue; }
    if (p.type !== 'token_count' || !p.info?.total_token_usage) continue;
    const t = p.info.total_token_usage, ts = tsOf(o.timestamp);
    const f = k => num(t[k]);
    // Totals that went down (a new context) restart from this event's own call.
    const base = prev && f('total_tokens') >= prev.total_tokens ? prev : null;
    const d = base ? k => f(k) - num(base[k]) : k => num((p.info.last_token_usage || t)[k]);
    prev = t;
    if (ts == null || !(d('input_tokens') || d('output_tokens'))) continue;
    const cached = d('cached_input_tokens'), written = d('cache_write_input_tokens');
    out.push({ key: `x:${o.timestamp}:${f('total_tokens')}:${f('input_tokens')}`, ts, session: session || path.basename(file, '.jsonl'), model,
      input: Math.max(0, d('input_tokens') - cached - written), cacheRead: cached, cw5: written, cw1: 0, output: d('output_tokens') });
  }
  return out;
}
// Antigravity logs each model step's tokens; input_tokens leaves out cache reads.
function parseAgy(text, file) {
  const out = [], session = path.basename(path.resolve(file, '../../..'));
  for (const line of text.split('\n')) {
    if (!line.includes('"input_tokens"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const ts = tsOf(o.created_at);
    if (ts == null || !o.model) continue;
    out.push({ key: `a:${session}:${o.step_index}`, ts, session, model: normModel(o.model),
      input: num(o.input_tokens), cacheRead: num(o.cache_read_tokens), cw5: 0, cw1: 0, output: num(o.output_tokens) });
  }
  return out;
}

// OpenCode's database: 1.x keeps messages in `message`, 2.x in `session_message` (with copies of the 1.x ones).
async function readOpenCode(file, since) {
  let db, tmp;
  try {
    // SQLite can't lock a file on a WSL share: read a copy.
    // shortcut: a checkpoint during the copy can spoil it, read again once the database changes.
    if (file.startsWith('\\\\')) {
      tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tv-opencode-'));
      const copy = path.join(tmp, 'opencode.db');
      await fs.promises.copyFile(file, copy);
      await fs.promises.copyFile(file + '-wal', copy + '-wal').catch(e => { if (e.code !== 'ENOENT') throw e; });
      file = copy;
    }
    db = new (require('node:sqlite').DatabaseSync)(file, { readOnly: !tmp });
    const out = [];
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('message', 'session_message')").all()) {
      for (const row of db.prepare(`SELECT session_id, json_extract(data, '$.tokens', '$.cost', '$.time.created', '$.model.id', '$.modelID', '$.model.providerID', '$.providerID') AS d
        FROM ${name} WHERE time_created >= ?`).all(since)) {
        const [t, cost, ts, id2, id1, provider2, provider1] = JSON.parse(row.d);
        const input = num(t?.input), cacheRead = num(t?.cache?.read), cw5 = num(t?.cache?.write), output = num(t?.output) + num(t?.reasoning);
        if (!ts || !(input + cacheRead + cw5 + output)) continue;
        // Keyed by time and tokens, not id: a forked session copies messages under new ids.
        // A cost of 0 is real for OpenCode's own (free) models; elsewhere it means a subscription or no known price.
        out.push({ key: `o:${ts}:${input}:${cacheRead}:${output}`, ts, session: row.session_id, model: String(id2 || id1 || 'unknown'),
          input, cacheRead, cw5, cw1: 0, output, ...(cost > 0 || (cost === 0 && (provider2 || provider1) === 'opencode') ? { cost } : {}) });
      }
    }
    return out;
  } catch (err) {
    console.error('[usage] opencode', err.message);
    return [];
  } finally {
    db?.close();
    if (tmp) await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

async function listJsonl(dir, since, out = [], depth = 0) {
  let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return out; }
  await Promise.all(ents.map(async e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 8) await listJsonl(p, since, out, depth + 1);
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      const st = await fs.promises.stat(p).catch(() => null);
      if (st && st.mtimeMs >= since) out.push({ file: p, st }); // older files can't hold records in range
    }
  }));
  return out;
}
async function agyFiles(home, since) {
  const brain = path.join(home, '.gemini', 'antigravity-cli', 'brain');
  let ids; try { ids = await fs.promises.readdir(brain); } catch { return []; }
  const files = await Promise.all(ids.map(async id => {
    const logs = path.join(brain, id, '.system_generated', 'logs');
    // The same steps are written to transcript.jsonl, transcript_full.jsonl and chunks/: read one.
    for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const file = path.join(logs, name), st = await fs.promises.stat(file).catch(() => null);
      if (st) return st.mtimeMs >= since ? { file, st } : null;
    }
    return null;
  }));
  return files.filter(Boolean);
}

async function openCodeFiles(home, since) {
  const file = openCodeDbPath(home);
  const [db, wal] = await Promise.all([file, file + '-wal'].map(f => fs.promises.stat(f).catch(() => null)));
  if (!db) return [];
  // New messages reach the -wal file first: both make the stamp.
  const st = { mtimeMs: Math.max(db.mtimeMs, wal?.mtimeMs || 0), size: db.size + (wal?.size || 0) };
  return st.mtimeMs >= since ? [{ file, st, since }] : [];
}

// Environments: this machine's home, and on Windows each WSL distro's users (\\wsl.localhost\<distro>\home\<user>, /root).
async function environments(distros = []) {
  const local = { id: 'local', label: { win32: 'Windows', darwin: 'macOS' }[process.platform] || 'Linux', homes: [os.homedir()] };
  const envs = [local];
  // Distro home listings are independent: read them together (order preserved).
  envs.push(...await Promise.all((process.platform === 'win32' ? distros : []).map(async d => {
    const root = `\\\\wsl.localhost\\${d}`;
    const users = await fs.promises.readdir(path.win32.join(root, 'home')).catch(() => []);
    return { id: 'wsl:' + d, label: `${d} (WSL)`, homes: [...users.map(u => path.win32.join(root, 'home', u)), path.win32.join(root, 'root')] };
  })));
  return envs;
}

const parsed = new Map(); // file → { mtimeMs, size, records } (a file is read again only once it changes)
async function recordsOf(entry, parse) {
  const hit = parsed.get(entry.file);
  if (hit && hit.mtimeMs === entry.st.mtimeMs && hit.size === entry.st.size) {
    parsed.delete(entry.file); parsed.set(entry.file, hit); // LRU refresh
    return hit.records;
  }
  const records = parse === readOpenCode ? await readOpenCode(entry.file, entry.since)
    : parse(await fs.promises.readFile(entry.file, 'utf8').catch(() => ''), entry.file);
  parsed.set(entry.file, { mtimeMs: entry.st.mtimeMs, size: entry.st.size, records });
  while (parsed.size > 32) parsed.delete(parsed.keys().next().value); // was unbounded: every file ever read stayed in RAM for the session
  return records;
}

// Every record of the last `days` days (at most 90), deduped, tagged with its environment and provider.
async function collect(envs, now = Date.now(), days = 90) {
  const since = now - (days + 1) * 864e5;
  const byKey = new Map();
  for (const env of envs) for (const home of env.homes) {
    const claudeDir = env.id === 'local' && process.env.CLAUDE_CONFIG_DIR ? process.env.CLAUDE_CONFIG_DIR : path.join(home, '.claude');
    const codexDir = env.id === 'local' && process.env.CODEX_HOME ? process.env.CODEX_HOME : path.join(home, '.codex');
    // The four listings walk unrelated trees: run them together instead of one after another
    // (results keep source order; file reading below stays batched a few at a time).
    const [claudeFilesFound, codexFilesFound, agyFilesFound, openCodeFilesFound] = await Promise.all([
      listJsonl(path.join(claudeDir, 'projects'), since),
      Promise.all([listJsonl(path.join(codexDir, 'sessions'), since), listJsonl(path.join(codexDir, 'archived_sessions'), since)]).then(([a, b]) => [...a, ...b]),
      agyFiles(home, since),
      openCodeFiles(home, since),
    ]);
    const sources = [
      ['claude', claudeFilesFound, parseClaude],
      ['codex', codexFilesFound, parseCodex],
      ['antigravity', agyFilesFound, parseAgy],
      ['opencode', openCodeFilesFound, readOpenCode],
    ];
    for (const [provider, files, parse] of sources) {
      // A few files at a time: big transcripts, and a WSL share is slow to read.
      for (let i = 0; i < files.length; i += 8) {
        const batch = await Promise.all(files.slice(i, i + 8).map(f => recordsOf(f, parse)));
        for (const records of batch) for (const r of records) if (r.ts >= since) byKey.set(env.id + r.key, { ...r, env: env.id, provider });
      }
    }
  }
  return [...byKey.values()];
}

const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const tokensOf = r => r.input + r.cacheRead + r.cw5 + r.cw1 + r.output;

// The modal's numbers for one view: range ('24h' | 7 | 30 | 90 days), environment and provider ('all' or an id).
function summarize(records, { range = 30, env = 'all', provider = 'all' } = {}, now = Date.now()) {
  const hourly = range === '24h';
  const days = hourly ? 1 : Math.min(90, Math.max(1, Number(range) || 30));
  const from = hourly ? now - 864e5 : startOfDay(now) - (days - 1) * 864e5;
  const step = hourly ? 36e5 : 864e5, first = hourly ? Math.floor(from / 36e5) * 36e5 : from;
  const buckets = [];
  for (let t = first; t <= now; t += step) buckets.push({ t, byProvider: {} });
  // Day steps follow the calendar (a DST change makes a day 23 or 25 hours): look the bucket up by day.
  const dayIndex = new Map(buckets.map((b, i) => [dayKey(b.t), i]));
  const totals = { tokens: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, costInput: 0, costCacheRead: 0, costCacheWrite: 0, costOutput: 0, savings: 0, sessions: 0 };
  const providers = new Map(), models = new Map(), byDay = new Map(), sessions = new Set(), unpriced = new Set();
  for (const r of records) {
    if (r.ts < from || r.ts > now || (env !== 'all' && r.env !== env) || (provider !== 'all' && r.provider !== provider)) continue;
    const tokens = tokensOf(r), c = costOf(r), cost = c ? c.input + c.cacheRead + c.cacheWrite + c.output : 0;
    if (!c) unpriced.add(r.model);
    Object.assign(totals, { tokens: totals.tokens + tokens, input: totals.input + r.input, cacheRead: totals.cacheRead + r.cacheRead,
      cacheWrite: totals.cacheWrite + r.cw5 + r.cw1, output: totals.output + r.output, cost: totals.cost + cost });
    if (c) Object.assign(totals, { costInput: totals.costInput + c.input, costCacheRead: totals.costCacheRead + c.cacheRead,
      costCacheWrite: totals.costCacheWrite + c.cacheWrite, costOutput: totals.costOutput + c.output, savings: totals.savings + c.savings });
    const sid = `${r.env}|${r.provider}|${r.session}`;
    sessions.add(sid);
    const p = providers.get(r.provider) || { id: r.provider, tokens: 0, cost: 0, sessions: new Set() };
    p.tokens += tokens; p.cost += cost; p.sessions.add(sid); providers.set(r.provider, p);
    const mk = r.provider + '|' + r.model, m = models.get(mk) || { model: r.model, provider: r.provider, tokens: 0, cost: 0, priced: !!c };
    m.tokens += tokens; m.cost += cost; models.set(mk, m);
    const day = dayKey(r.ts), d = byDay.get(day) || { day, tokens: 0, cost: 0, sessions: new Set() };
    d.tokens += tokens; d.cost += cost; d.sessions.add(sid); byDay.set(day, d);
    const b = buckets[hourly ? Math.floor((r.ts - first) / step) : dayIndex.get(day)];
    if (b) { const bp = b.byProvider[r.provider] ||= { tokens: 0, cost: 0 }; bp.tokens += tokens; bp.cost += cost; }
  }
  totals.sessions = sessions.size;
  const round = x => Math.round(x * 1e6) / 1e6;
  return {
    range: hourly ? '24h' : days, hourly, totals,
    providers: [...providers.values()].map(p => ({ id: p.id, tokens: p.tokens, cost: round(p.cost), sessions: p.sessions.size })).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
    models: [...models.values()].map(m => ({ ...m, cost: round(m.cost) })),
    days: [...byDay.values()].map(d => ({ day: d.day, tokens: d.tokens, cost: round(d.cost), sessions: d.sessions.size })).sort((a, b) => b.day.localeCompare(a.day)),
    buckets, unpriced: [...unpriced],
  };
}

let lastScan = null; // { at, envs, records }: the modal's tab/range/filter changes reuse one scan
async function usageStats(view = {}, { distros = [], fresh = false, pricesFile = path.join(os.homedir(), '.terminalvibe', 'model-prices.json') } = {}) {
  const prices = loadPrices(pricesFile);
  if (fresh || !lastScan || Date.now() - lastScan.at > 60000) {
    const envs = await environments(distros);
    const records = await collect(envs);
    const present = new Set(records.map(r => r.env));
    lastScan = { at: Date.now(), records, envs: envs.filter(e => e.id === 'local' || present.has(e.id)).map(({ id, label }) => ({ id, label })) };
  }
  await prices; // fetched alongside the scan
  return { envs: lastScan.envs, pricing: pricing.live ? { source: 'LiteLLM', at: pricing.at } : { source: 'built-in', at: 0 }, ...summarize(lastScan.records, view) };
}

module.exports = { usageStats, summarize, parseClaude, parseCodex, parseAgy, priceOf, costOf, normModel, loadPrices, fromLiteLLM, usageStatsInWorker };

// The first scan parses every transcript of the last 90 days (seconds, hundreds of MB): run off the main process,
// or its event loop stalls PTYs and IPC while the Usage modal opens. One long-lived worker keeps the parsed cache.
let worker = null, workerSeq = 0, workerIdleTimer = null;
const WORKER_IDLE_MS = 60000;
const workerCalls = new Map();
function scheduleWorkerIdle() {
  clearTimeout(workerIdleTimer);
  if (!worker || workerCalls.size > 0) return;
  workerIdleTimer = setTimeout(() => {
    workerIdleTimer = null;
    if (!worker || workerCalls.size > 0) return;
    const w = worker; worker = null;
    try { w.terminate(); } catch {}
  }, WORKER_IDLE_MS);
  workerIdleTimer.unref?.();
}
function usageStatsInWorker(view, opts) {
  const { Worker } = require('worker_threads');
  clearTimeout(workerIdleTimer); workerIdleTimer = null;
  if (!worker) {
    const w = new Worker(__filename, { workerData: 'usage-stats' });
    worker = w;
    w.on('message', ({ id, res, error }) => {
      const call = workerCalls.get(id); workerCalls.delete(id);
      if (error) call?.reject(new Error(error)); else call?.resolve(res);
      scheduleWorkerIdle();
    });
    const fail = e => {
      if (worker !== w) return;
      clearTimeout(workerIdleTimer); workerIdleTimer = null; worker = null;
      for (const c of workerCalls.values()) c.reject(e);
      workerCalls.clear();
    };
    w.on('error', fail);
    w.on('exit', code => fail(new Error(`usage worker exited (${code})`)));
    w.unref(); // after the listeners: adding a 'message' listener refs it again
  }
  const id = ++workerSeq;
  return new Promise((resolve, reject) => { workerCalls.set(id, { resolve, reject }); worker.postMessage({ id, view, opts }); });
}
const wt = require('worker_threads');
if (!wt.isMainThread && wt.workerData === 'usage-stats') {
  wt.parentPort.on('message', ({ id, view, opts }) => usageStats(view, opts).then(
    res => wt.parentPort.postMessage({ id, res }),
    e => wt.parentPort.postMessage({ id, error: String(e?.message || e) })));
}

if (require.main === module && wt.isMainThread) {
  const assert = require('assert');
  // Claude: one response written per content block counts once; 1-hour cache writes cost 2x input.
  const cl = (id, usage) => JSON.stringify({ type: 'assistant', sessionId: 's1', requestId: 'r' + id, timestamp: '2026-12-10T10:00:00Z',
    message: { id, model: 'claude-opus-5-5', usage } });
  const u = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 300, output_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 200, ephemeral_5m_input_tokens: 100 } };
  const claude = parseClaude([cl('m1', u), cl('m1', u), cl('m2', u), JSON.stringify({ type: 'user', message: { usage: u } })].join('\n'), 'f.jsonl');
  assert.strictEqual(claude.length, 3);
  assert.strictEqual(new Set(claude.map(r => r.key)).size, 2); // m1 twice: same key, collect() keeps one
  assert.deepStrictEqual([claude[0].cw5, claude[0].cw1], [100, 200]);
  const c = costOf(claude[0]); // opus 5.5: $4 in, $20 out, $0.20 cache read; 5m write $5, 1h write $8
  assert.ok(Math.abs(c.input + c.cacheRead + c.cacheWrite + c.output - (10 * 4 + 1000 * 0.2 + 100 * 5 + 200 * 8 + 50 * 20) / 1e6) < 1e-12);
  assert.ok(Math.abs(c.savings - 1000 * 3.8 / 1e6) < 1e-12);
  // Codex: running totals become per-event growth; a repeated event adds nothing; cached input is inside input_tokens.
  const tc = (ts, input, cached, output) => JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output },
    last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } } });
  const codex = parseCodex([JSON.stringify({ type: 'session_meta', payload: { id: 'sess' } }), JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
    tc('2026-12-10T10:00:00Z', 1000, 600, 50), tc('2026-12-10T10:00:01Z', 1000, 600, 50), tc('2026-12-10T10:01:00Z', 2500, 1800, 80)].join('\n'), 'r.jsonl');
  assert.deepStrictEqual(codex.map(r => [r.input, r.cacheRead, r.output, r.model, r.session]), [[400, 600, 50, 'gpt-6.2-sol', 'sess'], [300, 1200, 30, 'gpt-6.2-sol', 'sess']]);
  // Antigravity: effort suffix dropped from the model; cache reads are not inside input_tokens.
  const agy = parseAgy(JSON.stringify({ step_index: 3, created_at: '2026-12-10T10:00:00Z', model: 'gemini-4-neon-high', input_tokens: 500, cache_read_tokens: 4000, output_tokens: 20 }),
    '/h/.gemini/antigravity-cli/brain/conv1/.system_generated/logs/transcript_full.jsonl');
  assert.deepStrictEqual([agy[0].model, agy[0].session, agy[0].input, agy[0].cacheRead], ['gemini-4-neon', 'conv1', 500, 4000]);
  assert.strictEqual(normModel('claude-sonnet-4-5-20250929'), 'claude-sonnet-4-5');
  assert.strictEqual(normModel('claude-opus-5-5[1m]'), 'claude-opus-5-5');
  assert.strictEqual(priceOf('gpt-9-mystery'), null); // unknown models stay unpriced
  // A recorded cost is the total, whatever the price list says; 0 is free, not unpriced.
  const sum = r => { const x = costOf({ cacheRead: 500, cw5: 0, cw1: 0, input: 100, output: 10, ...r }); return x.input + x.cacheRead + x.cacheWrite + x.output; };
  for (const model of ['claude-opus-5-5', 'kimi-mystery']) assert.ok(Math.abs(sum({ model, cost: 0.5 }) - 0.5) < 1e-12);
  assert.strictEqual(sum({ model: 'gpt-5.6-luna-free', cost: 0 }), 0);
  // OpenAI long prompts (over 272K): 2x input and cache, 1.5x output; at the threshold itself, the normal rate.
  const sol = (cacheRead, output) => costOf({ model: 'gpt-6.1-sol', input: 1000, cacheRead, cw5: 0, cw1: 0, output });
  assert.ok(Math.abs(sol(271000, 100).cacheRead - 271000 * 0.1 / 1e6) < 1e-12);
  const big = sol(300000, 100);
  assert.ok(Math.abs(big.input - 1000 * 4 / 1e6) < 1e-12 && Math.abs(big.cacheRead - 300000 * 0.2 / 1e6) < 1e-12 && Math.abs(big.output - 100 * 15 / 1e6) < 1e-12);
  // summarize: range cut-off, filters, shares, sessions, daily buckets.
  const now = new Date(2026, 11, 11, 12).getTime();
  const rec = (daysAgo, provider, model, input, extra = {}) => ({ ts: now - daysAgo * 864e5, env: 'local', provider, model, session: provider + daysAgo, input, cacheRead: 0, cw5: 0, cw1: 0, output: 0, ...extra });
  const recs = [rec(0, 'claude', 'claude-opus-5-5', 1e6), rec(1.2, 'codex', 'gpt-6.2-sol', 2e5), rec(10, 'claude', 'claude-opus-5-5', 1e6), rec(40, 'claude', 'claude-opus-5-5', 1e6), rec(2, 'antigravity', 'gemini-x', 5e5)];
  const s7 = summarize(recs, { range: 7 }, now);
  assert.strictEqual(s7.buckets.length, 7);
  assert.strictEqual(s7.totals.tokens, 1.7e6);
  assert.strictEqual(s7.totals.sessions, 3);
  assert.deepStrictEqual(s7.providers.map(p => [p.id, p.cost]), [['claude', 4], ['codex', 0.4], ['antigravity', 0]]);
  assert.deepStrictEqual(s7.unpriced, ['gemini-x']);
  assert.strictEqual(summarize(recs, { range: 30 }, now).totals.tokens, 2.7e6);
  assert.strictEqual(summarize(recs, { range: 30, provider: 'codex' }, now).totals.tokens, 2e5);
  assert.strictEqual(summarize(recs, { range: 30, env: 'wsl:Ubuntu' }, now).totals.tokens, 0);
  const s24 = summarize(recs, { range: '24h' }, now);
  assert.ok(s24.hourly && s24.buckets.length >= 24 && s24.totals.tokens === 1e6);
  // Live prices: LiteLLM's per-token rates (with the long tier and 1-hour writes) replace BUILT_IN; offline falls back.
  (async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-prices-')), 'model-prices.json');
    const offline = async () => { throw new Error('offline'); };
    await loadPrices(file, offline, now);
    assert.strictEqual(priceOf('claude-opus-5-5').input, 4); // nothing cached, no network: built-in
    const list = { 'claude-opus-5-5': { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 3e-7, cache_creation_input_token_cost: 3.75e-6, cache_creation_input_token_cost_above_1hr: 6e-6 },
      'gemini/gemini-4-neon': { input_cost_per_token: 2e-6, output_cost_per_token: 1e-5 }, 'gemini-4-neon': { input_cost_per_token: 9e-6, output_cost_per_token: 9e-5 },
      'gpt-6.1-sol': { input_cost_per_token: 2e-6, output_cost_per_token: 1e-5, cache_read_input_token_cost: 1e-7, input_cost_per_token_above_272k_tokens: 4e-6, output_cost_per_token_above_272k_tokens: 1.5e-5, cache_read_input_token_cost_above_272k_tokens: 2e-7 },
      'image-model': { input_cost_per_image: 0.04 } };
    const online = async () => ({ ok: true, json: async () => list });
    await loadPrices(file, online, now + 30 * 6e4); // under an hour after a failed try: no new request
    assert.strictEqual(priceOf('claude-opus-5-5').input, 4);
    await loadPrices(file, online, now + 2 * 36e5);
    assert.deepStrictEqual(priceOf('claude-opus-5-5'), { input: 3, output: 15, cacheRead: 0.3, cw5: 3.75, cw1: 6, long: null });
    assert.strictEqual(priceOf('gemini-4-neon').input, 2); // AI Studio rate over the bare (Vertex) id
    assert.strictEqual(priceOf('claude-sonnet-5-5').input, 2); // not in the live list: built-in
    const g = costOf({ model: 'gpt-6.1-sol', input: 1000, cacheRead: 300000, cw5: 0, cw1: 0, output: 100 });
    assert.ok(Math.abs(g.input - 1000 * 4 / 1e6) < 1e-12 && Math.abs(g.output - 100 * 15 / 1e6) < 1e-12);
    // A restart offline reads the cache file.
    delete require.cache[__filename];
    const again = require(__filename);
    await again.loadPrices(file, offline, now + 9 * DAY);
    assert.strictEqual(again.priceOf('claude-opus-5-5').input, 3);
    assert.strictEqual(fromLiteLLM({ input_cost_per_image: 1 }), null);
    // OpenCode: reasoning counts as output, the 2.x copy of a 1.x message and a fork's copy count once, empty steps don't.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-oc-')), dbFile = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const db = new (require('node:sqlite').DatabaseSync)(dbFile);
    db.exec('CREATE TABLE message (session_id, time_created, data); CREATE TABLE session_message (session_id, time_created, data)');
    const add = (table, session, ts, data) => db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?)`).run(session, ts, JSON.stringify({ time: { created: ts }, ...data }));
    const tokens = { input: 100, output: 10, reasoning: 5, cache: { read: 1000, write: 20 } };
    add('message', 'ses_1', now - 2000, { role: 'assistant', modelID: 'free-model', providerID: 'opencode', cost: 0, tokens: { total: 1135, ...tokens } });
    add('session_message', 'ses_1', now - 2000, { model: { id: 'free-model', providerID: 'opencode' }, cost: 0, tokens });
    add('session_message', 'ses_fork', now - 2000, { model: { id: 'free-model', providerID: 'opencode' }, cost: 0, tokens });
    add('session_message', 'ses_1', now - 1000, { model: { id: 'kimi-mystery', providerID: 'openrouter' }, cost: 0.25, tokens });
    add('session_message', 'ses_1', now - 900, { model: { id: 'local-model', providerID: 'ollama' }, cost: 0, tokens });
    add('session_message', 'ses_1', now - 800, { model: { id: 'kimi-mystery', providerID: 'openrouter' } });
    add('session_message', 'ses_1', now - 200 * DAY, { model: { id: 'kimi-mystery', providerID: 'openrouter' }, cost: 9, tokens });
    db.close();
    const oc = summarize(await collect([{ id: 'test', homes: [home] }], now), { range: 7, provider: 'opencode' }, now);
    assert.deepStrictEqual([oc.totals.tokens, oc.totals.output, +oc.totals.cost.toFixed(9)], [3 * 1135, 45, 0.25]);
    assert.deepStrictEqual(oc.unpriced, ['local-model']);
    fs.rmSync(home, { recursive: true, force: true });
    console.log('usage-stats: ok');
  })().catch(e => { console.error(e); process.exit(1); });
}
