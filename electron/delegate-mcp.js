#!/usr/bin/env node
/**
 * TerminalVibe's MCP server for chat agents: delegate_task, that runs a subagent on a harness
 * (Codex, Claude Code or OpenCode) headless in the chat's folder, waits for it and returns its final report; and
 * orchestration_guide, the terminalvibe-orchestration skill (panes, splits, browser tabs) for every chat agent, so it
 * needn't be installed per agent in Settings > Skills. The server's instructions point agents at it.
 *
 * Chat sessions get it from chat-sdk.js (delegateMcp), launched as `electron` in Node mode. Built-ins only.
 * Env (inherited from the parent agent's env; none of it secret):
 *      TERMINALVIBE_DELEGATE_LAUNCH  {"codex":{file,args},…} (resolved executables of the enabled harnesses)
 *      TERMINALVIBE_DELEGATE_ACCESS  full | read-only | edits (the parent chat's permissions)
 *      TERMINALVIBE_DELEGATE_CWD     the chat's folder
 *      TERMINALVIBE_DATA_DIR         ~/.terminalvibe: subagents/<key>.json tells the chat which session runs it
 * Each harness's own env (API keys) comes from ~/.terminalvibe/providers.json, read here.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HARNESSES = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' };
const dataDir = () => process.env.TERMINALVIBE_DATA_DIR || path.join(require('os').homedir(), '.terminalvibe');
const PROVIDERS = path.join(require('os').homedir(), '.terminalvibe', 'providers.json'); // as providers.js
// The chat finds a call's subagent by this key (threads.js delegatedSubagents computes the same one).
// ponytail: two calls with the same harness + prompt share a key, the latest run wins; add a call id if that matters.
const delegateKey = (harness, prompt) => crypto.createHash('sha1').update(`${harness}\0${prompt}`).digest('hex').slice(0, 20);
const IMG_EXTS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
// A screenshot also lands on disk (the chat thread's images folder, where pasted images live) so the
// chat can show the saved file under the tool call, not just hand the pixels to the model. Best-effort:
// a failed save never fails the screenshot itself.
async function saveScreenshotImage(data, mimeType, paneId) {
  try {
    const ext = IMG_EXTS[mimeType] || 'png';
    const name = `screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
    const dir = /^[\w-]{1,64}$/.test(paneId || '') ? path.join(dataDir(), 'threads', paneId, 'images')
      : path.join(dataDir(), 'images');
    await fs.promises.mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    await fs.promises.writeFile(file, Buffer.from(String(data), 'base64'));
    return file;
  } catch { return null; }
}

// delegate_task browser:true: the subagent gets the browser tools and nothing else (no files, shell or web), an empty
// folder instead of the project (so no project instructions either), and hardly any context: every call is fast.
const browserServer = control => ({ command: process.execPath, args: [__filename], env: { ELECTRON_RUN_AS_NODE: '1', TERMINALVIBE_BROWSER_ONLY: '1',
  ...(control ? { TERMINALVIBE_CONTROL_FILE: control } : {}),
  ...Object.fromEntries(['TERMINALVIBE_PANE_ID', 'TERMINALVIBE_DATA_DIR'].filter(k => process.env[k]).map(k => [k, process.env[k]])) } });
const BROWSER_BRIEF = `You work in a real browser page the user watches, with the browser_* tools only (files, shell and web are off). Finish the task below exactly and completely, fast.
- Each call costs seconds, each step milliseconds. Look once (browser_read), then send the longest steps[] batch you can foresee, for all items at once, with read:true. No wait steps: named targets wait to appear and reads wait for the page to settle.
- Aim with ref, text, label or role, not with coordinates guessed from a picture.
- A list that loads more as you scroll: wheel with a row of that list as the target, several times in one batch, then read. Keep waitFor timeoutMs at 4000 or less unless something is known to be slow.
- When the page takes pasted data (tables, lists, diagrams), one paste action beats many clicks.
- Never type passwords or secrets, and buy, send or delete nothing the task does not ask for: stop and say what is needed.
- Before you finish, check the result on the page against every point of the task. Then finish (finish:true on your last browser_act, or alone) and report in a few short lines what was done and anything that was not.

Task:
`;
function browserChild(harness, { prompt, model, control }) {
  const { command, args, env } = browserServer(control);
  if (harness === 'codex') {
    const toml = JSON.stringify, c = v => ['-c', `mcp_servers.terminalvibe.${v}`];
    return { env: {}, args: ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', ...c(`command=${toml(command)}`), ...c(`args=${toml(args)}`),
      ...c(`env={${Object.entries(env).map(([k, v]) => `${k}=${toml(v)}`).join(',')}}`), ...c('tool_timeout_sec=600'), ...c('default_tools_approval_mode="approve"'), ...(model ? ['-m', model] : []), '-'] };
  }
  if (harness === 'opencode') {
    // --standalone: the shared background service would not see this config. An ordinary OpenCode session with its own
    // tools left on 'ask' (nobody is there to say yes): its free models refuse sessions whose tools were taken out.
    return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { terminalvibe: { type: 'local', command: [command, ...args], environment: env, enabled: true, timeout: 600000, codemode: false } },
      permission: { '*': 'ask', 'terminalvibe_*': 'allow' } }) }, args: ['run', '--standalone', '--format', 'json', ...(model ? ['-m', model] : []), prompt] };
  }
  return { env: { ENABLE_TOOL_SEARCH: 'false' }, args: ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { terminalvibe: { type: 'stdio', command, args, env } } }),
    '--tools', '', '--allowedTools', 'mcp__terminalvibe', ...(model ? ['--model', model] : [])] };
}
// The model the chat runs on right now (chat-sdk.js writes it next to the access pick): "harness model".
function chatModel(harness) {
  try {
    const [h, m] = fs.readFileSync(String(process.env.TERMINALVIBE_DELEGATE_ACCESS_FILE || '').replace(/\.access$/, '.model'), 'utf8').trim().split(' ');
    return h === harness && m ? m : null;
  } catch { return null; }
}

function childArgs(harness, { prompt, model }, access) {
  if (harness === 'codex') {
    // exec never asks: the parent's permissions pick the sandbox.
    const sandbox = access === 'full' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['-s', access === 'read-only' ? 'read-only' : 'workspace-write'];
    // prompt null: read from stdin ("-")
    return ['exec', '--json', '--skip-git-repo-check', ...sandbox, ...(model ? ['-m', model] : []), ...(prompt == null ? ['-'] : ['--', prompt])];
  }
  if (harness === 'opencode') {
    // model: provider/model (opencode models). Read only runs its plan agent; full access approves every ask.
    // A leading space keeps a prompt that starts with "-" from being read as a flag.
    return ['run', '--format', 'json', ...(model ? ['-m', model] : []), ...(access === 'full' ? ['--auto'] : access === 'read-only' ? ['--agent', 'plan'] : []),
      /^-/.test(prompt) ? ' ' + prompt : prompt];
  }
  const mode = access === 'full' ? 'bypassPermissions' : access === 'read-only' ? 'plan' : 'acceptEdits';
  return ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode, ...(model ? ['--model', model] : []), ...(prompt == null ? [] : ['--', prompt])];
}

// What a running subagent is doing, in a few words: the chat's Background tray shows it.
const stepOf = (name, i) => `${name || 'tool'} ${typeof i === 'string' ? i : i.command || i.file_path || i.filePath || i.path || i.pattern || i.url || i.query || i.description || ''}`;
// One JSON event from the child: the session id as soon as it is known, then the reply and the outcome.
function onChildEvent(harness, ev, run) {
  if (harness === 'codex') {
    if (ev.type === 'thread.started' && ev.thread_id) run.session(ev.thread_id);
    else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && ev.item.text) { run.report = ev.item.text; run.step?.(ev.item.text); }
    else if (ev.type === 'item.started' && ev.item) { const i = ev.item; run.step?.(i.command || i.query || i.tool || (i.changes?.[0]?.path && `Edit ${i.changes[0].path}`)); }
    else if (ev.type === 'turn.failed' || ev.type === 'error') run.error = ev.error?.message || ev.message || 'Codex failed';
  } else if (harness === 'opencode') {
    // OpenCode keeps no transcript TerminalVibe can read: record the run the way chat-sdk.js records an OpenCode
    // chat (~/.terminalvibe/acp/<session>.jsonl), so its thread shows every step and can be resumed.
    // The prompt is stamped with the run's start, not the first event's arrival (which comes after OpenCode stored
    // it): threads.js prepends OpenCode's own messages older than the first recorded line, so a late stamp doubled it.
    if (ev.sessionID && !run.sessionId) { run.session(ev.sessionID); run.record({ role: 'user', text: run.prompt, ts: new Date(run.startedAt).toISOString() }); }
    const part = ev.part || {};
    if (ev.type === 'text' && part.text?.trim()) { run.report = part.text.trim(); run.record({ role: 'assistant', text: run.report }); run.step?.(run.report); }
    else if (ev.type === 'reasoning' && part.text?.trim()) run.record({ role: 'thinking', text: part.text.trim() });
    else if (ev.type === 'tool_use' && part.state) {
      const s = part.state, input = s.input || {};
      run.step?.(stepOf(part.tool, input));
      run.record({ role: 'tool', name: String(part.tool || 'tool'), summary: clip(s.title || input.command || input.filePath || input.path || input.pattern || input.url || input.description || ''),
        detail: clip(typeof input === 'string' ? input : JSON.stringify(input, null, 2), 4000),
        ...(s.status === 'error' ? { error: true, output: String(s.error || '') } : { output: clip(String(s.output ?? (Array.isArray(s.content) ? s.content.map(c => c?.text || '').filter(Boolean).join('\n') : '')), 64000) }) });
    } else if (ev.type === 'error') run.error = ev.error?.data?.message || ev.error?.message || ev.error?.name || 'OpenCode failed';
  } else {
    if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) run.session(ev.session_id);
    else if (ev.type === 'assistant' && !ev.parent_tool_use_id) for (const c of ev.message?.content || []) run.step?.(c.type === 'tool_use' ? stepOf(c.name, c.input || {}) : c.type === 'text' ? c.text : '');
    else if (ev.type === 'result') { run.report = String(ev.result || ''); if (ev.is_error) run.error = run.report || ev.subtype || 'Claude Code failed'; }
  }
}
const clip = (s, n = 200) => (s = String(s ?? ''), s.length > n ? s.slice(0, n - 1) + '…' : s);

// ── Model discovery ──
// The calling agent cannot guess a harness's model ids, so delegate_task takes whatever list_models returns.
// Codex: its own cache (the file behind main.js's chat:models). OpenCode: the `opencode models` CLI (one
// provider/model per line), probed with a timeout. Claude Code: the CLI's family aliases and older
// versions (as in app.js's model picker) — other full claude-* ids are accepted as-is since there is no list to check them against.
const CLAUDE_MODELS = [{ id: 'opus', name: 'Claude Opus 5.6' }, { id: 'sonnet', name: 'Claude Sonnet 5.6' },
  { id: 'haiku', name: 'Claude Haiku 5.5' }, { id: 'fable', name: 'Claude Fable 5.2' },
  ...['Opus 5.5', 'Opus 5', 'Opus 4.8', 'Opus 4.7', 'Opus 4.6', 'Sonnet 5.5', 'Sonnet 5', 'Haiku 4.5', 'Fable 5.1', 'Fable 5']
    .map(n => ({ id: `claude-${n.toLowerCase().replace(/[ .]/g, '-')}`, name: `Claude ${n}` }))];
const MODEL_TTL = 60000, OPENCODE_PROBE_MS = 8000;
// key -> { at, value: Promise<...> }: coalesces concurrent probes and caches successes and failures alike.
const modelCache = new Map();
function cached(key, load) {
  const hit = modelCache.get(key);
  if (hit && Date.now() - hit.at < MODEL_TTL) return hit.value;
  const value = Promise.resolve().then(load);
  modelCache.set(key, { at: Date.now(), value });
  return value;
}
const launchFor = harness => json(process.env.TERMINALVIBE_DELEGATE_LAUNCH || '{}', {})[harness];
function providerFor(harness) {
  try { return json(fs.existsSync(PROVIDERS) ? fs.readFileSync(PROVIDERS, 'utf8') : '{}', {})?.[harness] || {}; } catch { return {}; }
}
// The harness's own env (its provider settings over the parent agent's), as delegate() spawns it.
function childEnv(harness, provider = providerFor(harness)) {
  const env = { ...process.env };
  for (const k of ['ELECTRON_RUN_AS_NODE', 'TERMINALVIBE_DELEGATE_HARNESS', 'TERMINALVIBE_DELEGATE_LAUNCH', 'TERMINALVIBE_DELEGATE_ACCESS', 'TERMINALVIBE_DELEGATE_ACCESS_FILE', 'TERMINALVIBE_DELEGATE_CWD']) delete env[k];
  if (provider.env && typeof provider.env === 'object') for (const [k, v] of Object.entries(provider.env)) if (/^[A-Za-z_]\w{0,127}$/.test(k) && typeof v === 'string') env[k] = v;
  // An OpenCode chat's config carries this server and its rules: a subagent has neither, on any harness.
  if (harness === 'opencode' && env.OPENCODE_CONFIG_CONTENT) try {
    const c = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
    delete c.mcp?.terminalvibe;
    if (Array.isArray(c.instructions)) c.instructions = c.instructions.filter(f => path.basename(String(f)) !== 'opencode-rules.md');
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify(c);
  } catch {}
  const configEnv = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' }[harness];
  if (configEnv && typeof provider.configDir === 'string' && provider.configDir.trim()) env[configEnv] = provider.configDir.trim().replace(/^~(?=$|[\\/])/, require('os').homedir());
  return env;
}
function codexModels(env) {
  const file = path.join(env.CODEX_HOME || path.join(require('os').homedir(), '.codex'), 'models_cache.json');
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const models = (Array.isArray(d.models) ? d.models : []).filter(x => x && x.slug && x.visibility === 'list')
      .map(x => ({ id: String(x.slug), name: String(x.display_name || x.slug) }));
    return models.length ? { models, source: file } : null;
  } catch { return null; }
}
function probeOpenCodeModels(launch, env, cwd) {
  if (!launch?.file) return Promise.resolve(null);
  return new Promise(resolve => {
    let child, out = '', settled = false;
    const finish = v => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} finish(null); }, OPENCODE_PROBE_MS);
    try { child = spawn(launch.file, [...(launch.args || []), 'models'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); }
    catch { finish(null); return; }
    child.stdout.setEncoding('utf8').on('data', c => { out = (out + c).slice(-1048576); });
    child.on('error', () => finish(null));
    child.on('close', () => {
      const models = [...new Set(out.split(/\r?\n/).map(s => s.trim()).filter(s => /^[^\s]+\/[^\s]+$/.test(s)))];
      finish(models.length ? models : null);
    });
  });
}
// { harness, models: [{id,name}] | null, source } — models is null when the list could not be loaded
// (callers then pass the agent's model through unchecked rather than rejecting it). opts overrides
// { env, launch, cwd, codexHome } for tests; delegate() uses the process defaults.
async function listModels(harness, opts = {}) {
  const env = opts.env || childEnv(harness);
  if (harness === 'claude') return { harness, models: CLAUDE_MODELS, source: 'Claude Code (opus, sonnet, haiku and fable are aliases for the latest model of each family)' };
  if (harness === 'codex') {
    const home = opts.codexHome || env.CODEX_HOME;
    const r = await cached(`codex:${home || ''}`, () => codexModels({ ...env, CODEX_HOME: home }));
    return { harness, models: r?.models || null, source: r?.source || path.join(home || path.join(require('os').homedir(), '.codex'), 'models_cache.json') };
  }
  if (harness === 'opencode') {
    const launch = opts.launch !== undefined ? opts.launch : launchFor('opencode');
    const cwd = opts.cwd || (fs.existsSync(process.env.TERMINALVIBE_DELEGATE_CWD || '') ? process.env.TERMINALVIBE_DELEGATE_CWD : undefined);
    const ids = await cached(`opencode:${launch?.file || ''}:${(launch?.args || []).join('\0')}:${cwd || ''}:${env.CODEX_HOME || ''}`,
      () => probeOpenCodeModels(launch, env, cwd));
    return { harness, models: ids ? ids.map(id => ({ id, name: id })) : null, source: '`opencode models`' };
  }
  return { harness, models: null, source: '' };
}
const showChoices = ids => ids.length > 40 ? `${ids.slice(0, 40).join(', ')}, … (${ids.length} total — call list_models)` : ids.join(', ');
const unknownModel = (harness, name, ids) => ({ error: `Unknown ${HARNESSES[harness]} model "${name}". Valid models: ${showChoices(ids)}. Call list_models for the current list, or omit model for the harness default.` });
// Validate/normalize the agent's model before spawning: { model } (null = harness default) or { error }.
async function normalizeModel(harness, raw, opts = {}) {
  if (raw == null) return { model: null };
  const m = String(raw).trim();
  if (!m || m.toLowerCase() === 'default') return { model: null };
  if (/\s/.test(m)) return { error: `Invalid ${HARNESSES[harness]} model "${m}": model ids contain no spaces. Call list_models for the valid models.` };
  if (harness === 'claude') {
    const alias = CLAUDE_MODELS.find(x => x.id === m.toLowerCase());
    if (alias) return { model: alias.id };
    if (/^claude-[a-z0-9][a-z0-9.\-]*(\[\d+[mk]\])?$/i.test(m)) return { model: m.toLowerCase() };
    return unknownModel(harness, m, [...CLAUDE_MODELS.map(x => x.id), 'claude-<full model id, e.g. claude-opus-4-5-20250929>']);
  }
  const r = await listModels(harness, opts);
  const ids = r.models?.map(x => x.id) || null;
  if (harness === 'codex') {
    if (!ids?.length) return { model: m }; // list unavailable: pass through unchecked
    const hit = ids.find(id => id === m) || ids.find(id => id.toLowerCase() === m.toLowerCase());
    return hit ? { model: hit } : unknownModel(harness, m, ids);
  }
  // OpenCode: provider/model[#variant]
  const hash = m.indexOf('#'), base = hash >= 0 ? m.slice(0, hash) : m, variant = hash >= 0 ? m.slice(hash) : '';
  if (!base.includes('/')) {
    if (ids?.length) {
      const seg = id => id.slice(id.indexOf('/') + 1);
      const exact = ids.filter(id => seg(id).toLowerCase() === base.toLowerCase());
      const hits = exact.length ? exact : ids.filter(id => seg(id).toLowerCase().startsWith(base.toLowerCase()));
      if (hits.length === 1) return { model: hits[0] + variant };
      if (hits.length > 1) return { error: `"${m}" matches several OpenCode models: ${showChoices(hits)}. Pass the full provider/model id.` };
    }
    return { error: `OpenCode model "${m}" needs a provider: pass provider/model as listed by list_models (for example opencode/hy4-flash-free), or omit model for the harness default.` };
  }
  if (!ids?.length) return { model: m }; // list unavailable: pass through unchecked
  const hit = ids.find(id => id === base) || ids.find(id => id.toLowerCase() === base.toLowerCase());
  return hit ? { model: hit + variant } : unknownModel(harness, m, ids);
}

const json = (v, fallback) => { try { return JSON.parse(v) ?? fallback; } catch { return fallback; } };
// The chat's permission pick right now (TerminalVibe rewrites the file when it changes), else the one at start.
function currentAccess() {
  try {
    const a = fs.readFileSync(process.env.TERMINALVIBE_DELEGATE_ACCESS_FILE || '', 'utf8').trim();
    if (['full', 'read-only', 'edits'].includes(a)) return a;
  } catch {}
  return ['full', 'read-only', 'edits'].includes(process.env.TERMINALVIBE_DELEGATE_ACCESS) ? process.env.TERMINALVIBE_DELEGATE_ACCESS : 'read-only';
}
const running = new Map(); // request id -> child process
const liveRuns = new Map(); // run id -> { id, shortId, state, child, promise }: this server's delegate_task runs, kept after finishing so their result stays askable
const shortIdOf = id => String(id || '').split('.').slice(0, 2).join('.');
const runsDir = () => path.join(dataDir(), 'subagents');
// Every run file (this server's and other chats'), newest first; live in-memory state wins over the file.
function allRuns() {
  const byId = new Map();
  try {
    for (const n of fs.readdirSync(runsDir())) {
      if (!n.endsWith('.json')) continue;
      try {
        const state = JSON.parse(fs.readFileSync(path.join(runsDir(), n), 'utf8'));
        if (state && state.harness) byId.set(state.id || n.slice(0, -5), { state, live: null });
      } catch {}
    }
  } catch {}
  for (const rec of liveRuns.values()) byId.set(rec.id, { state: rec.state, live: rec });
  return [...byId.entries()].map(([id, r]) => ({ ...r, id, shortId: shortIdOf(id) }));
}
// A run still marked running whose process is gone was stopped (its server died with it).
const runStatusOf = r => (r.state.status === 'running' && !r.live && r.state.pid && !pidAlive(r.state.pid) ? 'stopped' : r.state.status);
function fmtDur(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`;
}
// ── The chat's Background tray (main.js) ──
const stopFile = id => path.join(runsDir(), `${id}.stop`);
const settledRuns = new Set(); // files that can't change any more: not read again on each poll
// The background runs a chat has going, oldest first.
async function chatRuns(pane) {
  let names = []; try { names = await fs.promises.readdir(runsDir()); } catch { return []; }
  const runs = await Promise.all(names.filter(n => n.endsWith('.json') && !settledRuns.has(n)).map(async n => {
    let s; try { s = JSON.parse(await fs.promises.readFile(path.join(runsDir(), n), 'utf8')); } catch { return null; } // being written: next poll
    if (s?.status !== 'running' || !s.pid || !pidAlive(s.pid)) { if (s?.pid || s?.status !== 'running') settledRuns.add(n); return null; }
    return s.background && s.pane === pane ? { id: s.id, harness: s.harness, sessionId: s.sessionId, model: s.model, description: s.description || s.promptHead || 'Subagent', last: s.last, startedAt: s.startedAt, pid: s.pid } : null;
  }));
  return runs.filter(Boolean).sort((a, b) => a.startedAt - b.startedAt);
}
// Stop from the chat. The run belongs to the agent's own MCP server: the note tells it this was the user, not a crash.
async function stopRun(pane, id) {
  const run = (await chatRuns(pane)).find(r => r.id === id);
  if (!run) return false;
  try { fs.writeFileSync(stopFile(id), ''); } catch {}
  killTree({ pid: run.pid, exitCode: null, kill: () => process.kill(run.pid, 'SIGTERM') });
  return true;
}
const runLabel = r => r.state.description || r.state.promptHead || 'subagent';
// Find one run by full/short id, id prefix, or session id (or a unique session prefix of 4+ chars).
function findRun(query) {
  const q = String(query || '').trim();
  if (!q) return { error: 'id is required: pass a run id from delegate_task or list_subagents (a session id works too).' };
  const runs = allRuns();
  const exact = runs.filter(r => r.id === q || r.shortId === q || r.state.sessionId === q);
  const hits = exact.length ? exact : runs.filter(r => r.id.startsWith(q) || (q.length >= 4 && r.state.sessionId?.startsWith(q)));
  if (hits.length === 1) return { run: hits[0] };
  if (!hits.length) return { error: `No subagent run matches "${q}". Call list_subagents for the current runs.` };
  return { error: `"${q}" matches several subagents: ${hits.map(r => r.shortId).join(', ')}. Pass a full run id.` };
}
function runSummary(r) {
  const st = r.state, status = runStatusOf(r), began = st.startedAt ? new Date(st.startedAt).toISOString() : 'unknown';
  const timing = st.endedAt ? `started ${began}, took ${fmtDur(st.endedAt - (st.startedAt || st.endedAt))}` : `running since ${began} (${fmtDur(Date.now() - (st.startedAt || Date.now()))})`;
  return `- ${r.shortId} · ${HARNESSES[st.harness] || st.harness}${st.model ? ` (${st.model})` : ''} · ${status} · ${timing}${st.sessionId ? ` · session ${st.sessionId}` : ''} — "${clip(runLabel(r), 120)}"`;
}
async function listSubagentsText({ status, limit } = {}) {
  const want = ['running', 'completed', 'failed', 'stopped'].includes(status) ? status : null;
  if (status && !want) return `status must be one of: running, completed, failed, stopped.`;
  const cap = Math.min(100, Math.max(1, Number(limit) || 20));
  const runs = allRuns()
    .filter(r => !want || runStatusOf(r) === want)
    .sort((a, b) => {
      const rank = r => runStatusOf(r) === 'running' ? 0 : 1;
      return rank(a) - rank(b) || (b.state.startedAt || 0) - (a.state.startedAt || 0);
    })
    .slice(0, cap);
  if (!runs.length) return 'No subagents yet: delegate_task runs show up here while they run and after they finish.';
  return `Subagents (run id · harness · status · timing · task). Ask about one with subagent_status, fetch its report with get_subagent_result, stop it with cancel_subagent:\n${runs.map(runSummary).join('\n')}`;
}
function subagentStatusText(r) {
  const st = r.state, status = runStatusOf(r);
  const lines = [
    `Run ${r.id}`,
    `Harness: ${HARNESSES[st.harness] || st.harness}${st.model ? `, model ${st.model}` : ''}`,
    `Status: ${status}`,
    st.startedAt ? `Started: ${new Date(st.startedAt).toISOString()}${st.endedAt ? `, ended ${new Date(st.endedAt).toISOString()} (took ${fmtDur(st.endedAt - st.startedAt)})` : ` (${fmtDur(Date.now() - st.startedAt)} so far)`}` : 'Started: unknown',
    st.sessionId ? `Session: ${st.sessionId} (shown as a subagent thread in the chat)` : 'Session: not started yet',
    `Task: ${runLabel(r)}`,
  ];
  if (st.promptHead) lines.push(`Prompt: ${st.promptHead}`);
  if (status === 'failed' && st.error) lines.push(`Error: ${st.error}`);
  if (r.live && status === 'running') lines.push('Live in this chat session: get_subagent_result with wait:true blocks until it finishes.');
  return lines.join('\n');
}
// A finished run's report (or failure) as a tool result; a running one says so unless wait blocks for it.
async function subagentResult(r, { wait = false, timeoutMs } = {}) {
  const st = r.state;
  if (r.live?.promise && st.status === 'running') {
    if (!wait) return { text: `Subagent ${r.shortId} is still running (${fmtDur(Date.now() - (st.startedAt || Date.now()))}). Call again with wait:true to block until it finishes, or subagent_status to check progress.` };
    const cap = Math.min(1800000, Math.max(1000, Number(timeoutMs) || 600000));
    const done = await Promise.race([r.live.promise, new Promise(res => setTimeout(() => res(null), cap))]);
    if (!done) return { text: `Subagent ${r.shortId} is still running after ${fmtDur(cap)}; it was not stopped. Check subagent_status, or call get_subagent_result again with wait:true.` };
  }
  const status = runStatusOf(r);
  if (status === 'running') return { text: `Subagent ${r.shortId} is still running in another chat session${st.sessionId ? ` (session ${st.sessionId})` : ''}; its report lands in that chat. Its live thread is openable there.` };
  if (status === 'failed') return { text: `The subagent failed: ${st.error || 'failed'}`, isError: true };
  if (status === 'stopped') return { text: 'The subagent failed: Stopped', isError: true };
  if (typeof st.report === 'string' && st.report) return { text: st.report };
  return { text: `Subagent ${r.shortId} completed${st.sessionId ? ` (session ${st.sessionId})` : ''}, but no report was stored for it (it finished before reports were kept). Ask its own thread for the outcome.` };
}
async function cancelSubagent(r) {
  const st = r.state;
  if (st.status !== 'running' || !r.live?.child) {
    return runStatusOf(r) === 'running'
      ? { text: `Subagent ${r.shortId} is running in another chat session, so it cannot be cancelled from here; stop it there (its chat's Stop).`, isError: true }
      : { text: `Subagent ${r.shortId} already finished (${runStatusOf(r)}); nothing to cancel.` };
  }
  r.live.child.cancel();
  await r.live.promise.catch(() => {});
  return { text: `Stopped subagent ${r.shortId} (${HARNESSES[st.harness] || st.harness}${st.sessionId ? `, session ${st.sessionId}` : ''}).` };
}
// The whole tree: npm shims and agents start their own children (Windows has no process groups to signal).
function killTree(child) {
  if (child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} } }
}
async function delegate(input, requestId, hooks = {}) {
  const harness = input?.harness, prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
  let model = typeof input?.model === 'string' && input.model.trim() ? input.model.trim() : null;
  if (!HARNESSES[harness]) return { error: `harness must be one of: ${Object.keys(HARNESSES).join(', ')}` };
  if (!prompt) return { error: 'prompt is required' };
  const launch = launchFor(harness);
  if (!launch?.file) return { error: `${HARNESSES[harness]} is not installed or is disabled in TerminalVibe (Settings > Providers)` };
  const browser = input.browser === true;
  if (browser && !process.env.TERMINALVIBE_PANE_ID) return { error: 'browser:true needs a TerminalVibe chat' };
  const cwd = browser ? path.join(dataDir(), 'scratch', 'browser-task') : process.env.TERMINALVIBE_DELEGATE_CWD || process.cwd();
  if (browser) { fs.mkdirSync(cwd, { recursive: true }); model = model || chatModel(harness); }
  if (!fs.existsSync(cwd)) return { error: `The project folder no longer exists: ${cwd}` };
  // The harness's own settings from Settings > Providers (its env, config folder) over the parent agent's env,
  // read from the file here so no API key passes through another agent's env or command line.
  const env = childEnv(harness);
  // Reject/normalize the model up front (MCP probe, cached) instead of failing late inside the child.
  let checked = await normalizeModel(harness, model, { env, launch, cwd });
  // No model asked for, on the chat's own harness: the chat's model, as its built-in subagents would use.
  if (!model && !checked.error) { const own = chatModel(harness); if (own) { const r = await normalizeModel(harness, own, { env, launch, cwd }); if (!r.error) checked = r; } }
  if (checked.error) return { error: checked.error };
  model = checked.model;
  const dir = path.join(dataDir(), 'subagents');
  // One file per run: the same prompt delegated twice (or at once) keeps two runs, matched to their calls by time.
  const startedAt = Date.now();
  const key = delegateKey(harness, prompt);
  const id = `${key}.${startedAt}.${process.pid}.${requestId ?? 0}`;
  const file = path.join(dir, `${id}.json`);
  // description/promptHead/report/error ride along so list_subagents & co. can answer after this process is gone.
  const state = { id, harness, sessionId: null, status: 'running', model, pid: null, startedAt, endedAt: null,
    pane: process.env.TERMINALVIBE_PANE_ID || null, background: input.background === true, last: null, // for the chat's Background tray (chatRuns)
    description: clip(String(input.description || '').trim(), 200) || null, promptHead: clip(prompt.replace(/\s+/g, ' '), 300), report: null, error: null };
  let stepTimer = null;
  const save = () => { clearTimeout(stepTimer); stepTimer = null; try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(state)); } catch {} };
  // Codex and Claude Code read the prompt from stdin: no command-line length limit, no prompt taken for a flag.
  const viaStdin = harness !== 'opencode';
  let worker = null;
  if (browser) {
    try { worker = browserChild(harness, { prompt: BROWSER_BRIEF + prompt, model, control: resolveControl().file }); }
    catch (err) { return { error: err.message }; }
  }
  const args = worker ? worker.args : childArgs(harness, { prompt: viaStdin ? null : prompt, model }, currentAccess());
  if (worker) Object.assign(env, worker.env, { PWD: cwd });
  let record = null;
  const promise = new Promise(resolve => {
    let child;
    try {
      child = spawn(launch.file, [...(launch.args || []), ...args], { cwd, env, stdio: [viaStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    } catch (err) { resolve({ error: err.message }); return; }
    if (requestId !== undefined) running.set(requestId, child);
    record = { id, shortId: shortIdOf(id), state, child, promise: null };
    liveRuns.set(id, record);
    while (liveRuns.size > 100) { const first = liveRuns.keys().next().value; if (liveRuns.get(first).state.status === 'running') break; liveRuns.delete(first); }
    state.pid = child.pid || null;
    save();
    if (viaStdin) { child.stdin.on('error', () => {}); child.stdin.end(worker ? BROWSER_BRIEF + prompt : prompt); }
    const acp = path.join(dataDir(), 'acp');
    const run = {
      prompt, report: '', error: null, sessionId: null, startedAt,
      session: id => { run.sessionId = state.sessionId = id; save(); },
      step: text => { const t = clip(String(text || '').replace(/\s+/g, ' ').trim(), 160); if (!t || t === state.last || state.status !== 'running') return; state.last = t; stepTimer ||= setTimeout(save, 1000); },
      record: item => { if (!/^[\w-]{8,64}$/.test(run.sessionId || '')) return; try { fs.mkdirSync(acp, { recursive: true }); fs.appendFileSync(path.join(acp, run.sessionId + '.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...item }) + '\n'); } catch {} },
    };
    let buf = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (line) try { onChildEvent(harness, JSON.parse(line), run); } catch {}
      }
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    let done = false;
    const finish = (error, status = error ? 'failed' : 'completed') => {
      if (done) return; done = true;
      if (requestId !== undefined) running.delete(requestId);
      const stop = stopFile(id); // Stop pressed in the chat (stopRun)
      if (fs.existsSync(stop)) { error = 'Stopped by the user'; status = 'stopped'; try { fs.unlinkSync(stop); } catch {} }
      Object.assign(state, { status, endedAt: Date.now(), error: error || null, report: error ? null : String(run.report || '(no reply)').slice(0, 64000) });
      save();
      resolve(error ? { error, sessionId: state.sessionId, status } : { report: run.report || '(no reply)', sessionId: state.sessionId, status });
    };
    child.cancel = () => { killTree(child); finish('Stopped', 'stopped'); };
    child.on('error', err => finish(err.code === 'ENOENT' ? `${HARNESSES[harness]} was not found: ${launch.file}` : err.message));
    child.on('close', (code, signal) => {
      // A final event line with no trailing newline is still an event; a signal kill is a failure, not a completion.
      const line = buf.trim(); buf = '';
      if (line) try { onChildEvent(harness, JSON.parse(line), run); } catch {}
      const tail = stderr.trim().split('\n').filter(Boolean).pop();
      finish(run.error || (code ? tail || `${HARNESSES[harness]} exited with code ${code}`
        : signal ? tail || `${HARNESSES[harness]} was terminated by ${signal}` : null));
    });
  });
  if (record) { record.promise = promise; try { hooks.onRun?.(record); } catch {} }
  return promise;
}

// ── How subagents are started, the same for every harness ──
// Each harness has a subagent tool of its own and reads MCP instructions differently (or not at all), so each one used
// to do it its own way. These rules reach the agent as system text where it takes any (chat-sdk.js delegateMcp: Claude
// Code, Codex, OpenCode) and are summed up in delegate_task's description for the rest (ACP agents).
// They don't fit in the MCP instructions: those are capped at 4096 characters and the OpenUI brief needs them.
const selfNote = own => HARNESSES[own] ? `Your own harness is "${own}": use it unless the user names another.` : 'Pick the harness the user names, else any installed one.';
// When to reach for the browser and secret tools, and in which order. The tool descriptions say how; agents that load
// tools on demand never see those until they already decided to use one. The skill has the same rules for the rest.
const TOOL_ROUTING = `# Browser tests and secrets in TerminalVibe
The terminalvibe MCP server's browser_* and request_secret / run_with_secret tools. Use them on your own when the request calls for it; the user need not name them.
- The user asks to test, check or try out a web app or a flow in it (e2e, smoke test, "does checkout work?"): drive the real page with browser_*. If they ask for the project's own suite (Playwright, Cypress), run that in the shell instead. API, CLI and unit tests need no browser.
- Order for such a test: (1) read the scripts, test config and .env.example to learn what it needs: variable names only, never print a value; (2) request_secret for each key or token that is needed and not already set up in the project, all before you start, so the test is not interrupted halfway; (3) start the app if it is not running; (4) run the flow in the browser in big steps[] batches; (5) check the page and its errors (browser_read logs:true), then report pass or fail for each flow.
- request_secret is for commands: use the secret with run_with_secret (test suites, seeding, API and CLI calls), or start a server that needs it with "secrets" in a launch (orchestration_guide). Don't ask for one the task can do without (mocks, public pages), or just in case.
- Signing in to a web page: the browser tools refuse password fields and cannot use a stored secret, so don't call request_secret for it, and don't get around it with browser_evaluate or browser_run. Open the sign-in page, ask the user to sign in there, and go on once they say it is done; do this before you hand the job to a browser subagent. If sign-in has to run unattended, use the project's own suite, reading the credentials from its environment, through run_with_secret.
- The user declines a secret: don't ask again. Test what works without it and say what you skipped.`;
const subagentRules = own => `# Subagents and background work in TerminalVibe
- Start every subagent with the terminalvibe MCP server's delegate_task tool, not with a built-in one (Agent, Task, task, subagent, spawn_agent). The user then sees all of them in one place, live, and can open or stop each. ${selfNote(own)}
- Use a built-in agent only when the user names one of your own agent types, or a skill you are running requires it.
- One subagent: call delegate_task and wait for its report. Several at once, or work to do meanwhile: background:true on each, then get_subagent_result with wait:true for every one before you end your turn. Nothing wakes you when one finishes. Never sleep or poll.
- Commands that keep running (dev servers, watchers, long builds): your shell tool's own background option when it has one, not nohup, setsid or a trailing &. The user sees and can stop those too.

${TOOL_ROUTING}`;

const TOOL = {
  name: 'delegate_task',
  description: 'Run a subagent on a coding agent harness (Codex, Claude Code or OpenCode) in the current project folder, '
    + 'wait for it, and get its final report back. The TerminalVibe chat shows it as a subagent the user can open and continue. '
    + 'Use this for every subagent instead of a built-in agent tool (Agent, Task, task, subagent, spawn_agent), including one on a specific harness or model (for example "a codex subagent", '
    + '"an opencode hy4 subagent"); prefer it over opening terminal tabs or panes. When the user names a model, call list_models first and pass an id from its list. The subagent sees none of this conversation: put everything it needs in the prompt. '
    + 'By default this call blocks until the subagent finishes. With background:true it returns immediately with a run id; then check progress with subagent_status/list_subagents, fetch the report with get_subagent_result (wait:true blocks until done), or stop it with cancel_subagent. Use background mode for several subagents at once or long tasks you want to keep working on in the meantime, and collect every report before you end your turn: nothing wakes you when one finishes.',
  inputSchema: {
    type: 'object',
    properties: {
      harness: { type: 'string', enum: Object.keys(HARNESSES), description: 'The coding agent to run: codex, claude or opencode.' },
      description: { type: 'string', description: 'A short (3-6 word) title for the task, shown in the chat.' },
      prompt: { type: 'string', description: 'The complete task for the subagent.' },
      browser: { type: 'boolean', description: 'true: a fast browser worker. It gets only the browser tools, on this chat\'s right-panel browser, and a small fresh context, so each step takes about a third of the time it takes in a long chat. Use it for any browser job of more than a few steps, with your own harness (the model defaults to this chat\'s). In the prompt give the goal with every detail and value, the URL or tabId, and what to report back.' },
      background: { type: 'boolean', description: 'Optional; false (default) waits for the subagent and returns its report. true starts it and returns right away with a run id — follow it with subagent_status, get_subagent_result (wait:true), or cancel_subagent.' },
      model: { type: 'string', description: 'Optional model; leave out for the harness default. Call list_models first when the user names a model: Codex takes a model id (gpt-…), Claude Code an alias (opus, sonnet, haiku, fable) or a full claude-* id, OpenCode a provider/model id (for example opencode/hy4-flash-free; a unique bare model name is expanded to its provider). Unknown ids are rejected here with the valid list instead of failing inside the subagent.' },
    },
    required: ['harness', 'description', 'prompt'],
  },
};

const MODELS_TOOL = {
  name: 'list_models',
  description: 'List the valid model ids for a harness (codex, claude or opencode), from the harness\'s own source: ' +
    'Codex\'s model cache, Claude Code\'s aliases, or `opencode models`. Call this before delegate_task whenever the user ' +
    'names a model or harness, and pass an id from the list; guessing ids fails inside the subagent. Omit harness to list all three.',
  inputSchema: {
    type: 'object',
    properties: { harness: { type: 'string', enum: Object.keys(HARNESSES), description: 'The harness to list models for; omit for all harnesses.' } },
  },
  annotations: { title: 'List subagent models', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
async function listModelsText(harness) {
  const one = async h => {
    const r = await listModels(h);
    if (!r.models?.length) return [`${HARNESSES[h]}: model list unavailable (source: ${r.source}); delegate_task will pass the model through unchecked — use a provider/model id for OpenCode, a gpt-… id for Codex.`];
    const head = h === 'claude' ? `${HARNESSES[h]} aliases (each is the latest model of its family; a full claude-* id also works):`
      : `${HARNESSES[h]} models (source: ${r.source}):`;
    return [head, ...r.models.map(m => `- ${m.id}${m.name && m.name !== m.id ? ` (${m.name})` : ''}`)];
  };
  if (harness === undefined) return (await Promise.all(Object.keys(HARNESSES).map(one))).flat().join('\n');
  if (!HARNESSES[harness]) return null;
  return (await one(harness)).join('\n');
}

// ── Subagent follow-up tools ──
// delegate_task runs (foreground or background:true) stay addressable by the run id its result line carries
// (or the subagent's session id): check status, fetch the report once done, or cancel a runaway.
const runIdArg = { type: 'string', description: 'The subagent run id from delegate_task or list_subagents (a prefix works), or its session id.' };
const LIST_SUBAGENTS_TOOL = {
  name: 'list_subagents',
  description: 'List subagent runs started with delegate_task (this chat\'s and earlier ones on this machine): run id, harness, status (running, completed, failed, stopped), timing, session id and task title. Running ones first. Call this to check what your subagents are doing instead of guessing — for example when the user asks for a status update, or before starting a duplicate of a task that is already running.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['running', 'completed', 'failed', 'stopped'], description: 'Optional: only runs with this status.' },
      limit: { type: 'integer', description: 'Optional: max runs to show (default 20, max 100).' },
    },
  },
  annotations: { title: 'List subagents', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
const SUBAGENT_STATUS_TOOL = {
  name: 'subagent_status',
  description: 'Check one delegate_task subagent by run id or session id: harness, model, status, how long it has been running / took, its session (openable as a thread in the chat), task and prompt. Use it to answer "is that subagent done yet?" without polling the report.',
  inputSchema: { type: 'object', properties: { id: runIdArg }, required: ['id'] },
  annotations: { title: 'Subagent status', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
const SUBAGENT_RESULT_TOOL = {
  name: 'get_subagent_result',
  description: 'Get a delegate_task subagent\'s final report by run id or session id. If it is still running this says so (unless wait:true, which blocks until it finishes or timeoutMs elapses). A failed or stopped subagent comes back as an error with the reason. Prefer this over re-running the task when a background subagent may already have finished the work.',
  inputSchema: {
    type: 'object',
    properties: {
      id: runIdArg,
      wait: { type: 'boolean', description: 'Optional: block until the subagent finishes (default false).' },
      timeoutMs: { type: 'integer', description: 'Optional with wait:true: max milliseconds to block (default 600000, max 1800000).' },
    },
    required: ['id'],
  },
  annotations: { title: 'Subagent result', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
const CANCEL_SUBAGENT_TOOL = {
  name: 'cancel_subagent',
  description: 'Stop a running delegate_task subagent by run id or session id (its whole process tree). Use it when a subagent is stuck, going down the wrong path, or the user asks to stop it. A subagent already finished, or one running in another chat session, is reported as such instead.',
  inputSchema: { type: 'object', properties: { id: runIdArg }, required: ['id'] },
  annotations: { title: 'Cancel subagent', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
};

// The orchestration skill, shipped with the app: next to electron/ in dev, in resources/skills when packaged
// (this script runs from resources/app.asar.unpacked/electron).
const SKILL = 'terminalvibe-orchestration';
const skillDir = () => [process.env.TERMINALVIBE_SKILL_DIR, path.join(__dirname, '..', 'skills', SKILL), path.join(__dirname, '..', '..', 'skills', SKILL)]
  .find(dir => dir && fs.existsSync(path.join(dir, 'SKILL.md')));
const INSTRUCTIONS = 'Inside TerminalVibe: e2e/UI tests, web pages: browser_navigate/read/act/run/screenshot/close_tab (flow in one steps[] batch, read:true; finish:true); long jobs: delegate_task browser:true. Screenshot for the user: show:true. Canvas: screenshot, secure a blank area (new/clear/pan), never draw over content; done when drawing.problems is empty. Games/motion: browser_run. '
  + 'Secrets: request_secret first, never in chat; page logins: the user. Panes/tabs: orchestration_guide first. Subagents: delegate_task, not built-in.';

// ── Persistent loopback RPC client for direct browser control (zero Node cold-start) ──
const browserAgent = new http.Agent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 4 });
let cachedControl = null; // { file, url, token, pid }
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function ancestorPids(pid = process.ppid) {
  const pids = new Set();
  for (let i = 0; pid > 1 && i < 64 && !pids.has(pid); i++) {
    pids.add(pid);
    try {
      pid = process.platform === 'linux'
        ? Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1])
        : 0;
    } catch { break; }
  }
  return pids;
}
function readControlFile(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const url = new URL(d.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/rpc' || typeof d.token !== 'string') return null;
    if (Number.isInteger(d.pid) && !pidAlive(d.pid)) return null;
    const cdpPort = Number.isInteger(d.cdpPort) && d.cdpPort > 0 && d.cdpPort <= 65535 ? d.cdpPort : null;
    return { file, url, token: d.token, pid: d.pid, cdpPort };
  } catch { return null; }
}
function resolveControl(force = false) {
  if (!force && cachedControl && (!cachedControl.pid || pidAlive(cachedControl.pid))) return cachedControl;
  cachedControl = null;
  // A browser worker acts on the app its chat runs in, and on no other.
  if (BROWSER_ONLY) {
    cachedControl = readControlFile(process.env.TERMINALVIBE_CONTROL_FILE || '');
    if (!cachedControl) throw new Error('TerminalVibe is no longer reachable');
    return cachedControl;
  }
  const dir = path.join(os.homedir(), '.terminalvibe', 'control');
  const live = [];
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) {
      if (!/^instance-\d+\.json$/.test(name)) continue;
      const entry = readControlFile(path.join(dir, name));
      if (entry) live.push(entry);
    }
  }
  const ancestors = ancestorPids();
  const own = live.filter(e => ancestors.has(e.pid));
  if (own.length === 1) return (cachedControl = own[0]);
  const envFile = process.env.TERMINALVIBE_CONTROL_FILE;
  if (envFile) {
    const fromEnv = readControlFile(envFile);
    if (fromEnv) return (cachedControl = fromEnv);
  }
  if (live.length === 1) return (cachedControl = live[0]);
  throw new Error(live.length > 1 ? 'Multiple live TerminalVibe instances found and none hosts this process.' : 'No live TerminalVibe instance found.');
}
function browserRpcOnce(ctrl, method, params, timeoutMs) {
  const body = JSON.stringify({ method, params });
  return new Promise((resolve, reject) => {
    const req = http.request(ctrl.url, {
      method: 'POST', agent: browserAgent,
      headers: { Authorization: `Bearer ${ctrl.token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      const chunks = [];
      res.on('data', c => { chunks.push(c); });
      res.on('end', () => {
        try {
          const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (reply.error || res.statusCode !== 200) reject(new Error(reply.error || `HTTP ${res.statusCode}`));
          else resolve(reply.result);
        } catch (err) { reject(err); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Browser request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}
// What agents read: the same facts in far fewer tokens. Links and controls become one line each, and fields
// that are empty, default or unchanged since the previous step are dropped. The app's RPC (tv.js) is untouched.
const CONTROL_FLAGS = ['disabled', 'readonly', 'checked', 'pressed', 'selected', 'expanded', 'draggable', 'multiple', 'redacted'];
function compactSnapshot(snap) {
  if (!snap || !Array.isArray(snap.links) || !Array.isArray(snap.controls)) return snap;
  let origin = null;
  try { origin = new URL(snap.url).origin; } catch {}
  const at = r => Array.isArray(r) ? ` [${r.join(',')}]` : '';
  const line = text => String(text || '').replace(/\s+/g, ' ').trim();
  const href = u => origin && origin !== 'null' && String(u).startsWith(origin + '/') ? u.slice(origin.length) : u;
  const { links, controls, frames, linksTruncated, controlsTruncated, limitations, storedUrl, offset, truncated, focused, readyState, via, ...rest } = snap;
  const linkLine = l => `${l.ref}${at(l.rect)} ${line(l.text)} → ${href(l.url)}`;
  const controlLine = c => {
    const kind = c.tag === 'input' ? (c.type || 'text') : c.tag === 'button' || !c.type || c.tag === 'textarea' || c.tag === 'select' ? c.tag : `${c.tag}:${c.type}`;
    // An editable area's label is often its whole content, which text already has.
    const field = ['input', 'textarea', 'select'].includes(c.tag), cut = s => field || s.length <= 160 ? s : s.slice(0, 160) + '…';
    const label = cut(line(c.label));
    // A button's value is empty, and a checkbox's "on" is the HTML default: noise.
    const value = c.value && !(c.value === 'on' && (c.type === 'checkbox' || c.type === 'radio')) && (field || cut(line(c.value)) !== label) ? ` value=${JSON.stringify(cut(c.value))}` : '';
    const options = c.options ? ` options=${JSON.stringify(c.options.map(o => o.value === o.label ? o.value : `${o.value}: ${o.label}`))}` : '';
    return `${c.ref} ${kind}${at(c.rect)}${label ? ` ${JSON.stringify(label)}` : ''}${c.name ? ` name=${c.name}` : ''}${value}${options}${CONTROL_FLAGS.filter(f => c[f]).map(f => ` ${f}`).join('')}`;
  };
  return {
    ...rest,
    ...(readyState && readyState !== 'complete' ? { readyState } : {}),
    ...(focused ? { focused: Object.fromEntries(Object.entries(focused).filter(([, v]) => v !== '')) } : {}),
    ...(offset ? { offset } : {}), ...(truncated ? { truncated } : {}),
    links: links.map(linkLine),
    ...(linksTruncated ? { linksTruncated } : {}),
    controls: controls.map(controlLine),
    ...(frames?.length ? { frames: frames.map(f => ({ url: line(f.url).slice(0, 160), rect: f.rect, text: f.text, controls: f.controls.map(controlLine), ...(f.links.length ? { links: f.links.map(linkLine) } : {}) })) } : {}),
    ...(controlsTruncated ? { controlsTruncated } : {}),
  };
}
// After an act or a navigate, only what changed on the page since the agent last saw it: a full read each time fills
// the context, and every later model call gets slower with it. Refs are permanent, so the unchanged rest stays usable.
const lastSeen = new Map(); // page key -> { page, lines: ref -> line, text: Set of lines }
const RECT = / \[-?\d+,-?\d+,-?\d+,-?\d+\]/;
function changesOnly(key, snap, diff) {
  if (!snap || !Array.isArray(snap.links) || !Array.isArray(snap.controls) || snap.frames || snap.offset) { if (snap) lastSeen.delete(key); return snap; }
  const all = [...snap.links, ...snap.controls], refOf = l => l.slice(0, l.indexOf(' '));
  const now = { page: String(snap.url).split('#')[0], lines: new Map(all.map(l => [refOf(l), l])), text: new Set(String(snap.text || '').split('\n').map(t => t.trim()).filter(Boolean)) };
  const was = lastSeen.get(key);
  lastSeen.set(key, now);
  if (!diff || !was || was.page !== now.page) return snap;
  const fresh = [], moved = [];
  for (const [ref, l] of now.lines) {
    const old = was.lines.get(ref);
    if (old === l) continue;
    if (old && old.replace(RECT, '') === l.replace(RECT, '')) moved.push(`${ref}${(RECT.exec(l) || [''])[0]}`); else fresh.push(l);
  }
  if (fresh.length > all.length / 2 && all.length > 20) return snap; // another view: the whole list is the news
  // A list cut at its limit says nothing about what is gone.
  const gone = snap.linksTruncated || snap.controlsTruncated ? [] : [...was.lines.keys()].filter(ref => !now.lines.has(ref));
  const newText = [...now.text].filter(t => !was.text.has(t)), goneText = snap.truncated ? [] : [...was.text].filter(t => !now.text.has(t));
  const { links, controls, text, totalChars, ...rest } = snap;
  return { ...rest, onlyChanges: 'since your last look; all other refs still work (browser_read lists everything)',
    new: fresh, ...(newText.length ? { newText: newText.join('\n') } : {}), ...(gone.length ? { gone: gone.join(' ') } : {}),
    ...(goneText.length ? { goneText: goneText.slice(0, 20).join('\n').slice(0, 800) } : {}), ...(moved.length ? { moved } : {}) };
}
// Reads of a part of the page can't be compared with the whole.
const partialRead = o => !!o && typeof o === 'object' && ['selector', 'viewportOnly', 'noText', 'noRects', 'maxLinks', 'maxControls', 'offset'].some(k => o[k]);
function compactResult(method, res, verbose, readOpts) {
  if (verbose === true || !res || typeof res !== 'object') return res;
  const key = `${res.paneId || ''}|${res.tabId || ''}`;
  if (method === 'read') return partialRead(readOpts) ? compactSnapshot(res) : changesOnly(key, compactSnapshot(res), false);
  if (method !== 'act' && method !== 'navigate') return res;
  // What the page looks like now goes first: agents that cut long results would lose it at the end.
  const { snapshot, results, ...head } = res;
  const out = { ...head, ...(snapshot ? { snapshot: partialRead(readOpts) ? compactSnapshot(snapshot) : changesOnly(key, compactSnapshot(snapshot), method === 'act') } : {}), ...(results ? { results } : {}) };
  let seen = {};
  const step = (item, inBatch) => {
    const st = { ...item };
    // acted:true already means trusted events were sent.
    if (st.acted) { delete st.dispatched; delete st.trusted; }
    if (st.target && st.hit && st.target.tag === st.hit.tag) delete st.target;
    if (st.hit) { const { stack, rect, ...hit } = st.hit; st.hit = hit; }
    if (st.checkpoint?.snapshot) st.checkpoint = { ...st.checkpoint, snapshot: compactSnapshot(st.checkpoint.snapshot) };
    for (const k of inBatch ? ['viewport', 'zoom', 'revision'] : []) {
      const v = JSON.stringify(st[k]);
      if (v === seen[k]) delete st[k]; else if (v !== undefined) seen[k] = v;
    }
    return st;
  };
  if (Array.isArray(out.results)) out.results = out.results.map(r => step(r, true));
  else if (method === 'act') return step(out, false);
  return out;
}
// Agents write statements (const…, loops, a last line with the value) where the page takes one expression. Like a
// console: the value of the last expression is the result, unless the code returns one itself.
const parses = src => { try { new (require('vm').Script)(src); return true; } catch { return false; } };
function scriptBody(code, call = '') {
  if (typeof code !== 'string' || !code.trim()) return code;
  const src = code.replace(/[;\s]+$/, '');
  if (parses(`(async(tv)=>(${src}\n))`)) return call ? `const __v=(${src}\n);return typeof __v==='function'?__v(${call}):__v` : `return (${src}\n)`;
  if (!parses(`(async(tv)=>{${code}\n})`)) {
    try { new (require('vm').Script)(`(async(tv)=>{\n${code}\n})`, { filename: 'code', lineOffset: -1 }); } catch (err) {
      throw new Error(`The code does not parse: ${err.message} (${String(err.stack).split('\n').slice(0, 2).join(' → ').slice(0, 300)})`);
    }
  }
  for (let i = src.length - 1, tries = 0; i >= 0 && tries < 60; i--) {
    if (!';\n}'.includes(src[i])) continue;
    tries++;
    const tail = src.slice(i + 1);
    if (tail.trim() && parses(`(async(tv)=>(${tail}\n))`) && parses(`(async(tv)=>{${src.slice(0, i + 1)}\n})`)) return `${src.slice(0, i + 1)}\nreturn (${tail}\n)`;
  }
  return code;
}
function evalExpression(code) {
  if (typeof code !== 'string' || parses(`(async()=>(${code.replace(/;\s*$/, '')}))`)) return code;
  return `(async()=>{${scriptBody(code)}\n})()`;
}
function prepareBrowserArgs(method, rawArgs = {}) {
  const params = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {};
  if (params.paneId === undefined && process.env.TERMINALVIBE_PANE_ID) params.paneId = process.env.TERMINALVIBE_PANE_ID;
  if (!params.paneId) throw new Error('paneId is required (TERMINALVIBE_PANE_ID is not set)');
  // Whose cursor it is: the page may live in another pane than the agent's own.
  if (['act', 'navigate', 'run'].includes(method) && process.env.TERMINALVIBE_PANE_ID) params.callerPaneId = process.env.TERMINALVIBE_PANE_ID;
  if (method === 'read') params.browser = true;
  // Standalone browser_read no longer defaults to a 20k-char snapshot (the app
  // handler default): 4k matches the inline read:true preset and keeps repeat
  // reads lean; pass maxChars/full explicitly for more.
  if (method === 'read' && params.maxChars === undefined && params.full !== true) params.maxChars = 4000;
  return params;
}
async function browserRpcTransport(method, params) {
  const longOp = method === 'screenshot' || method === 'evaluate' || method === 'run'
    || (method === 'act' && (Array.isArray(params.steps) || params.action === 'waitFor' || params.action === 'drag' || params.action === 'type' || params.action === 'upload'))
    || (method === 'navigate' && !!(params.wait || params.read || params.screenshot));
  const timeoutMs = longOp ? 95000 : 20000;
  try {
    return await browserRpcOnce(resolveControl(false), method, params, timeoutMs);
  } catch (err) {
    if (err && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET')) {
      return await browserRpcOnce(resolveControl(true), method, params, timeoutMs);
    }
    throw err;
  }
}
async function callBrowserRpc(method, rawArgs = {}) {
  return browserRpcTransport(method, prepareBrowserArgs(method, rawArgs));
}

// Browser page actions run through browser-harness (CDP onto the embedded right-pane
// page) only with TERMINALVIBE_BROWSER_HARNESS=on; browser_run/closeTab and anything the harness cannot do
// stay on the renderer driver above. Results carry driver:"browser-harness" when so.
const { createBrowserHarnessBridge, HarnessUnsupported } = require('./browser-harness');
let harnessBridge = null;
function getHarnessBridge() {
  return harnessBridge ??= createBrowserHarnessBridge({
    legacyCall: (method, args) => callBrowserRpc(method, args),
    getCdpPort: () => { try { return resolveControl(false).cdpPort || null; } catch { return null; } },
    getInstancePid: () => { try { return resolveControl(false).pid || null; } catch { return null; } },
    getDataDir: dataDir,
  });
}
const HARNESS_METHODS = new Set(['navigate', 'read', 'act', 'evaluate', 'screenshot']);
async function callBrowserTool(method, rawArgs = {}) {
  const params = prepareBrowserArgs(method, rawArgs);
  if (HARNESS_METHODS.has(method)) {
    const bridge = getHarnessBridge();
    if (bridge.available()) {
      try { return await bridge.call(method, params); }
      catch (err) {
        // Pre-dispatch failures (no harness/uv/CDP, unsupported action) fall back to the
        // renderer driver; failures after input was sent must not be replayed.
        if (!(err instanceof HarnessUnsupported || err?.preDispatch)) throw err;
      }
    }
  }
  return browserRpcTransport(method, params);
}

// ── Drawing guard (scene-check.js): refuse bad strokes, then report what is really on the canvas ──
async function readScene(args, res) {
  try {
    const r = await callBrowserRpc('evaluate', { paneId: res?.paneId || args.paneId, ...(args.tabId ? { tabId: args.tabId } : {}), expression: SCENE_EXPR, timeoutMs: 5000 });
    return Array.isArray(r?.value?.elements) ? r.value : null;
  } catch { return null; } // no scene to check: never fail the call itself
}
async function refuseBadDrawing(args) {
  const steps = args.steps || args.actions || [args];
  if (args.allowOverlap === true || args.dryRun === true || !Array.isArray(steps) || !steps.some(s => s?.action === 'drag')) return null;
  const scene = await readScene(args);
  const reason = scene && preflight(steps, scene);
  return reason ? { ok: false, acted: false, refused: true, reason: `Nothing was sent. ${reason}`, drawing: describeScene(scene) } : null;
}
async function withDrawing(args, res) {
  if (!res || typeof res !== 'object' || !/excalidraw/i.test(res.url || '')) return res;
  const scene = await readScene(args, res);
  if (!scene || !scene.elements.length) return res;
  const drawing = describeScene(scene), n = drawing.problems.length;
  if (!n || args.allowOverlap === true) return { drawing, ...res };
  return { drawing: { mustFix: `${n} problem(s) below. The drawing is NOT done: fix each one and do not report success until problems is empty.`, ...drawing }, ...res,
    ...(args.finish ? { ok: false, reason: res.reason || 'The drawing still has problems (drawing.problems)' } : {}) };
}

const TARGET_SCHEMA = {
  type: 'object',
  description: 'Element target (pierces open shadow DOM): ref ("c0"/"l2" from browser_read), CSS selector, ARIA role (+ optional name/text/label), visible text, label, or {x,y} in CSS pixels relative to the guest viewport (never screenshot-image pixels — use the screenshot coords.scale to convert). Optional nth (0-based match), exact (boolean), and offset ({x,y} px from center).',
  properties: {
    ref: { type: 'string' }, selector: { type: 'string' }, role: { type: 'string' }, name: { type: 'string' },
    text: { type: 'string' }, label: { type: 'string' },
    nth: { type: 'integer' }, exact: { type: 'boolean' },
    offset: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
    x: { type: 'number' }, y: { type: 'number' },
  },
};
// Same shape as TARGET_SCHEMA, without repeating its fields (the schema is in every agent's context).
const SHORT_TARGET = { type: 'object' };
const READ_OPTS_SCHEMA = {
  type: ['boolean', 'object'],
  description: 'Pass true (maxChars 4000) or {selector,maxChars,offset,full,noText,noRects,shadow,viewportOnly,maxLinks,maxControls,logs} to include a page snapshot in the same call (use selector to scope to a subtree for maximum speed).',
};
const RECT_SCHEMA = {
  type: 'object',
  description: 'Optional CSS pixel clip region {x, y, width, height} to capture only part of the page.',
  properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
  required: ['x', 'y', 'width', 'height'],
};
const SCREENSHOT_OPTS_SCHEMA = {
  type: ['boolean', 'object'],
  description: 'Pass true or {format:"jpeg"|"png",quality:10-100,maxWidth:100-2560,maxBytes:<jpeg byte budget>,rect:{x,y,width,height},save:true,sinceHash:"<hash from previous screenshot>"} to capture a screenshot inline (runs in parallel with read when both are passed). Inline screenshots are model feedback only; save:true also writes a copy to disk and returns screenshot.savedTo, which the chat shows. Every screenshot returns a content hash; passing it back as sinceHash returns {unchanged:true,hash} with no image when the frame is byte-identical (polling loops).',
};
const MODIFIERS_SCHEMA = {
  type: 'array', items: { type: 'string' }, maxItems: 8,
  description: 'Keys held during the action: ctrl, shift, alt, meta, mod (cmd on macOS, ctrl elsewhere), and ordinary keys too, e.g. ["Space"] + drag pans a canvas, ["ctrl"] + wheel zooms a canvas app, ["shift"] + wheel goes sideways.',
};
const STEP_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['click', 'dblclick', 'type', 'paste', 'select', 'check', 'scroll', 'wheel', 'hover', 'move', 'mouseDown', 'mouseUp', 'press', 'keyDown', 'keyUp', 'back', 'forward', 'reload', 'wait', 'waitFor', 'comment', 'drag', 'release', 'upload', 'inspect', 'zoom', 'left_click', 'right_click', 'middle_click', 'double_click', 'mouse_move', 'key', 'hotkey', 'done'], description: 'Canonical actions, plus Skydive-style HID aliases: left_click/right_click/middle_click (click with that button), double_click, mouse_move (move), key/hotkey (press; use keys[]), done (release). inspect resolves a target (element or {x,y} point) and reports what is there WITHOUT dispatching input. Top-level {x,y} on a step is accepted as its target.' },
    files: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, type: { type: 'string' }, text: { type: 'string' }, dataBase64: { type: 'string' } }, required: ['name'] }, description: 'upload: files to set on a file input or drop on a dropzone ({name, text} or {name, dataBase64} for binary).' },
    target: TARGET_SCHEMA,
    button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button for click/dblclick/mouseDown/mouseUp/drag (default left).' },
    clickCount: { type: 'integer', description: 'Click count 1–3 (e.g. 2=double-click, 3=triple-click).' },
    modifiers: MODIFIERS_SCHEMA,
    to: { ...SHORT_TARGET, description: 'Drag end target, same shape as target (when not using points[]).' },
    points: { type: 'array', items: SHORT_TARGET, minItems: 2, maxItems: 200, description: 'Drag polyline/freehand path (2–200 targets or {x,y} points). Drawing: straight edges = endpoints only (never invent intermediates), closed shapes = one stroke returning to the exact start point, curves = sparse smooth points; omit segments/durationMs so the stroke auto-compiles (closure snap is size-scaled so tiny open strokes are never folded shut). Drag results echo stroke:{count,spacing,simplified,snappedClosed,durationMs} (emittedPoints only with verbose:true). Before drawing, verify the target area is blank (screenshot/probe) — on a fresh-draw task clear/new/pan to empty space rather than painting over existing content; see browser_act.' },
    segments: { type: 'integer', description: 'drag/move/hover: intermediate steps (1–200). Omit for drawing — drag then auto-compiles the stroke instead.' },
    durationMs: { type: 'number', description: 'drag/move/hover: total duration in ms (0–5000). Omit for drawing: drag auto-compiles (simplify + even resample + ~8ms/move pacing, capped 4500ms) so canvas pens receive every move.' },
    html5: { type: 'boolean', description: 'drag: force or disable HTML5 drag-and-drop DataTransfer events (auto-enabled on [draggable="true"]).' },
    text: { type: 'string' }, clear: { type: 'boolean' }, submit: { type: 'boolean' },
    delayMs: { type: 'number', description: 'type: per-character keystroke delay in ms (0–200, default 0 = instant insertText).' },
    value: { description: 'select: option value string (or array for multi-select).' },
    label: { description: 'select: option label string (or array for multi-select).' },
    index: { description: 'select: 0-based option index integer (or array for multi-select).' },
    checked: { type: 'boolean', description: 'check: desired state (default true).' },
    key: { type: 'string', description: 'press/keyDown/keyUp: key or chord (e.g. "Enter", "a", " ", "Space", "Ctrl+Shift+z", "Mod+a", "Ctrl++", "ArrowLeft", "F2"), or keys held together ("w+d", "Space+ArrowRight"; add holdMs for how long).' },
    keys: { type: 'array', items: { type: 'string' }, maxItems: 8, description: 'press/key/hotkey: key-name array joined with + (e.g. ["Return"] or ["Control","Shift","z"] or ["w","d"]); all held together.' },
    repeat: { type: 'integer', description: 'press: repeat count 1–50.' },
    holdMs: { type: 'number', description: 'press: hold duration before release (0–5000ms). click/dblclick: long-press dwell between pointerdown and pointerup per count (0–5000ms).' },
    dy: { type: 'number' }, dx: { type: 'number' }, smooth: { type: 'boolean' },
    ticks: { type: 'integer', description: 'wheel: number of wheel ticks (1–40, default 1; use ticks on single-step wheel to avoid colliding with batch steps[]).' },
    steps: { type: 'integer', description: 'wheel (inside steps[] batch): alias for ticks (1–40, default 1).' },
    zoom: { type: ['string', 'number'], description: 'zoom: "in", "out", "reset", or a page zoom percentage 25–500 (e.g. 150 to read small text, 50 to see more). Coordinates change with it: read again before using x/y. Reset it when done.' },
    ms: { type: 'integer' }, gone: { type: 'boolean' }, enabled: { type: 'boolean' },
    urlContains: { type: 'string', description: 'waitFor: substring that document.location.href must contain.' },
    until: { type: 'string', description: 'waitFor: JS expression polled INSIDE the guest (~8ms, one injected CSP-safe program — no host round-trips, no page eval) until truthy or timeoutMs (0–15000, default 5000). The truthy value returns as result.value (serialized, truncated at 2000 chars). Expression may be a value, a function, or a promise (a never-settling promise still ends at the deadline). Cannot combine with target/urlContains/gone/enabled. Use for page state no selector expresses, e.g. until:"window.__ready && document.querySelectorAll(\'[data-ready]\').length".' },
    fast: { type: 'boolean', description: 'Turbo mode for this step (or top-level for the whole call): skip the hit-test pre-flight guest round-trip, cursor animation/follow, drag stroke compilation+pacing, hover/move interpolation (single discrete event), click/wheel/press inter-event dwells, and type per-character delayMs. Trusted native events are still dispatched in order — only the human-looking pacing is dropped (same-tick wheel ticks may coalesce into one DOM event; total delta is preserved). Step-level fast/turbo inherits from top-level fast/turbo; for canvas drawing prefer the compiled path (fast drags emit only your polyline vertices).' },
    turbo: { type: 'boolean', description: 'Alias for fast (turbo mode).' },
    timeoutMs: { type: 'number' },
    wait: { type: ['boolean', 'string'], description: 'back/forward/reload: wait for load (default true).' },
    optional: { type: 'boolean', description: 'If true, skip without aborting when the target is not found.' },
    shape: { type: 'string', enum: ['box', 'circle', 'none'] }, id: { type: 'string' }, ttl: { type: 'number' },
    awaitAnimation: { type: 'boolean' },
    why: { type: 'string', description: 'Short reason for this step (max 120 chars), shown to the user beside the live cursor, e.g. "Setting where the trip starts." Plain words, no secrets. Give one on steps whose purpose is not obvious.' },
    probe: { type: 'string', description: 'JS expression evaluated in the page before and after this step. Result includes probe:{before,after,changed}; unchanged means the step had no effect (acted:false, noEffect:true, batch aborts unless optional:true). Use for canvas scenes: e.g. probe element counts/selection via the page\'s own state.' },
    checkpoint: { type: ['boolean', 'object'], description: 'Capture feedback immediately after this step, inside the batch (true = read with maxChars 4000). Object form: {read?, screenshot?, probe?} with the same shapes as the top-level read/screenshot options. Failures degrade to checkpoint.readError/screenshotError instead of failing the batch.', },
  },
  required: ['action'],
};
// One top-level action takes the same fields as a step: types only here, documented once under steps[].
const TOP_STEP_PROPS = Object.fromEntries(Object.entries(STEP_SCHEMA.properties).map(([k, v]) => [k, v.type ? { type: v.type } : {}]));
Object.assign(TOP_STEP_PROPS, {
  action: { type: 'string', description: 'Run a single action without steps[]: any steps[] action, with that step\'s fields beside it.' },
  files: { type: 'array', items: { type: 'object' } },
  points: { type: 'array', items: SHORT_TARGET },
  modifiers: { type: 'array', items: { type: 'string' } },
  keys: { type: 'array', items: { type: 'string' } },
  until: { type: 'string', description: 'waitFor: JS expression polled in the page (~8ms) until truthy; returned as result.value.' },
  fast: { type: 'boolean', description: 'Turbo for the whole call: skips the hit-test round-trip, cursor animation and human pacing.' },
});
const BROWSER_TOOLS = [
  {
    name: 'browser_navigate',
    description: 'Start here to e2e test, check or try out a web app, or for anything on a web page. Open or navigate the embedded browser (in a chat pane, opens/uses the merged right-panel browser; tabId targets one of its browser tabs — it comes forward only if the user is already on that chat — and newTab:true opens a NEW right-panel tab (in the background unless the user is on that chat), returning its tabId), or trigger back/forward/reload/stop. Pass wait:true to wait for dom-ready (or "load") and read:true to get the page snapshot in one call.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel browser tab id ("wt1"…) from list panelBrowser.tabs. Comes forward only if the user is on that chat. Omit for the visible tab.' },
        newTab: { type: 'boolean', description: 'Chat pane only: open a NEW right-panel browser tab (and navigate it). The result includes its tabId.' },
        url: { type: 'string', description: 'Absolute http(s) URL (required unless action is set).' },
        action: { type: 'string', enum: ['back', 'forward', 'reload', 'stop'], description: 'History/reload navigation instead of a new URL.' },
        wait: { type: ['boolean', 'string'], description: 'true/"dom" waits for dom-ready; "load" waits for did-finish-load.' },
        timeoutMs: { type: 'number' },
        read: READ_OPTS_SCHEMA,
        screenshot: SCREENSHOT_OPTS_SCHEMA,
      },
    },
    annotations: { title: 'Navigate browser', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'browser_read',
    description: 'Read a compact live snapshot (viewport {w,h,dpr} in CSS px, scroll, focused element, text (default maxChars 4000 — pass maxChars/offset/full for more), links, controls & canvases with refs, [x,y,w,h] rects in CSS px, states, and <select> options; pierces open shadow DOM). Frames from other sites (consent banners, card forms, embedded logins) are listed under frames[], their controls with refs like f0c1 that click/type accept. links/controls come one per line: `ref [x,y,w,h] text → url` and `ref type [x,y,w,h] "label" name= value= flags`, with same-origin urls relative; act on them with target:{ref}. Pass noText:true, noRects:true, or viewportOnly:true for minimal payloads.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel browser tab id from list panelBrowser.tabs (comes forward only if the user is on that chat). Omit for the visible tab.' },
        selector: { type: 'string', description: 'Optional CSS selector to scope the snapshot to a single subtree (much faster on large pages).' },
        maxChars: { type: 'integer' }, offset: { type: 'integer' }, full: { type: 'boolean' },
        noText: { type: 'boolean' }, noRects: { type: 'boolean' }, shadow: { type: 'boolean' },
        viewportOnly: { type: 'boolean' },
        maxLinks: { type: 'integer' }, maxControls: { type: 'integer' },
        logs: { type: 'boolean', description: 'Also return logs[]: console output, uncaught errors and failed requests (HTTP 400+ or network error) since the page loaded. Use it when debugging a page.' },
      },
    },
    annotations: { title: 'Read browser page', readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'browser_act',
    description: 'FEW, BIG CALLS: every call costs you seconds of thinking, the clicks cost milliseconds. Read once, then send the whole sequence you can foresee as steps[] in ONE call (open menu → click its item → fill → confirm → next row), with read:true at the end. A target given as {text}, {label}, {role} or {selector} waits up to 3s for itself to appear, so name the menu item or dialog button a former step will open; refs and coordinates are only good for what is on screen now. No wait steps and no separate read: read/screenshot already wait until the page has settled. Same thing for several rows or items = one call with all of them; in a table type, press Tab, type goes from cell to cell. If a step fails the batch stops there, says which and still shows the page: fix it and send the rest. stillLoading in a result lists requests that had not finished: read again before you conclude something is missing. Drive the embedded browser with real trusted Chromium mouse & keyboard input (isTrusted:true, CSS :hover, setPointerCapture, zoom-accurate, open shadow DOM) and a live Skydive cursor. Run one action or batch 1–100 via steps[]. Mouse: click (left/right/middle, clickCount 1–3, modifiers), dblclick, hover, move, mouseDown, mouseUp, drag (target→to or points[] polyline — for canvas drawing FIRST screenshot the target area and secure a blank working space before the first stroke: canvas apps often restore prior content, so if the page already has drawings/shapes and the task is a fresh creation (not annotate/edit), open a new document or clear it (its New/Clear, or select-all + Delete with a probe verifying the scene/element count reaches 0) or pan/zoom to a screenshot-proven empty region, then re-screenshot and recompute anchors; never paint over existing content to save space, and never clear when the task is to edit/add to existing work — then draw only in a verified-empty sub-area beside it. Keep the drawing clear of UI panels/toolbars occluding the canvas (dismiss the panel or shift the bounding box) and check each drag hit. Then use points[] with endpoints/corners only for straight edges, return to start to close shapes, omit segments/durationMs so strokes auto-compile, and screenshot-verify between strokes; HTML5 DnD auto on draggable), wheel (dx/dy/modifiers for canvas pan & Ctrl+wheel zoom), scroll, zoom (page zoom in/out/reset/percent). modifiers holds any keys around a mouse action (["Space"] + drag). Keyboard: type (target optional — types at caret when focused; delayMs for per-key), paste (paste event with the text; the user clipboard is never touched), press (keys, chords like Ctrl+Shift+z/Mod+a, keys together like w+d; repeat, holdMs), keyDown, keyUp, release. Forms & flow: select, check, back, forward, reload, wait, waitFor (target/gone/enabled/urlContains, or until:"<JS expression polled in the guest ~8ms until truthy; truthy value returns as result.value>"), comment. TURBO: pass fast:true (alias turbo:true) top-level (whole call) or per-step to skip the hit-test pre-flight round-trip, cursor animation, drag pacing/compilation, and hover/input dwells — trusted events still fire in order, just without human pacing; ideal for long deterministic native batches (form fills, board-game moves, repeated clicks) and for waitFor until polls. Pass finish:true on the final step to release held keys/buttons and hide the cursor. Per-step results report dispatched (events sent), hit {tag,label,rect} for point/drag steps, viewport/zoom, and outOfViewport; acted:false with a reason when a point hits nothing or falls outside the viewport. For canvas apps add "probe":"<JS expression>" to a step to verify it actually changed page state (unchanged probe ⇒ acted:false/noEffect and the batch aborts), and/or "checkpoint":{read|screenshot|probe} to capture feedback mid-batch instead of only at the end — never fire long unverified batches on canvas pages. DIAGRAMS: leave 40px+ between boxes (arrows need the room); put text in a box by dblclick on it; draw each arrow once, straight, from border to facing border through empty space, never through text or a box; send zoom/pan (Shift+1, wheel) in its own call, since it invalidates every coordinate you have. On Excalidraw each result has drawing:{problems, elements with their CURRENT [x,y,w,h]}: take coordinates from there, fix every problem, and never report success while problems is non-empty; bad arrows and coordinates used after a zoom are refused before anything is sent. Destructive presses (Delete/Backspace) REQUIRE a probe on the same step so the deletion is verified before/after.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        allowOverlap: { type: 'boolean', description: 'Excalidraw only: turn off the drawing guard. Use only when the user asked for strokes over existing content (annotating, crossing out).' },
        ...TOP_STEP_PROPS,
        steps: { type: 'array', items: STEP_SCHEMA, maxItems: 100, description: 'Batch 1–100 sequential actions in one fast RPC.' },
        actions: { type: 'array', items: { type: 'object' }, maxItems: 100, description: 'Alias for steps[]: a compact Skydive-style primitive stream, e.g. [{action:"mouse_move",x:842,y:195},{action:"left_click",x:842,y:195},{action:"type",text:"quarterly_report.pdf"},{action:"key",keys:["Return"]},{action:"done"}]. Translated to canonical actions internally; contiguous primitive steps coalesce into one main-process IPC batch.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel browser tab id from list panelBrowser.tabs (comes forward only if the user is on that chat). Omit for the visible tab. Results echo tabId.' },
        paceMs: { type: 'number', description: 'Optional delay (0–2000ms) between batched steps.' },
        dryRun: { type: 'boolean', description: 'Plan only, dispatch nothing: resolves every step target (position/hit/found) and returns {dryRun:true, ok, plan:[...]}. No cursor animation, no focus theft (measure-only resolves).' },
        baseRevision: { type: 'integer', description: 'Scene revision from the last browser_read/act result. When provided and the page scene has since changed (revision mismatch), the call refuses with {staleScene:true, revision} instead of acting on stale coordinates — re-observe and retry.' },
        read: READ_OPTS_SCHEMA,
        screenshot: SCREENSHOT_OPTS_SCHEMA,
        readOnError: { type: 'boolean', description: 'A failed step still returns the read/screenshot you asked for; false leaves it out.' },
        verbose: { type: 'boolean', description: 'Batches omit repeated paneId/via/unchanged url/title per step by default; pass true to include them.' },
        finish: { type: 'boolean', description: 'Pass true on the last call (or alone, without steps) to release held inputs, clear comments, and fade the cursor.' },
        summary: { type: 'string', description: 'With finish:true: one short line on the outcome, shown to the user as the cursor leaves, e.g. "Found 4 trains."' },
      },
    },
    annotations: { title: 'Control browser page', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'browser_evaluate',
    description: 'Evaluate JavaScript in the embedded browser page and return its serialized value (an expression, or statements: the last expression or a return is the value; await works). Circular/deep values capped, bigint/non-finite as strings, Dates tagged. Guest throws surface with their stack; a busy page times out via timeoutMs. It can\'t see pixels of a WebGL canvas and its events are untrusted: for canvas content use browser_screenshot (grid), and for anything that has to look and react repeatedly use browser_run.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel browser tab id from list panelBrowser.tabs (comes forward only if the user is on that chat).' },
        expression: { type: 'string', description: 'JavaScript to evaluate.' },
        timeoutMs: { type: 'number', description: 'Timeout in ms (default 15000).' },
      },
      required: ['expression'],
    },
    annotations: { title: 'Evaluate in browser page', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'browser_run',
    description: 'Run a script INSIDE the page that can see painted pixels and send trusted keyboard/mouse input, in a loop of milliseconds instead of one tool call per move. Use it for anything that moves by itself or needs many quick reactions: games, WebGL/canvas apps, timing puzzles, live dashboards. code is the body of an async function with `tv` (page globals and DOM are available too):\n'
      + '- await tv.frame({rect:{x,y,width,height},cols,rows}) reads the screen (any canvas, WebGL included) as a grid of colours: f.at(c,r)→[r,g,b], f.hex(c,r), f.max(c,r) brightness, f.sat(c,r) colourfulness, f.map((rgb,c,r)=>…)→rows, f.text = one string per row with one character per colour. rect is CSS px or a DOM element; without cols/rows you get one cell per pixel.\n'
      + '- await tv.findGrid({cols,rows}) finds a board of square cells on the screen → {x,y,width,height,cell} (or null), ready for tv.frame({rect,cols,rows}). Never measure a board by hand. Boards can shift or shake: find it again when a read looks wrong.\n'
      + '- await tv.press("ArrowLeft") or a list tv.press(["ArrowUp","ArrowLeft","Space"],{gapMs,holdMs,repeat}); tv.down(key)/tv.up(key) to hold; tv.type(text)\n'
      + '- await tv.click(x,y,{button,count,holdMs}) (or a DOM element), tv.move, tv.drag([{x,y},…]), tv.mouseDown/mouseUp, tv.wheel(x,y,dx,dy)\n'
      + '- await tv.sleep(ms), await tv.until(()=>cond,{timeoutMs}), tv.log(…); return a value to finish.\n'
      + 'Input resolves once the page has handled it, and the next tv.frame shows its effect. The call answers when the script ends or after waitMs, whichever is first; a longer script keeps playing and you follow it with {runId}. New logs come with every answer.\n'
      + 'How to win a game: (1) browser_screenshot to see it, dismiss any dialog; (2) rect = await tv.findGrid({cols,rows}) and log tv.frame({rect,cols,rows}).text until it matches the picture; (3) a short run that reads, makes one move, reads again and logs both, to prove reading and keys; (4) a full run: each turn read the board fresh, search all placements/moves in code with a real evaluation, act, then check the result. Treat a frame that no longer looks like the board as paused/over: stop and return instead of playing blind. Solve by algorithm, never by guessing move by move.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel browser tab id from list panelBrowser.tabs.' },
        code: { type: 'string', description: 'Body of an async function that gets `tv`. Starts a run; one at a time per page.' },
        maxMs: { type: 'integer', description: 'Stop the script after this long (100–600000, default 60000).' },
        waitMs: { type: 'integer', description: 'Answer after at most this long even if it is still running (0–80000, default 25000).' },
        runId: { type: 'string', description: 'A run still going: wait for it and get its new logs, instead of starting one.' },
        stop: { type: 'boolean', description: 'With runId: end it.' },
        screenshot: { ...SCREENSHOT_OPTS_SCHEMA, description: 'true or browser_screenshot options: attach a screenshot taken when the call answers.' },
      },
    },
    annotations: { title: 'Run a script on the page', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a screenshot image of the embedded browser page (great for inspecting canvases, diagrams, icons, and layouts). Also saves a copy to disk and returns its path as savedTo. It stays inside the folded steps; pass show:true to put the picture in your reply, only when the user asked for a screenshot or the result is something to look at (a drawing, a design). Never for your own checks. Returns an image block plus coords metadata {viewport (full CSS size), image {w,h}, scale (image px per CSS px: normally 1 for a full page; divide image pixels by it, and add rect.x/y when clipped, to get act coordinates), zoom, dpr?, rect? (CSS clip when clipped), savedTo?}.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel browser tab id from list panelBrowser.tabs (comes forward only if the user is on that chat).' },
        format: { type: 'string', enum: ['jpeg', 'png'], description: 'Image format (default jpeg).' },
        quality: { type: 'integer', description: 'JPEG quality 10–100 (default 65).' },
        maxWidth: { type: 'integer', description: 'Max image width in px 100–2560. Default: one image pixel per CSS pixel (up to 1440 wide), so a position in the picture is the position to click.' },
        rect: RECT_SCHEMA,
        grid: { type: 'object', description: 'Read the page (or rect) as cols×rows cells and return text instead of an image: grid.rows has one character per cell ("." = most common colour) and grid.palette the colour of each character. Exact where a picture is guesswork: game boards, pixel art, heatmaps.',
          properties: { cols: { type: 'integer' }, rows: { type: 'integer' }, rect: RECT_SCHEMA, tolerance: { type: 'integer', description: 'Colours this close (0–255, default 28) share a character.' }, sample: { type: 'number', description: 'Share of each cell that is averaged, from its middle (0.05–1, default 0.5).' } }, required: ['cols', 'rows'] },
        sinceHash: { type: 'string', description: 'Hash from the previous screenshot of this page; when the new frame is byte-identical, returns {unchanged:true,hash} with no image payload instead of re-sending pixels.' },
        maxBytes: { type: 'integer', description: 'Optional JPEG byte budget (1024–10485760): when exceeded, re-encode at 3/4 size (max 3 rounds) until under budget. Coordinates/scale always describe the returned image.' },
        show: { type: 'boolean', description: 'true: show this picture to the user in the reply (default false).' },
        save: { type: 'boolean', description: 'Save a copy to disk and return savedTo (default true).' },
      },
    },
    annotations: { title: 'Screenshot browser page', readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'browser_close_tab',
    description: 'Remove tab(s) from a chat pane\'s right panel (the tab strip beside the conversation): one browser tab by tabId (from list panelBrowser.tabs), the visible browser tab when tabId is omitted, or every tab in the right panel with all:true (browser, file and diff tabs, plus side-chat tabs leave the strip; the side chats themselves stay in the tray). Works in the background — it never switches the user\'s workspace or tab. Returns the closed tab ids and the tabs that remain.',
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'Optional; defaults to the current chat pane.' },
        tabId: { type: 'string', description: 'Chat pane only: right-panel tab id from list panelBrowser.tabs ("wt1"…), or a side-chat tab id in the strip. Omit to close the visible browser tab.' },
        all: { type: 'boolean', description: 'Remove every tab in the right panel (browser, file, diff and side-chat strip tabs).' },
      },
    },
    annotations: { title: 'Close right-panel tab', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
];
const BROWSER_TOOL_MAP = { browser_navigate: 'navigate', browser_read: 'read', browser_act: 'act', browser_evaluate: 'evaluate', browser_run: 'run', browser_screenshot: 'screenshot', browser_close_tab: 'closeTab' };
const REQUEST_SECRET_TOOL = {
  name: 'request_secret',
  description: 'Ask the user for a secret (API key, token, password, connection string) that a command needs, without ever seeing it. Call this as soon as you know a task needs a credential you do not have (for a test run: before you start it), instead of asking for it in chat or telling the user to edit a .env file. '
    + 'TerminalVibe shows the user a masked dialog, keeps the value in memory for this chat only, and returns just the variable name: {approved:true, name}. The call waits for the user (up to 5 minutes). '
    + 'Then use it with run_with_secret, under the returned name (the user may have renamed it). A secret that is already set returns at once with alreadySet:true, so call this too when unsure whether you have it. '
    + 'approved:false means the user declined: do not ask again, say what you cannot do without it. One call per secret. Not for signing in to a web page: the browser tools refuse password fields, so ask the user to sign in there.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Environment variable name the code or CLI expects, e.g. STRIPE_API_KEY. Never the value.' },
      reason: { type: 'string', description: 'Shown to the user: what it is for and which access it needs, e.g. "Run the Stripe webhook tests (test-mode key)". Max 500 characters.' },
      replace: { type: 'boolean', description: 'Ask again although it is already set: only when the stored value was rejected (wrong or expired).' },
    },
    required: ['name', 'reason'],
  },
  annotations: { title: 'Ask the user for a secret', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
const RUN_WITH_SECRET_TOOL = {
  name: 'run_with_secret',
  description: 'Run one command (a test suite, a seed script, an API or CLI call) with secrets from request_secret set as environment variables. Only this command gets them: your normal shell tool does not have them. Returns {exitCode, stdout, stderr, timedOut} with secret values replaced by [REDACTED:NAME]. '
    + 'Refer to a secret by its variable name only. Never print, encode, save or commit its value, and never send it anywhere but the service it is for. Not for commands that need no secret.',
  inputSchema: {
    type: 'object',
    properties: {
      secrets: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 16, description: 'Variable names returned by request_secret; only the ones this command needs.' },
      argv: { type: 'array', items: { type: 'string' }, description: 'Program and arguments, run without a shell (preferred): ["node","scripts/test-stripe.js"]. $VAR is not expanded here; the program reads its environment. Pass argv or command, not both.' },
      command: { type: 'string', description: `Shell command, when the secret must appear in an argument. This app runs it with ${process.platform === 'win32' ? 'PowerShell: write $env:STRIPE_API_KEY' : '/bin/sh: write "$STRIPE_API_KEY"'}.` },
      cwd: { type: 'string', description: 'Absolute directory. Default: the chat\'s project folder.' },
      timeoutMs: { type: 'integer', description: '1000–300000 (default 60000).' },
    },
    required: ['secrets'],
  },
  annotations: { title: 'Run a command with a secret', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
};
async function callSecretTool(name, args) {
  // The pane is always this chat's own: secrets are scoped to it.
  const paneId = process.env.TERMINALVIBE_PANE_ID;
  if (!paneId) throw new Error(`${name} needs a TerminalVibe chat or terminal (TERMINALVIBE_PANE_ID is not set)`);
  if (name === RUN_WITH_SECRET_TOOL.name) {
    // The app runs the command, outside the agent's sandbox, and only Claude Code asks the user before an MCP call.
    const access = currentAccess();
    if (access !== 'full' && !(access === 'edits' && process.env.TERMINALVIBE_DELEGATE_HARNESS === 'claude')) {
      const dir = skillDir();
      throw new Error('This chat\'s permission mode does not let run_with_secret run commands. '
        + (dir ? `Run it with your own shell tool instead, so the user can approve it: node ${JSON.stringify(path.join(dir, 'scripts', 'tv.js'))} secret-exec '{"secrets":["NAME"],"argv":["program","arg"]}'` : 'Ask the user to switch it to full access.'));
    }
    args = { ...args, cwd: args.cwd ?? (process.env.TERMINALVIBE_DELEGATE_CWD || process.cwd()) };
  }
  // No retry on a dropped connection, unlike the browser calls: the command may already have run.
  return browserRpcOnce(resolveControl(true), name === REQUEST_SECRET_TOOL.name ? 'secret-request' : 'secret-exec', { ...args, paneId }, 310000);
}
const GUIDE = {
  name: 'orchestration_guide',
  description: 'How to control TerminalVibe: open agents, terminals or browser tabs in existing or new splits, navigate browser panes, '
    + 'drive browser pages e2e (click/type/scroll with a live AI-cursor preview), arrange panes, read terminal output and browser content, send follow-up input, and start a terminal with a secret from '
    + 'request_secret in its environment. Call this before doing any of that; it returns the full instructions and CLI path.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { title: 'TerminalVibe orchestration guide', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
// OpenUI: the chat renders ```openui fences of OpenUI Lang as live UI (openui.js). The brief rides in the server's
// instructions (Claude Code keeps up to 4096 chars) and Codex's developerInstructions (chat-sdk.js), so agents can
// answer with UI without calling openui_guide first; the guide is the full reference. Both are generated from the
// component library by OpenUI's own prompt generator (scripts/build-openui.js).
const { SCENE_EXPR, describeScene, preflight } = require('./scene-check');
const { OPENUI_BRIEF, OPENUI_GUIDE } = require('./openui-prompt');
const OPENUI_TOOL = {
  name: 'openui_guide',
  description: 'How to show interactive UI (forms, pickers, buttons, charts, tables, lists, tabs) in the TerminalVibe chat with OpenUI Lang. '
    + 'Call this before writing an ```openui block.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { title: 'OpenUI guide', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
function guideText() {
  const dir = skillDir();
  if (!dir) return null;
  const body = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  return `Skill directory: ${dir}\nRun its client as: node ${JSON.stringify(path.join(dir, 'scripts', 'tv.js'))} <command> `
    + `(paths like scripts/tv.js below are relative to the skill directory).\n\n${body}`;
}

const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
// Said in the results too: a chat that has been going for long never re-reads the tool descriptions.
const BROWSER_ONLY = process.env.TERMINALVIBE_BROWSER_ONLY === '1';
let smallCalls = 0;
function withTip(tool, args, res) {
  if (!res || typeof res !== 'object' || !['read', 'act', 'navigate', 'run'].includes(tool)) return res;
  smallCalls = tool === 'act' && (args.steps || args.actions || []).filter(s => s?.action !== 'wait').length > 5 ? 0 : smallCalls + 1;
  if (args.finish || smallCalls % 6 !== (BROWSER_ONLY ? 4 : 1)) return res;
  const batch = 'send everything left that you can foresee, for all rows and items, as ONE browser_act steps[] with read:true. Targets by text/label/role wait to appear, so menus and dialogs need no call of their own and no wait steps.';
  return { tip: BROWSER_ONLY ? `Several small calls in a row, seconds each: ${batch}`
    : `Each call here costs seconds, more the longer this chat is. Still more than about 5 calls to go? Hand the job over with delegate_task {harness: yours, browser: true, prompt: the goal, every value, the URL} (about 3x faster per step in a long chat). Else ${batch}`, ...res };
}
const initializeResult = protocolVersion => ({ protocolVersion: protocolVersion || '2025-06-18', capabilities: { tools: {} },
  serverInfo: { name: 'terminalvibe', version: '1.0.0' }, instructions: BROWSER_ONLY ? '' : (skillDir() ? INSTRUCTIONS + '\n\n' : '') + OPENUI_BRIEF });
// In a read-only chat the subagent is read only too: say so, so agents needn't ask before each call.
const toolList = (harness, readOnly) => [
  { ...TOOL, description: `${TOOL.description} ${selfNote(harness)}`, annotations: { title: 'Run a subagent', readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: true } }, MODELS_TOOL,
  LIST_SUBAGENTS_TOOL, SUBAGENT_STATUS_TOOL, SUBAGENT_RESULT_TOOL, CANCEL_SUBAGENT_TOOL,
  REQUEST_SECRET_TOOL, RUN_WITH_SECRET_TOOL, ...BROWSER_TOOLS, ...(skillDir() ? [GUIDE] : []), OPENUI_TOOL];
// What mcp-front.rs answers without this server, one JSON per line: initialize (protocolVersion first), tools/list, and
// tools/list in a read-only chat.
const frontReplies = harness => [initializeResult(), { tools: toolList(harness, false) }, { tools: toolList(harness, true) }].map(r => JSON.stringify(r)).join('\n');
const inFlightBrowserActs = new Map(); // MCP request id -> paneId (for cancel -> actAbort)
async function handle(msg) {
  const { id, method, params } = msg;
  // The agent stopped the call (the user pressed Stop): stop its subagent.
  if (method === 'notifications/cancelled') {
    running.get(params?.requestId)?.cancel();
    const abortPaneId = inFlightBrowserActs.get(params?.requestId);
    if (abortPaneId) {
      inFlightBrowserActs.delete(params?.requestId);
      callBrowserRpc('actAbort', { paneId: abortPaneId }).catch(() => {});
    }
    return;
  }
  if (id === undefined) return; // other notifications
  if (method === 'initialize') return send({ id, result: initializeResult(params?.protocolVersion) });
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') return send({ id, result: { tools: BROWSER_ONLY ? BROWSER_TOOLS : toolList(process.env.TERMINALVIBE_DELEGATE_HARNESS, currentAccess() === 'read-only') } });
  if (method === 'tools/call' && BROWSER_TOOL_MAP[params?.name]) {
    // Instant stop wiring: a notifications/cancelled for this request id while
    // a browser_act is in flight forwards actAbort to the pane (DeskDive-style:
    // stop releases held inputs instead of finishing the batch).
    const actPaneId = ['browser_act', 'browser_run'].includes(params.name)
      ? (params.arguments?.paneId || process.env.TERMINALVIBE_PANE_ID) : null;
    if (actPaneId) inFlightBrowserActs.set(id, actPaneId);
    try {
      const tool = BROWSER_TOOL_MAP[params.name];
      let args = params.arguments || {};
      // finish:true on its own is a whole call.
      if (tool === 'act' && args.finish === true && !args.action && !args.steps?.length && !args.actions?.length) args = { ...args, steps: undefined, actions: undefined, action: 'release' };
      const show = tool === 'screenshot' && args.show === true;
      if (tool === 'screenshot') { const { show: _, ...rest } = args; args = rest; }
      if (tool === 'evaluate') args = { ...args, expression: evalExpression(args.expression) };
      if (tool === 'run' && args.code !== undefined) args = { ...args, code: scriptBody(args.code, 'tv') };
      let res = tool === 'act' ? await refuseBadDrawing(args) : null;
      if (!res) {
        res = compactResult(tool, await callBrowserTool(tool, args), args.verbose, tool === 'read' ? args : args.read);
        res = withTip(tool, args, res);
        if (['act', 'screenshot'].includes(tool)) res = await withDrawing(args, res);
      }
      if (actPaneId) inFlightBrowserActs.delete(id);
      if (params.name === 'browser_screenshot' && res && typeof res.data === 'string' && typeof res.mimeType === 'string') {
        const { data, mimeType, ...meta } = res;
        // Not one image pixel per CSS pixel: spell out how to get from the picture to a click.
        const at = v => `${meta.scale === 1 ? v : `${v} / ${meta.scale}`}${meta.rect ? ` + ${meta.rect[v]}` : ''}`;
        if (meta.scale !== 1 || meta.rect) meta.clickAt = `x = ${at('x')}, y = ${at('y')} (x, y = position in this picture)`;
        const savedTo = params.arguments?.save === false && !show ? null : await saveScreenshotImage(data, mimeType, res.paneId || params.arguments?.paneId);
        return send({ id, result: { content: [{ type: 'image', data, mimeType }, { type: 'text', text: JSON.stringify({ ...meta, ...(savedTo ? { savedTo, ...(show ? { show } : {}) } : {}) }) }], isError: false } });
      }
      if (['browser_act', 'browser_navigate', 'browser_run'].includes(params.name) && res?.screenshot && typeof res.screenshot.data === 'string' && typeof res.screenshot.mimeType === 'string') {
        const { data, mimeType, ...shotMeta } = res.screenshot;
        const shotOpts = params.arguments?.screenshot;
        const savedTo = shotOpts && typeof shotOpts === 'object' && shotOpts.save === true
          ? await saveScreenshotImage(data, mimeType, res.paneId || params.arguments?.paneId) : null;
        return send({ id, result: { content: [{ type: 'image', data, mimeType }, { type: 'text', text: JSON.stringify({ ...res, screenshot: { ...shotMeta, ...(savedTo ? { savedTo } : {}) } }) }], isError: false } });
      }
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(res) }], isError: false } });
    } catch (err) {
      if (actPaneId) inFlightBrowserActs.delete(id);
      return send({ id, result: { content: [{ type: 'text', text: err.message }], isError: true } });
    }
  }
  if (method === 'tools/call' && !BROWSER_ONLY && [REQUEST_SECRET_TOOL.name, RUN_WITH_SECRET_TOOL.name].includes(params?.name)) {
    try {
      const res = await callSecretTool(params.name, params.arguments || {});
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(res) }], isError: false } });
    } catch (err) {
      return send({ id, result: { content: [{ type: 'text', text: err.message }], isError: true } });
    }
  }
  if (method === 'tools/call' && params?.name === MODELS_TOOL.name) {
    const text = await listModelsText(params.arguments?.harness);
    return send({ id, result: { content: [{ type: 'text', text: text || `harness must be one of: ${Object.keys(HARNESSES).join(', ')} (or omitted for all)` }], isError: !text } });
  }
  if (method === 'tools/call' && [LIST_SUBAGENTS_TOOL.name, SUBAGENT_STATUS_TOOL.name, SUBAGENT_RESULT_TOOL.name, CANCEL_SUBAGENT_TOOL.name].includes(params?.name)) {
    try {
      const args = params.arguments || {};
      let r;
      if (params.name === LIST_SUBAGENTS_TOOL.name) r = { text: await listSubagentsText(args) };
      else {
        const found = findRun(args.id);
        if (found.error) r = { text: found.error, isError: true };
        else if (params.name === SUBAGENT_STATUS_TOOL.name) r = { text: subagentStatusText(found.run) };
        else if (params.name === SUBAGENT_RESULT_TOOL.name) r = await subagentResult(found.run, args);
        else r = await cancelSubagent(found.run);
      }
      return send({ id, result: { content: [{ type: 'text', text: r.text }], isError: !!r.isError } });
    } catch (err) {
      return send({ id, result: { content: [{ type: 'text', text: err.message }], isError: true } });
    }
  }
  if (method === 'tools/call' && params?.name === OPENUI_TOOL.name) return send({ id, result: { content: [{ type: 'text', text: OPENUI_GUIDE }] } });
  if (method === 'tools/call' && params?.name === GUIDE.name) {
    const text = guideText();
    return send({ id, result: { content: [{ type: 'text', text: text || 'The TerminalVibe orchestration skill is not available in this build.' }], isError: !text } });
  }
  if (method === 'tools/call') {
    if (params?.name !== TOOL.name) return send({ id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
    const args = params.arguments || {};
    let record = null, resolveRecord;
    const recordReady = new Promise(res => { resolveRecord = res; });
    const pending = delegate(args, id, { onRun: rec => { record = rec; resolveRecord(rec); } });
    pending.then(() => resolveRecord(null), () => resolveRecord(null));
    // Background: answer now with the run id; the run keeps going in this server and stays askable by id.
    // (The chat reads this started-marker + the run file to show the subagent still running, then its report.)
    if (args.background === true) {
      const rec = await recordReady;
      if (rec) {
        pending.catch(() => {});
        const text = `[terminalvibe subagent ${rec.shortId} started]\n${HARNESSES[args.harness]} subagent ${rec.shortId} is running in the background${rec.state.sessionId ? ` (session ${rec.state.sessionId})` : ''}. Check it with subagent_status, fetch its report with get_subagent_result (wait:true blocks until done), stop it with cancel_subagent, or list every run with list_subagents.`;
        return send({ id, result: { content: [{ type: 'text', text }], isError: false } });
      }
    }
    const r = await pending;
    // The run id rides the session line (or, with no session, a trailing footer the chat strips) so the
    // caller can address this run later with subagent_status / get_subagent_result / cancel_subagent.
    const shortId = record?.shortId;
    const head = r.sessionId ? `[${HARNESSES[args.harness]} session ${r.sessionId}${shortId ? ` · run ${shortId}` : ''}]\n` : '';
    const foot = !r.sessionId && shortId ? `\n[terminalvibe subagent ${shortId} · ${r.status || (r.error ? 'failed' : 'completed')}]` : '';
    return send({ id, result: { content: [{ type: 'text', text: head + (r.error ? `The subagent failed: ${r.error}` : r.report) + foot }], isError: !!r.error } });
  }
  send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
}

if (require.main === module) {
  // Run files are only needed to show a subagent's row: drop the ones older than 30 days.
  const runs = path.join(dataDir(), 'subagents');
  fs.promises.readdir(runs).then(names => names.forEach(n => {
    const f = path.join(runs, n);
    fs.promises.stat(f).then(s => { if (s.isFile() && Date.now() - s.mtimeMs > 30 * 86400000) return fs.promises.unlink(f); }).catch(() => {});
  })).catch(() => {});
  // Behind mcp-front.rs (--idle=<ms>): after that long with nothing going on, offer to quit. It closes stdin if it agrees,
  // and starts a new server on the next call. Never while a subagent runs: it would be stopped with this process.
  const idleMs = Number(/^--idle=(\d+)$/.exec(process.argv[2])?.[1]) || 0;
  let received = 0, busy = 0, idleTimer = null;
  function armIdle() {
    if (!idleMs) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (busy || running.size || harnessBridge || [...liveRuns.values()].some(r => r.state.status === 'running')) return armIdle();
      process.stdout.write(`\0idle ${received}\n`);
    }, idleMs);
  }
  let buf = '';
  process.stdout.on('error', () => {}); // parent gone mid-send (racing quit()): EPIPE must not kill this process
  process.stdin.setEncoding('utf8').on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (line) { received++; armIdle(); let msg; try { msg = JSON.parse(line); } catch { continue; } // a bare `null` line: handle() would throw destructuring it and the catch would throw again on msg.id
        if (!msg || typeof msg !== 'object') continue;
        busy++;
        handle(msg).catch(err => msg.id !== undefined && send({ id: msg.id, error: { code: -32603, message: err.message } })).finally(() => { busy--; armIdle(); }); }
    }
  });
  // The agent went away: its subagents go too.
  const quit = () => { browserAgent.destroy(); try { harnessBridge?.stop(); } catch {} for (const c of running.values()) c.cancel(); setTimeout(() => process.exit(0), 200); };
  process.stdin.on('end', quit);
  process.on('SIGTERM', quit);
  process.on('SIGINT', quit);
}

module.exports = { frontReplies, subagentRules, chatRuns, stopRun, delegateKey, childArgs, browserChild, listModels, normalizeModel, OPENUI_BRIEF, ORCHESTRATION_INSTRUCTIONS: INSTRUCTIONS, saveScreenshotImage, compactResult, scriptBody, evalExpression, prepareBrowserArgs, callBrowserTool };
