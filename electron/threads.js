// Project threads: find agent CLIs on PATH, read their local transcripts
// (prompts, replies, tool calls) and write handoff files. No provider calls.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PREVIEW_ITEMS = 100;

// name -> absolute launcher path, or null. Windows npm shims are .cmd files.
// Memoized by the PATH/home dirs' stamps: installing or removing a binary updates its dir's
// mtime, so a hit stays correct; the 30s TTL also bounds an in-place chmod +x. One stat per
// dir replaces up to dirs*names*exts stats on every providers:status / chat-open probe.
const agentDetectCache = new Map(); // key -> { stamp, at, out }
const AGENT_DETECT_TTL = 30000;
function detectAgents(names, env = process.env, home = os.homedir()) {
  const win = process.platform === 'win32';
  const dirs = [...String(env.PATH ?? env.Path ?? '').split(path.delimiter),
    path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.npm-global', 'bin'), '/usr/local/bin'];
  const list = (Array.isArray(names) ? names : []).filter(name => typeof name === 'string' && /^[\w.-]+$/.test(name));
  const cacheKey = list.join('\0') + '\0' + dirs.join('\0');
  let stamp = '';
  for (const dir of dirs) { try { const st = fs.statSync(dir.replace(/^"|"$/g, '')); stamp += st.mtimeMs + ':' + st.size + ';'; } catch { stamp += '-;'; } }
  const hit = agentDetectCache.get(cacheKey);
  if (hit && hit.stamp === stamp && Date.now() - hit.at < AGENT_DETECT_TTL) return { ...hit.out };
  const exts = win ? ['.exe', '.cmd'] : [''];
  const out = {};
  for (const name of list) {
    out[name] = null;
    search: for (const dir of dirs) {
      for (const ext of dir ? exts : []) {
        const file = path.join(dir.replace(/^"|"$/g, ''), name + ext);
        try { if (fs.statSync(file).isFile()) { if (!win) fs.accessSync(file, fs.constants.X_OK); out[name] = file; break search; } } catch {}
      }
    }
  }
  if (agentDetectCache.size >= 16) agentDetectCache.delete(agentDetectCache.keys().next().value);
  agentDetectCache.set(cacheKey, { stamp, at: Date.now(), out });
  return { ...out };
}

// Yields every 2048 lines: a cold read of a 19 MB transcript is ~40ms of JSON.parse, which used to land as one
// uninterruptible block on the main thread (typing/tab-switch lag on first chat open). The parse() step after
// this still runs whole — see parseFile.
async function parseRows(raw, filter) {
  const out = [];
  let lines = 0;
  for (let start = 0; start < raw.length;) {
    let end = raw.indexOf('\n', start);
    if (end < 0) end = raw.length;
    if (end > start) {
      const line = raw.slice(start, end);
      if (!filter || filter(line)) {
        try {
          const row = JSON.parse(line);
          if (row && typeof row === 'object') out.push(row);
        } catch {}
      }
    }
    start = end + 1;
    if (++lines >= 2048) { lines = 0; await new Promise(r => setImmediate(r)); }
  }
  return out;
}
const isClaudeRow = l => l.includes('"user"') || l.includes('"assistant"') || l.includes('"cost-state"') || l.includes('"queued_command"') || l.includes('"compact_boundary"');
const isCodexRow = l => l.includes('"event_msg"') || l.includes('"session_meta"') || l.includes('"turn_context"') || l.includes('"response_item"');
const isAgyContextRow = l => l.includes('"PLANNER_RESPONSE"');
// TerminalVibe's handoff context rides on the user's first message (XML tag; older builds used brackets).
const stripNote = text => text.replace(/\s*<terminalvibe_context\b[\s\S]*?<\/terminalvibe_context>\s*$/, '')
  .replace(/\s*\[TerminalVibe (?:context|thread history): [^\]]*\]\s*$/, '').trim();
// Threads dropped into a message as context: their notes name the history file and the “title” the text shows.
const threadRefs = text => {
  const threads = [...text.matchAll(/<terminalvibe_context thread="([^"]*)">“([^”]*)”/g)].map(m => ({ path: m[1], title: m[2] }));
  return threads.length ? { threads } : {};
};
// The handoff message an older TerminalVibe typed in as its own prompt: not something the user said.
const isOldHandoff = text => text.startsWith('Continue this conversation. The full history with the previous agent is in ');
const clip = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// One line that says what a tool call did: its command, file, pattern or url.
function toolSummary(input) {
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { return clip(input); } }
  if (!input || typeof input !== 'object') return '';
  const v = input.command ?? input.cmd ?? input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? input.description ?? input.prompt
    ?? Object.values(input).find(x => typeof x === 'string');
  return clip(Array.isArray(v) ? shellArgv(v) : v);
}
// Codex runs commands as ["bash", "-lc", "cmd"]: show the command itself.
const shellArgv = v => (v.length === 3 && /(^|\/)(ba|z)?sh$/.test(v[0]) && /^-l?c$/.test(v[1]) ? v[2] : v.join(' '));

// The whole call, for a tool row's expanded view: the command as written, else the arguments as JSON.
function toolDetail(input) {
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { return input.slice(0, 4000); } }
  if (!input || typeof input !== 'object') return '';
  const cmd = input.command ?? input.cmd;
  const text = typeof cmd === 'string' ? cmd : Array.isArray(cmd) ? shellArgv(cmd) : JSON.stringify(input, null, 2);
  return text.length > 4000 ? text.slice(0, 3999) + '…' : text;
}

// ── File changes a tool call made, for the chat's "changed files" card and its diff ──
// [{ path, add, del, patch }]: patch is unified-diff-like lines (capped, it is saved with the history).
const PATCH_MAX_LINES = 400;
function fileChange(file, lines) {
  let add = 0, del = 0;
  for (const l of lines) { if (l[0] === '+') add++; else if (l[0] === '-') del++; }
  const patch = lines.length > PATCH_MAX_LINES ? [...lines.slice(0, PATCH_MAX_LINES), `… ${lines.length - PATCH_MAX_LINES} more lines`] : lines;
  return { path: String(file), add, del, patch: patch.join('\n') };
}
// Claude Code's Edit / MultiEdit / Write result: a structured patch, or a new file's content.
function claudeChanges(r) {
  if (!r || typeof r !== 'object' || typeof r.filePath !== 'string') return null;
  if (Array.isArray(r.structuredPatch) && r.structuredPatch.length) {
    const lines = [];
    for (const h of r.structuredPatch) {
      lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
      for (const l of h.lines || []) lines.push(String(l));
    }
    return [fileChange(r.filePath, lines)];
  }
  if (r.type === 'create' && typeof r.content === 'string') return [fileChange(r.filePath, r.content.split('\n').map(l => '+' + l))];
  return null;
}
// Codex's apply_patch input: "*** Update File: path" / "*** Add File: path" sections.
function patchChanges(text) {
  if (typeof text !== 'string' || !text.includes('*** ')) return null;
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
    if (m) { cur = { path: m[2].trim(), lines: m[1] === 'Delete' ? ['-(file deleted)'] : [] }; out.push(cur); continue; }
    if (!cur || line.startsWith('*** ')) continue;
    cur.lines.push(line);
  }
  return out.length ? out.map(f => fileChange(f.path, f.lines)) : null;
}
// OpenCode's edit tools: 2.x lists each file's unified diff in metadata.files ({ file, patch }), 1.x gives one
// metadata.diff for input.filePath, apply_patch carries its patch text, and a write is the new file's content.
function openCodeFiles(tool, input, meta, cwd = '') {
  input = input && typeof input === 'object' ? input : {}; meta = meta && typeof meta === 'object' ? meta : {};
  const hunks = diff => { const lines = String(diff || '').split('\n'), at = lines.findIndex(l => l.startsWith('@@')); return at < 0 ? [] : lines.slice(at).filter(Boolean); };
  const abs = file => path.resolve(cwd, String(file));
  const listed = (Array.isArray(meta.files) ? meta.files : []).filter(f => (f?.file || f?.filePath) && (f.patch || f.diff))
    .map(f => fileChange(abs(f.file || f.filePath), hunks(f.patch || f.diff)));
  if (listed.length) return listed;
  const file = input.filePath || input.path;
  if (file && meta.diff) return [fileChange(abs(file), hunks(meta.diff))];
  if (typeof input.patchText === 'string') return patchChanges(input.patchText);
  if (file && /^write$/i.test(tool) && typeof input.content === 'string') return [fileChange(abs(file), input.content.split('\n').map(l => '+' + l))];
  return null;
}

// Parsed transcripts, keyed by file and reused until the file changes.
const parsed = new Map(); // file -> { size, mtimeMs, result }
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
// A user message's pasted images ride on its text item, or on an image-only item.
function addImages(items, start, ts, images) {
  if (!images.length) return;
  let it = items.slice(start).find(x => x.role === 'user');
  if (!it) items.push(it = { role: 'user', text: '', ts });
  it.images = images;
}

// The whole transcript, so a long thread keeps its middle (a cut-out middle ran a turn on into a much later one and
// lost the prompts the chat places its lines by). Transcripts only grow: after the first read, only new bytes are parsed.
const PARSED_BYTES = 24 * 1024 * 1024; // the cache holds at most this much transcript (its rows), newest files kept; rows AND parse results are both retained (~2-3x heap of source bytes)
async function parseFile(file, parse, filter = null) {
  const st = await fs.promises.stat(file);
  const hit = parsed.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs && hit.parse === parse) return hit.result;
  const grew = hit && hit.ino === st.ino && st.size > hit.size && hit.parse === parse && hit.filter === filter;
  const from = grew ? hit.size : 0;
  const chunk = Buffer.alloc(st.size - from);
  const handle = await fs.promises.open(file, 'r');
  try { await handle.read(chunk, 0, chunk.length, from); } finally { await handle.close(); }
  // A line still being written waits (as bytes, so a split UTF-8 character stays whole) for the rest of it.
  const buf = grew ? Buffer.concat([hit.rest, chunk]) : chunk, cut = buf.lastIndexOf(10) + 1;
  const added = cut > 0 ? await parseRows(buf.subarray(0, cut).toString(), filter) : [];
  const all = grew ? (added.length ? hit.rows.concat(added) : hit.rows) : added;
  const rest = buf.subarray(cut);
  const tail = rest.length ? await parseRows(rest.toString(), filter) : [];
  // A resumable parser goes on from where the last read stopped, so a reply streaming into a long transcript costs
  // its new rows only. One reader takes the state (a second one at the same time parses the whole list), and a
  // half-written last line is never parsed into it.
  let state = null, result;
  if (parse.resumable && !tail.length) {
    state = grew && hit.state || null;
    if (state) hit.state = null;
    const more = state ? added : all;
    result = parse(more, state ||= claudeState());
  } else result = parse(tail.length ? all.concat(tail) : all); // a last line without its newline still counts
  parsed.delete(file);
  parsed.set(file, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, parse, filter, rows: all, rest, result, state });
  let bytes = 0;
  for (const e of parsed.values()) bytes += e.size;
  for (const [k, e] of parsed) {
    if (parsed.size <= 1 || (bytes <= PARSED_BYTES && parsed.size <= 50)) break;
    parsed.delete(k); bytes -= e.size;
  }
  return result;
}
async function fileStamp(file) {
  try { const st = await fs.promises.stat(file); return { path: file, size: st.size, mtimeMs: st.mtimeMs }; }
  catch { return { path: file, size: -1, mtimeMs: 0 }; }
}
async function dirStamp(dir) {
  try { const st = await fs.promises.stat(dir); return { path: dir, dir: true, mtimeMs: st.mtimeMs }; }
  catch { return { path: dir, dir: true, mtimeMs: -1 }; }
}

// Depth-capped: agent tool output is arbitrary JSON (the line parser accepts 50k-deep nesting),
// and recursing it unbounded overflows the stack (RangeError) inside chat teardown paths.
function toolOutput(value, depth = 0) {
  if (depth > 100) return '';
  let text = '';
  if (typeof value === 'string') {
    // Only unwrap JSON that carries a result (text/output/content…): a plain result object (e.g. a
    // screenshot's coords + savedTo path) stays as its JSON text instead of collapsing to ''.
    try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object' && (Array.isArray(parsed) || parsed.output !== undefined || parsed.stdout !== undefined || parsed.stderr !== undefined || parsed.text !== undefined || parsed.content !== undefined)) return toolOutput(parsed, depth + 1); } catch {}
    text = value;
  } else if (Array.isArray(value)) text = value.map(v => toolOutput(v, depth + 1)).filter(Boolean).join('\n');
  else if (value && typeof value === 'object') {
    // Image/file blocks (base64 pixels) are for the model, not the transcript text.
    if (value.type === 'image' || value.source?.type === 'base64' || /^data:image\//.test(value.uri || '') || /^data:image\//.test(value.url || '')) return '';
    if (value.output !== undefined) return toolOutput(value.output, depth + 1);
    if (value.stdout !== undefined || value.stderr !== undefined) text = [value.stdout, value.stderr].filter(v => v != null && v !== '').map(v => toolOutput(v, depth + 1)).join('\n');
    else if (value.text !== undefined) return toolOutput(value.text, depth + 1);
    else if (value.content !== undefined) return toolOutput(value.content, depth + 1);
    else { try { text = JSON.stringify(value); } catch { text = ''; } }
  }
  return text.length > 64000 ? text.slice(0, 64000) + '\n… output truncated' : text;
}

// Claude Code's note that a background command (or background subagent) ended:
// <task-notification><task-id>…<tool-use-id>…<status>completed|failed|killed…<summary>…</summary>.
function taskNotification(text) {
  if (!/^\s*<task-notification>/.test(text || '')) return null;
  const tag = name => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() || null;
  const status = tag('status') || 'completed';
  return { taskId: tag('task-id'), toolUseId: tag('tool-use-id'), summary: tag('summary') || '',
    status: status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'stopped' };
}
// side: a subagent's own transcript (subagents/agent-<id>.jsonl), whose rows are all sidechain rows.
// st: where an earlier call on the same transcript stopped (parseFile); its items are the same objects, updated in place.
const claudeState = () => ({ items: [], tools: new Map(), queued: [], ended: new Set() });
// The agent of a subagent call Claude started itself. delegatedSubagents puts one (with a harness) on delegate_task
// calls after parsing: rows read later must not treat those as Claude's own.
const ownAgent = call => call?.agent && !call.agent.harness ? call.agent : null;
const finishedByMeta = new WeakSet(); // agents claudeSubagents marked completed: the transcript's own status still wins
function parseClaude(list, side = false, st = claudeState()) {
  const { items, tools, queued, ended } = st;
  // A background task ended: the line where it happened (role "event", a turn of its own) and its call's status.
  const onNotification = (n, ts) => {
    if (!n || ended.has(n.taskId || n.toolUseId)) return; // Claude can log one twice (queued, then as a turn)
    ended.add(n.taskId || n.toolUseId);
    const call = n.toolUseId && tools.get(n.toolUseId);
    if (call?.bg) Object.assign(call.bg, { status: n.status, summary: n.summary, endedAt: ts });
    const agent = ownAgent(call);
    if (agent && (agent.status === 'running' || finishedByMeta.delete(agent))) agent.status = n.status === 'stopped' ? 'stopped' : n.status;
    if (!call && !n.summary) return; // a task this transcript says nothing else about: no line to show
    // Arriving between tool steps, it was queued while the agent worked: part of that turn, not a turn of its own.
    const prev = items[items.length - 1];
    const inTurn = !!prev && (prev.role === 'tool' || prev.role === 'thinking' || (prev.role === 'event' && prev.inTurn));
    items.push({ role: 'event', ...(inTurn ? { inTurn } : {}), kind: agent ? 'agent' : 'bg', status: n.status, text: n.summary || 'Background task ended',
      title: call?.bg?.description || agent?.description || '', command: call?.bg?.command || '', ts });
  };
  for (const row of list) {
    // A message sent while Claude was working (a steer) is recorded only as a queued_command attachment, never as
    // a user row: show it as the user's message. Claude Code's own queued notices (<task-notification>…) stay out.
    let qc = row.type === 'attachment' && row.attachment?.type === 'queued_command' ? row.attachment : null;
    // A steer with images is saved as content blocks (text + image), not a string: keep its text.
    if (qc && Array.isArray(qc.prompt)) qc = { ...qc, prompt: qc.prompt.filter(b => b?.type === 'text').map(b => b.text || '').join('\n') };
    if (qc && !row.isSidechain && typeof qc.prompt === 'string' && taskNotification(qc.prompt)) { onNotification(taskNotification(qc.prompt), qc.timestamp || row.timestamp || null); continue; }
    if (qc && (qc.commandMode || 'prompt') === 'prompt' && typeof qc.prompt === 'string' && qc.prompt.trim() && !qc.prompt.trim().startsWith('<') && !row.isSidechain) {
      const text = stripNote(qc.prompt.trim());
      items.push({ role: 'user', text, ...threadRefs(qc.prompt), ts: qc.timestamp || row.timestamp || null, steered: true });
      queued.push(text);
      continue;
    }
    // Claude Code's own running totals for the session (cumulative; the latest row wins).
    if (row.type === 'cost-state' && row.modelUsage && typeof row.modelUsage === 'object') {
      const t = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
      for (const m of Object.values(row.modelUsage)) {
        t.input += m?.inputTokens || 0; t.cacheRead += m?.cacheReadInputTokens || 0;
        t.cacheWrite += m?.cacheCreationInputTokens || 0; t.output += m?.outputTokens || 0;
      }
      items.session = { ...t, cost: Number.isFinite(row.totalCostUSD) ? row.totalCostUSD : null };
      continue;
    }
    // Compacted: what is left in the context until the next reply counts it.
    if (row.type === 'system' && row.subtype === 'compact_boundary' && !row.isSidechain && items.last && row.compactMetadata?.postTokens > 0) {
      items.last = { model: items.last.model, input: row.compactMetadata.postTokens, cacheRead: 0, cacheWrite: 0, output: 0 };
      continue;
    }
    if (!['user', 'assistant'].includes(row.type) || row.isMeta || (row.isSidechain && !side)) continue;
    // The context in use: the latest reply's prompt (fresh + cached input) plus what it wrote, which the next prompt carries.
    const u = row.type === 'assistant' && row.message?.model !== '<synthetic>' && row.message?.usage;
    if (u) items.last = { model: row.message.model || '', input: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0,
      cacheWrite: u.cache_creation_input_tokens || 0, output: u.output_tokens || 0 };
    const content = row.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    const start = items.length;
    for (const b of blocks) {
      if (b?.type === 'text') {
        let text = String(b.text || '').trim();
        // A typed /command or /skill is saved as <command-name>/x</command-name><command-args>…</command-args>: show it as typed
        // (the "<" filter below dropped it, so the prompt vanished and its sent copy never matched the transcript).
        // Skills write <command-message> first, built-ins (/autocompact, /context…) <command-name> first.
        const cmd = row.type === 'user' && /^<command-(message|name)>/.test(text) && text.match(/<command-name>([^<]+)<\/command-name>/);
        if (cmd) {
          const name = cmd[1].trim(), args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim() || '';
          // A typed $skill is sent as "/skill <whole message>" (chat-sdk expandSlashSkill): show what was typed.
          const typed = name[0] === '/' && args.split(/[\s,;!?()[\]{}]+/).includes('$' + name.slice(1));
          text = typed ? args : [name, args].filter(Boolean).join(' ');
        }
        // Claude Code's own "[Request interrupted by user]" / "… for tool use]" markers are not prompts:
        // they flag the step the user stopped (the chat shows an "Interrupted" line after that turn).
        // Claude Code's own filler reply (model "<synthetic>", not the model's): never shown as an answer.
        if (row.type === 'assistant' && row.message?.model === '<synthetic>' && /^No response requested\.?$/.test(text)) continue;
        if (row.type === 'user' && /^\[Request interrupted by user/.test(text)) {
          if (items.length) Object.assign(items[items.length - 1], { interrupted: /tool use/.test(text) ? 'tool' : 'reply', interruptedAt: row.timestamp || null });
          continue;
        }
        // A steer Claude Code also wrote as a user row (when it hosts its own turn): shown once, as the steer.
        if (row.type === 'user' && queued.length && queued[0] === stripNote(text)) { queued.shift(); continue; }
        // Claude Code's compaction summary is saved as a user row: show it as a status line, not a prompt.
        if (row.type === 'user' && (row.isCompactSummary || /^This session is being continued from a previous conversation/.test(text))) {
          items.push({ role: 'event', kind: 'compact', text, ts: row.timestamp || null }); continue;
        }
        if (row.type === 'user' && taskNotification(text)) { onNotification(taskNotification(text), row.timestamp || null); continue; }
        // Claude Code saves a typed /compact after the summary it asked for: show it before.
        const summary = cmd && /^\/compact\b/.test(text) && items.at(-1)?.kind === 'compact' && items.at(-1);
        if (summary) { items.splice(-1, 0, { role: 'user', text, ts: summary.ts }); continue; }
        if (text && !text.startsWith('<') && !(row.type === 'user' && isOldHandoff(text))) items.push({ role: row.type, text: row.type === 'user' ? stripNote(text) : text, ...(row.type === 'user' ? threadRefs(text) : {}), ts: row.timestamp || null });
      } else if (b?.type === 'thinking' && row.type === 'assistant') {
        const text = String(b.thinking || '').trim();
        if (text) items.push({ role: 'thinking', text, ts: row.timestamp || null });
      } else if (b?.type === 'tool_use') {
        const item = { role: 'tool', name: String(b.name || 'tool'), summary: toolSummary(b.input), detail: toolDetail(b.input), ts: row.timestamp || null };
        // Claude's questions to the user: the chat shows each question and the answer given, not the tool's JSON.
        if (b.name === 'AskUserQuestion' && Array.isArray(b.input?.questions)) item.qa = b.input.questions.map(q => ({ question: String(q?.question || q?.header || ''), answer: null }));
        if (isDelegate(b.name)) item.input = jsonInput(b.input);
        // A command left running in the background: it runs on after this call (backgroundTails reads its output).
        if (b.name === 'Bash' && b.input?.run_in_background) {
          item.bg = { command: String(b.input.command || ''), description: String(b.input.description || ''), status: 'running', taskId: null, file: null, startedAt: row.timestamp || null };
        }
        // A subagent: its own steps are read from its transcript (claudeSubagents).
        if ((b.name === 'Agent' || b.name === 'Task') && b.input && typeof b.input === 'object') {
          item.agent = { toolUseId: b.id, type: String(b.input.subagent_type || 'general-purpose'), description: String(b.input.description || ''),
            prompt: String(b.input.prompt || ''), status: 'running', last: null };
        }
        tools.set(b.id, item); items.push(item);
      } else if (b?.type === 'tool_result' && tools.has(b.tool_use_id)) {
        const item = tools.get(b.tool_use_id);
        item.output = toolOutput(b.content);
        if (b.is_error) item.error = true;
        if (item.bg) {
          if (b.is_error) item.bg.status = 'failed';
          item.bg.taskId = row.toolUseResult?.backgroundTaskId || /with ID: ([\w-]+)/.exec(item.output)?.[1] || null;
          item.bg.file = /Output is being written to: (\S+\.output)\b/.exec(item.output)?.[1] || null;
        }
        if (ownAgent(item)) {
          finishedByMeta.delete(item.agent);
          const r = row.toolUseResult && typeof row.toolUseResult === 'object' ? row.toolUseResult : {};
          // The report without Claude Code's own wrapper tags; a background agent's launch notice says it still runs.
          if (Array.isArray(r.content)) item.output = r.content.map(c => String(c?.text || '')).filter(t => t && !t.trimStart().startsWith('<')).join('\n').trim();
          Object.assign(item.agent, { id: r.agentId || null, model: r.resolvedModel || null, ms: r.totalDurationMs || null,
            status: b.is_error ? 'failed' : r.status === 'completed' || !r.status ? 'completed' : r.status === 'async_launched' ? 'running' : r.status });
        }
        if (item.qa) {
          const answers = row.toolUseResult?.answers;
          for (const x of item.qa) {
            const v = answers && typeof answers === 'object' ? answers[x.question] : undefined;
            if (v != null) x.answer = Array.isArray(v) ? v.join(', ') : String(v);
          }
        }
        // The edit's diff rides on the row that carries its result.
        const files = !b.is_error && claudeChanges(row.toolUseResult);
        if (files) item.files = files;
      }
    }
    if (row.type === 'user') addImages(items, start, row.timestamp || null, blocks
      .filter(b => b?.type === 'image' && b.source?.type === 'base64' && IMG_EXT[b.source.media_type] && typeof b.source.data === 'string')
      .map(b => ({ mediaType: b.source.media_type, data: b.source.data })));
  }
  // A new list each time: callers tell "changed" by its identity, and a later read keeps adding to st.items.
  return Object.assign(items.slice(), items.session && { session: items.session }, items.last && { last: items.last });
}

function parseCodex(list) {
  const items = [], tools = new Map();
  let id = null, cwd = null, turnState = null, ctx = null, model = null;
  for (const r of list) {
    const p = r.payload;
    if (r.type === 'event_msg' && p?.type === 'token_count' && p.info?.last_token_usage) {
      // Codex's input_tokens include the cached ones: split them so the tooltip reads like Claude's.
      const split = t => t && { input: Math.max(0, (t.input_tokens || 0) - (t.cached_input_tokens || 0)), cacheRead: t.cached_input_tokens || 0, cacheWrite: 0, output: t.output_tokens || 0 };
      // Right after a compaction only the total is known (no input yet).
      ctx = { used: p.info.last_token_usage.input_tokens || p.info.last_token_usage.total_tokens || 0, max: p.info.model_context_window || 0,
        ...(p.info.last_token_usage.input_tokens ? { last: split(p.info.last_token_usage) } : {}), ...(p.info.total_token_usage ? { session: { ...split(p.info.total_token_usage), cost: null } } : {}) };
    }
    if (r.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(p?.type)) {
      turnState = { status: p.type === 'task_started' ? 'working' : p.type === 'task_complete' ? 'completed' : 'aborted', at: Date.parse(r.timestamp) || 0 };
    }
    if (r.type === 'session_meta') { id = p?.id || null; cwd = p?.cwd || null; continue; }
    if (r.type === 'turn_context' && p?.model) model = p.model; // the model the latest turn used
    if (r.type === 'event_msg' && p?.type === 'item_completed' && p.item) {
      const it = p.item, ts = r.timestamp || null;
      if (it.type === 'CommandExecution') {
        const cmd = Array.isArray(it.command) ? shellArgv(it.command) : String(it.command || '');
        items.push({ role: 'tool', name: 'shell', summary: clip(cmd), detail: cmd.length > 4000 ? cmd.slice(0, 3999) + '…' : cmd, output: toolOutput(it.aggregated_output ?? it.output ?? { stdout: it.stdout, stderr: it.stderr }), ts,
          ...(typeof it.exit_code === 'number' && it.exit_code !== 0 ? { error: true } : {}) });
      } else if (it.type === 'FileChange' && it.changes && typeof it.changes === 'object') {
        const files = Object.entries(it.changes).map(([file, ch]) => fileChange(file, ch?.type === 'add' ? String(ch.content || '').split('\n').map(l => '+' + l)
          : ch?.type === 'delete' ? ['-(file deleted)'] : String(ch?.unified_diff || '').split('\n').filter(Boolean)));
        items.push({ role: 'tool', name: 'apply_patch', summary: clip(files.map(f => f.path).join(', ')), detail: files.map(f => f.path).join('\n'), ts, files });
      } else if (it.type === 'McpToolCall') {
        const name = `${it.server || 'mcp'}.${it.tool || 'tool'}`;
        items.push({ role: 'tool', name, summary: toolSummary(it.arguments), detail: toolDetail(it.arguments), ts,
          ...(it.status === 'failed' || it.error ? { error: true } : {}),
          ...(isDelegate(name) ? { input: jsonInput(it.arguments), ...(it.result ? { output: toolOutput(it.result.content ?? it.result) } : {}) } : {}),
          ...(/screenshot/i.test(name) && it.result ? { output: toolOutput(it.result.content ?? it.result) } : {}) });
      } else if (it.type === 'ContextCompaction') {
        items.push({ role: 'event', kind: 'compact', text: '', ts });
      } else if (it.type === 'ImageView' && it.path) {
        const file = String(it.path).replace(/^file:\/\//, '');
        items.push({ role: 'tool', name: 'view_image', summary: clip(file), detail: file, ts });
      }
      continue;
    }
    if (r.type !== 'response_item' || !p) continue;
    if (p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      const text = (p.content || []).map(c => typeof c?.text === 'string' ? c.text : '').filter(t => t && !t.startsWith('<')).join('\n').trim();
      const start = items.length;
      if (text && !(p.role === 'user' && isOldHandoff(text))) items.push({ role: p.role, text: p.role === 'user' ? stripNote(text) : text, ...(p.role === 'user' ? threadRefs(text) : {}), ts: r.timestamp || null });
      if (p.role === 'user') addImages(items, start, r.timestamp || null, (p.content || [])
        .map(c => c?.type === 'input_image' && typeof c.image_url === 'string' && /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/.exec(c.image_url))
        .filter(Boolean).map(m => ({ mediaType: m[1], data: m[2] })));
    } else if (p.type === 'reasoning') {
      // Only the readable summary (the reasoning itself is encrypted).
      const text = (Array.isArray(p.summary) ? p.summary : []).map(x => typeof x?.text === 'string' ? x.text : '').filter(Boolean).join('\n\n').trim();
      if (text) items.push({ role: 'thinking', text, ts: r.timestamp || null });
    } else if (['function_call', 'custom_tool_call', 'local_shell_call'].includes(p.type)) {
      const item = { role: 'tool', name: String(p.name || (p.type === 'local_shell_call' ? 'shell' : 'tool')),
        summary: toolSummary(p.arguments ?? p.input ?? p.action), detail: toolDetail(p.arguments ?? p.input ?? p.action), ts: r.timestamp || null };
      if (item.name === 'apply_patch') {
        let input = p.input ?? p.arguments; try { input = JSON.parse(input); } catch {}
        const files = patchChanges(typeof input === 'string' ? input : input?.input ?? input?.patch);
        if (files) item.files = files;
      }
      if (isDelegate(item.name)) item.input = jsonInput(p.arguments ?? p.input);
      if (p.call_id) tools.set(p.call_id, item);
      // Newer Codex wraps its tools in an "exec" script; the steps it ran come as item_completed events below.
      if (item.name !== 'exec') items.push(item);
    } else if (['function_call_output', 'custom_tool_call_output'].includes(p.type) && tools.has(p.call_id)) {
      let out = p.output; try { out = JSON.parse(out); } catch {}
      tools.get(p.call_id).output = toolOutput(out);
      const code = out?.metadata?.exit_code;
      if ((typeof code === 'number' && code !== 0) || out?.success === false) tools.get(p.call_id).error = true;
    }
  }
  return { id, cwd, items, ...(turnState ? { turnState } : {}), ...(ctx ? { ctx } : {}), ...(model ? { model } : {}) };
}

const claudeFiles = new Map(); // sessionId -> transcript path
const claudeMissing = new Map(); // cacheKey -> { at, dirMtime }
async function claudeFile(sessionId, home, cwd) {
  let file = claudeFiles.get(sessionId);
  if (file) {
    try { await fs.promises.access(file); return file; } catch { claudeFiles.delete(sessionId); }
  }
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
  if (cwd) {
    const direct = path.join(projects, path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl');
    try { await fs.promises.access(direct); claudeFiles.set(sessionId, direct); return direct; } catch {}
  }
  const missKey = projects + '\0' + sessionId;
  const miss = claudeMissing.get(missKey);
  let projMtime = 0;
  if (miss && Date.now() - miss.at < 10000) {
    try { projMtime = (await fs.promises.stat(projects)).mtimeMs; } catch { return null; }
    if (projMtime === miss.dirMtime) return null;
  }
  let folders = []; try { folders = await fs.promises.readdir(projects); } catch { return null; }
  const found = (await Promise.all(folders.map(async f => {
    const p = path.join(projects, f, sessionId + '.jsonl');
    try { await fs.promises.access(p); return p; } catch { return null; }
  }))).find(Boolean);
  if (found) {
    claudeMissing.delete(missKey);
    claudeFiles.set(sessionId, found);
    return found;
  }
  if (!projMtime) try { projMtime = (await fs.promises.stat(projects)).mtimeMs; } catch {}
  if (claudeMissing.size >= 128) claudeMissing.delete(claudeMissing.keys().next().value);
  claudeMissing.set(missKey, { at: Date.now(), dirMtime: projMtime });
  return null;
}
async function claudeSegment({ sessionId, cwd, since, exclude = [], subagent }, home) {
  if (!sessionId && cwd) sessionId = await findClaudeSession(cwd, since, exclude, home);
  if (!/^[\w-]{8,64}$/.test(sessionId || '')) return { items: [] };
  const file = await claudeFile(sessionId, home, cwd);
  if (!file) return { sessionId, items: [] };
  const dir = path.join(path.dirname(file), sessionId, 'subagents');
  // A subagent's thread (seg.subagent = the Agent call's id): its own transcript, read only.
  if (subagent) {
    const meta = (await subagentMetas(dir)).find(x => x.toolUseId === subagent);
    const items = meta ? await parseFile(meta.file, parseSidechain, isClaudeRow).catch(() => []) : [];
    await claudeSubagents(items, dir);
    return { sessionId, items };
  }
  const items = await parseFile(file, parseMain, isClaudeRow);
  // Subagent rows and background-command tails touch disjoint items: read both at once.
  await Promise.all([claudeSubagents(items, dir), backgroundTails(items)]);
  const bgFiles = items.filter(x => x.bg?.status === 'running' && x.bg.file).map(x => fileStamp(x.bg.file));
  const src = { files: [...(await Promise.all([fileStamp(file), dirStamp(dir)])), ...(await Promise.all(bgFiles))] };
  return { sessionId, items, ...(items.last ? { ctx: claudeContext(items.last, items.session) } : {}), _src: src };
}
const parseSidechain = (list, st) => parseClaude(list, true, st);
const parseMain = (list, st) => parseClaude(list, false, st);
parseSidechain.resumable = parseMain.resumable = true;
// A running background command's latest output (Claude Code writes it to <session>/tasks/<id>.output): the last
// lines, re-read on each history read while it runs (the transcript itself doesn't change meanwhile).
async function backgroundTails(items) {
  // Claude Code's <session>/tasks/<id>.output, OpenCode 2.x's opencode/shell/<project>/sh_<id>.out.
  await Promise.all(items.filter(x => x.bg?.status === 'running' && x.bg.file && /[\\/]tasks[\\/][\w-]+\.output$|[\\/]opencode[\\/]shell[\\/]\w+[\\/]sh_\w+\.out$/.test(x.bg.file)).map(async ({ bg }) => {
    try {
      const st = await fs.promises.stat(bg.file);
      bg.size = st.size;
      if (bg.tailSize === st.size) return;
      const fh = await fs.promises.open(bg.file, 'r');
      try {
        const n = Math.min(st.size, 6000), buf = Buffer.alloc(n);
        await fh.read(buf, 0, n, st.size - n);
        bg.tail = buf.toString('utf8').replace(/^[^\n]*\n(?=[\s\S])/, n < st.size ? '' : '$&').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').slice(-40).join('\n');
        bg.tailSize = st.size;
      } finally { await fh.close(); }
    } catch {}
  }));
}
// Each subagent keeps its own transcript and a meta file naming the Agent call that started it (toolUseId).
// Cache readdir names by dir mtime (add/remove updates it) and each parsed .meta.json by
// (filePath, mtimeMs, size), so a content edit is still picked up via the per-file stat.
const _subagentMetaCache = new Map(); // dir -> { dirMtimeMs, names }
const _subagentFileCache = new Map(); // filePath -> { mtimeMs, size, parsed }
async function subagentMetas(dir) {
  let dirStat;
  try { dirStat = await fs.promises.stat(dir); } catch { _subagentMetaCache.delete(dir); return []; }
  const entry = _subagentMetaCache.get(dir);
  let names;
  if (entry && entry.dirMtimeMs === dirStat.mtimeMs) {
    names = entry.names;
    _subagentMetaCache.delete(dir); _subagentMetaCache.set(dir, entry);
  } else {
    try { names = (await fs.promises.readdir(dir)).filter(n => n.endsWith('.meta.json')); }
    catch { _subagentMetaCache.delete(dir); return []; }
    _subagentMetaCache.delete(dir);
    _subagentMetaCache.set(dir, { dirMtimeMs: dirStat.mtimeMs, names });
    while (_subagentMetaCache.size > 64) _subagentMetaCache.delete(_subagentMetaCache.keys().next().value);
  }
  return (await Promise.all(names.map(async n => {
    const filePath = path.join(dir, n);
    let fst;
    try { fst = await fs.promises.stat(filePath); } catch { _subagentFileCache.delete(filePath); return null; }
    let parsed;
    const cached = _subagentFileCache.get(filePath);
    if (cached && cached.mtimeMs === fst.mtimeMs && cached.size === fst.size) {
      parsed = cached.parsed;
      _subagentFileCache.delete(filePath); _subagentFileCache.set(filePath, cached);
    } else {
      try { parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8')); } catch { parsed = null; }
      _subagentFileCache.delete(filePath);
      _subagentFileCache.set(filePath, { mtimeMs: fst.mtimeMs, size: fst.size, parsed });
      while (_subagentFileCache.size > 256) _subagentFileCache.delete(_subagentFileCache.keys().next().value);
    }
    if (!parsed || typeof parsed !== 'object') return null;
    return { ...parsed, file: path.join(dir, n.replace(/\.meta\.json$/, '.jsonl')) };
  }))).filter(x => x?.toolUseId);
}
async function claudeSubagents(items, dir) {
  if (!items.some(x => x.agent)) return;
  const metas = new Map((await subagentMetas(dir)).map(m => [m.toolUseId, m]));
  await Promise.all(items.filter(x => x.agent).map(async ({ agent }) => {
    const meta = metas.get(agent.toolUseId);
    if (!meta) return;
    agent.model ||= meta.model || null;
    if (agent.status === 'running' && meta.finished) { agent.status = 'completed'; finishedByMeta.add(agent); }
    // The row shows the latest step; the steps themselves open in the subagent's own thread.
    try {
      const all = await parseFile(meta.file, parseSidechain, isClaudeRow), x = all.length > 1 ? all.at(-1) : null; // [0] is the prompt
      agent.last = x && { role: x.role, name: x.name, summary: x.summary, text: x.text?.slice(0, 300), ts: x.ts, steps: all.length };
    } catch {}
  }));
}
// Claude's window isn't in the transcript: it follows the model. Every current model has 1M; Haiku 4.5 and
// models before the 4.6 generation have 200k ("[1m]" ids opt into 1M).
function claudeWindow(model) {
  const m = String(model).toLowerCase();
  if (/\[1m\]/.test(m)) return 1000000;
  // claude-3*, haiku-4-5, and opus/sonnet 4, 4.0, 4.1, 4.5 (optionally dated: claude-sonnet-4-5-20250929)
  return /claude-3|haiku-4-5|(?:opus|sonnet)-4(?:-[015])?(?:-\d{8})?$/.test(m) ? 200000 : 1000000;
}
function claudeContext(last, session) {
  const used = last.input + last.cacheRead + last.cacheWrite + last.output;
  // A prompt can only outgrow a 200k guess if the window is really 1M.
  const max = Math.max(claudeWindow(last.model), used > 200000 ? 1000000 : 0);
  return { used, max, model: last.model, last, ...(session ? { session } : {}) };
}

// Claude keeps a folder per project (its path with every other character as "-"):
// the newest transcript there since the session started, that no other session claimed.
async function findClaudeSession(cwd, since, exclude, home) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  let names = []; try { names = await fs.promises.readdir(dir); } catch { return null; }
  const found = (await Promise.all(names.filter(n => n.endsWith('.jsonl') && !exclude.includes(n.slice(0, -6)))
    .map(n => fs.promises.stat(path.join(dir, n)).then(s => ({ n, t: s.mtimeMs }), () => null))))
    .filter(x => x && x.t >= (Number(since) || 0)).sort((a, b) => b.t - a.t)[0];
  if (!found) return null;
  claudeFiles.set(found.n.slice(0, -6), path.join(dir, found.n));
  return found.n.slice(0, -6);
}

// Codex has no --session-id flag: without a known id, take the newest rollout
// in this cwd that started after the segment launched.
// shortcut: two Codex sessions started in the same folder at once can swap, read the id from the Codex app-server if that becomes scriptable.
const codexFiles = new Map();
const codexMissing = new Map(); // cacheKey -> { at, todayDir, todayMtime }
const codexDayDir = (root, d) => path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
async function codexSegment({ sessionId, cwd, since, exclude = [] }, home) {
  const root = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
  const cacheKey = sessionId && path.join(root, sessionId);
  const cachedFile = cacheKey && codexFiles.get(cacheKey);
  if (cachedFile) {
    const result = await parseFile(cachedFile, parseCodex, isCodexRow).catch(() => null);
    if (result) {
      const { id, cwd, ...history } = result;
      return { sessionId: id || sessionId, ...history, _src: { files: [await fileStamp(cachedFile)] } };
    }
    codexFiles.delete(cacheKey);
  }
  const now = new Date();
  const todayDir = codexDayDir(root, now);
  if (cacheKey) {
    const miss = codexMissing.get(cacheKey);
    if (miss && Date.now() - miss.at < 10000 && miss.todayDir === todayDir) {
      const mtime = await fs.promises.stat(todayDir).then(s => s.mtimeMs, () => -1);
      if (mtime === miss.todayMtime) return { sessionId, items: [] };
    }
  }
  const start = new Date(Math.max(0, (Number(since) || Date.now()) - 86400000));
  const dirs = [];
  for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d <= now; d.setDate(d.getDate() + 1)) {
    dirs.push(codexDayDir(root, d));
  }
  // When sessionId is known, its rollout lives in the day it started: check the start days first.
  const files = [];
  if (sessionId && dirs.length > 3) {
    const head = dirs.slice(0, 3);
    const tail = dirs.slice(3);
    for (const batch of [head, tail]) {
      const listed = await Promise.all(batch.map(dir => fs.promises.readdir(dir).then(names => ({ dir, names }), () => null)));
      for (const entry of listed) {
        if (!entry) continue;
        for (const name of entry.names) if (name.endsWith('.jsonl') && name.includes(sessionId)) files.push(path.join(entry.dir, name));
      }
      if (files.length) break;
    }
  } else {
    const listed = await Promise.all(dirs.map(dir => fs.promises.readdir(dir).then(names => ({ dir, names }), () => null)));
    for (const entry of listed) {
      if (!entry) continue;
      for (const name of entry.names) if (name.endsWith('.jsonl') && (!sessionId || name.includes(sessionId))) files.push(path.join(entry.dir, name));
    }
  }
  const stats = await Promise.all(files.map(f => fs.promises.stat(f).then(s => ({ f, t: s.mtimeMs }), () => null)));
  for (const { f } of stats.filter(s => s && (sessionId || s.t >= (Number(since) || 0))).sort((a, b) => b.t - a.t)) {
    const res = await parseFile(f, parseCodex, isCodexRow).catch(() => null);
    if (!res || (!sessionId && (path.resolve(res.cwd || '') !== path.resolve(cwd || '') || exclude.includes(res.id)))) continue;
    if (res.id || cacheKey) {
      codexMissing.delete(path.join(root, res.id || sessionId));
      if (codexFiles.size >= 128) codexFiles.delete(codexFiles.keys().next().value);
      codexFiles.set(path.join(root, res.id || sessionId), f);
    }
    return { sessionId: res.id || sessionId, items: res.items, ...(res.turnState ? { turnState: res.turnState } : {}), ...(res.ctx ? { ctx: res.ctx } : {}), ...(res.model ? { model: res.model } : {}), _src: { files: [await fileStamp(f)] } };
  }
  if (cacheKey) {
    const todayMtime = await fs.promises.stat(todayDir).then(s => s.mtimeMs, () => -1);
    if (codexMissing.size >= 128) codexMissing.delete(codexMissing.keys().next().value);
    codexMissing.set(cacheKey, { at: Date.now(), todayDir, todayMtime });
  }
  return { sessionId, items: [] };
}

// Agents whose own history isn't readable (Antigravity CLI's ACP, OpenCode's server): the chat records each
// session's messages and tool calls from the protocol (electron/chat-sdk.js) in
// ~/.terminalvibe/acp/<session id>.jsonl, one chat item per line.
const acpFile = (sessionId, home) => path.join(home, '.terminalvibe', 'acp', sessionId + '.jsonl');
const agyTranscriptFile = (sessionId, home) => path.join(home, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
function agyWindow(model) {
  const m = String(model || '').toLowerCase();
  return /claude/.test(m) ? claudeWindow(m) : 1048576;
}
// Antigravity CLI writes per-step token counts to brain/<sessionId>/.system_generated/logs/transcript.jsonl.
function parseAgyContext(list) {
  let last = null, model = '';
  const session = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: null };
  for (const row of list) {
    if (row?.type !== 'PLANNER_RESPONSE') continue;
    const input = Number(row.input_tokens) || 0, cacheRead = Number(row.cache_read_tokens) || 0;
    const cacheWrite = Number(row.cache_creation_tokens) || 0, output = Number(row.output_tokens) || 0;
    if (!(input + cacheRead + cacheWrite + output)) continue;
    if (row.model) model = String(row.model);
    last = { input, cacheRead, cacheWrite, output };
    session.input += input; session.cacheRead += cacheRead; session.cacheWrite += cacheWrite; session.output += output;
  }
  if (!last) return null;
  const used = last.input + last.cacheRead + last.cacheWrite + last.output;
  return { used, max: Math.max(agyWindow(model), used > 200000 ? 1000000 : 0), ...(model ? { model } : {}), last, session };
}
function parseAcp(list) {
  // An "interrupt" record (the agent exited mid-turn) flags the step before it, like Claude Code's interrupt marker.
  const items = [], calls = new Map();
  let used = 0, max = 0, model = '', last = null, cost = null, session = null;
  for (const r of list) {
    if (r.role === 'usage') {
      if (Number.isFinite(r.max) && r.max > 0) max = r.max;
      if (Number.isFinite(r.used) && r.used > 0) { used = r.used; last = null; }
      if (typeof r.model === 'string' && r.model) model = r.model;
      if (Number.isFinite(r.cost)) cost = r.cost;
      if (r.turn && typeof r.turn === 'object') {
        const t = { input: Number(r.turn.input) || 0, cacheRead: Number(r.turn.cacheRead) || 0, cacheWrite: Number(r.turn.cacheWrite) || 0, output: Number(r.turn.output) || 0 };
        const sum = t.input + t.cacheRead + t.cacheWrite + t.output;
        if (sum > 0) {
          session ||= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
          session.input += t.input; session.cacheRead += t.cacheRead; session.cacheWrite += t.cacheWrite; session.output += t.output;
          if (!used || sum === used) { used = sum; last = t; }
        }
      }
      continue;
    }
    if (r.role === 'interrupt') { if (items.length) Object.assign(items[items.length - 1], { interrupted: r.reason || 'reply', interruptedAt: r.ts || null }); continue; }
    // A subagent's call is recorded when it starts and again when it ends: the end replaces the start in place.
    if (r.callId && calls.has(r.callId)) { items[calls.get(r.callId)] = { ...r, ts: items[calls.get(r.callId)].ts }; continue; }
    if (r.callId) calls.set(r.callId, items.length);
    items.push(r);
  }
  const out = items.filter(r => ['user', 'assistant', 'thinking', 'tool', 'event'].includes(r.role)).map(r => ({ ...(r.role === 'user'
    ? { role: 'user', text: stripNote(String(r.text || '')), ...threadRefs(String(r.text || '')), ts: r.ts || null }
    // A background job ended (OpenCode 2.x): the line its own turn starts with, as Claude Code's task notifications.
    : r.role === 'event' && r.kind === 'compact' ? { role: 'event', kind: 'compact', text: '', ts: r.ts || null }
    : r.role === 'event' ? { role: 'event', kind: r.kind === 'agent' ? 'agent' : 'bg', status: String(r.status || 'completed'), text: String(r.text || ''),
      title: String(r.title || ''), command: String(r.command || ''), ts: r.ts || null, ...(r.inTurn ? { inTurn: true } : {}) }
    : r.role === 'tool' ? { role: 'tool', name: String(r.name || 'tool'), summary: String(r.summary || ''), detail: String(r.detail || ''), ...(r.output !== undefined ? { output: toolOutput(r.output) } : {}), ts: r.ts || null, ...(r.error ? { error: true } : {}),
      ...(r.agent && typeof r.agent === 'object' ? { agent: { ...r.agent, last: null } } : {}), ...(r.input ? { input: r.input } : {}), ...(Array.isArray(r.files) ? { files: r.files } : {}),
      ...(r.bg && typeof r.bg === 'object' ? { bg: { ...r.bg } } : {}) }
    : { role: r.role, text: String(r.text || ''), ts: r.ts || null }), ...(r.interrupted ? { interrupted: r.interrupted, interruptedAt: r.interruptedAt } : {}) }))
    .filter(r => r.role === 'tool' || r.role === 'event' || r.text || r.interrupted);
  if (used > 0 && max > 0) {
    out.ctx = { used, max, ...(model ? { model } : {}), ...(last ? { last } : {}), ...(session ? { session: { ...session, cost } } : {}) };
  }
  if (max > 0) out.ctxMax = max;
  return out;
}
// OpenCode 2.x run in a terminal records nothing for TerminalVibe: read its own database. Without a known id,
// take the session in this folder used since the segment launched (none until the first prompt).
// shortcut: two OpenCode sessions started in the same folder at once can swap.
const openCodeCache = new Map(); // key -> { stamp, timeUpdated, result }
const openCodeDbPath = home => path.join((home === os.homedir() && process.env.XDG_DATA_HOME) || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');
async function openCodeDbStamp(file) {
  try {
    const [st, wal] = await Promise.all([fs.promises.stat(file), fs.promises.stat(file + '-wal').catch(() => null)]);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${wal ? `${wal.size}:${wal.mtimeMs}` : ''}`;
  } catch { return null; }
}
async function openCodeTranscript({ sessionId, cwd, since, exclude = [] }, home) {
  const file = openCodeDbPath(home);
  const stamp = await openCodeDbStamp(file);
  if (!stamp) return { sessionId, items: [], _db: { path: file, stamp: null } };
  const key = `${file}\0${sessionId || ''}\0${sessionId ? '' : `${path.resolve(cwd || '')}:${Number(since) || 0}:${exclude.join(',')}`}`;
  const cached = openCodeCache.get(key);
  if (cached && cached.stamp === stamp) return { ...cached.result, _db: { path: file, stamp } };
  let db;
  try {
    db = new (require('node:sqlite').DatabaseSync)(file, { readOnly: true });
    let id = sessionId, timeUpdated = null;
    if (id) {
      const metaRow = db.prepare('SELECT time_updated FROM session_v2 WHERE id = ?').get(id);
      timeUpdated = metaRow?.time_updated ?? null;
      if (cached && cached.timeUpdated === timeUpdated) {
        cached.stamp = stamp;
        return { ...cached.result, _db: { path: file, stamp } };
      }
      if (!metaRow) {
        const result = { sessionId: id, items: [] };
        if (openCodeCache.size >= 64) openCodeCache.delete(openCodeCache.keys().next().value);
        openCodeCache.set(key, { stamp, timeUpdated: null, result });
        return { ...result, _db: { path: file, stamp } };
      }
    } else if (cwd) {
      const row = db.prepare('SELECT id, time_updated FROM session_v2 WHERE directory = ? AND parent_id IS NULL AND time_updated >= ? ORDER BY time_updated DESC')
        .all(path.resolve(cwd), Number(since) || 0).find(r => !exclude.includes(r.id));
      id = row?.id || null;
      timeUpdated = row?.time_updated ?? null;
    }
    if (!id) return { sessionId: null, items: [], _db: { path: file, stamp } };
    const list = [];
    for (const row of db.prepare("SELECT type, time_created, data FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq").all(id)) {
      let data; try { data = JSON.parse(row.data); } catch { continue; }
      const ts = new Date(row.time_created).toISOString();
      if (row.type === 'user') { list.push({ role: 'user', text: data.text, ts }); continue; }
      for (const part of data.content || []) {
        if (part.type === 'text') list.push({ role: 'assistant', text: part.text, ts });
        else if (part.type === 'reasoning') list.push({ role: 'thinking', text: part.text, ts });
        else if (part.type === 'tool') {
          const { input, content, status, metadata } = part.state || {};
          const output = (content || []).map(c => c.text || '').join('\n');
          const files = status === 'error' ? null : openCodeFiles(part.name, input, metadata, cwd || '');
          list.push({ role: 'tool', name: part.name, summary: toolSummary(input), detail: toolDetail(input), ts,
            ...(isDelegate(part.name) ? { input: jsonInput(input) } : {}),
            ...(output ? { output } : {}), ...(status === 'error' ? { error: true } : {}), ...(files ? { files } : {}) });
        }
      }
    }
    const result = { sessionId: id, items: parseAcp(list) };
    if (openCodeCache.size >= 64) openCodeCache.delete(openCodeCache.keys().next().value);
    openCodeCache.set(key, { stamp, timeUpdated, result });
    return { ...result, _db: { path: file, stamp } };
  } catch (err) {
    console.error('[threads] opencode history', err.message);
    return { sessionId, items: [] };
  } finally { db?.close(); }
}

async function acpSegment(seg, home) {
  const known = /^[\w-]{8,64}$/.test(seg.sessionId || '') ? seg.sessionId : null;
  const own = seg.harness === 'opencode' ? await openCodeTranscript({ ...seg, sessionId: known }, home) : null;
  // An Antigravity session run in the terminal (no id recorded) has no history TerminalVibe can read.
  const sessionId = known || own?.sessionId;
  if (!sessionId) return { items: [], ...(own ? {} : { unsupported: true }) };
  const agyFile = seg.harness === 'antigravity' ? agyTranscriptFile(sessionId, home) : null;
  const file = acpFile(sessionId, home);
  const [agyStamp, acpStamp] = await Promise.all([
    agyFile ? fileStamp(agyFile) : Promise.resolve(null),
    fileStamp(file),
  ]);
  const agyCtx = agyStamp && agyStamp.size >= 0 ? await parseFile(agyFile, parseAgyContext, isAgyContextRow).catch(() => null) : null;
  const src = { v: 2, files: [acpStamp, ...(agyStamp ? [agyStamp] : [])], ...(own?._db ? { db: own._db } : {}) };
  if (acpStamp.size < 0) return { sessionId, items: own?.items || [], ...(agyCtx ? { ctx: agyCtx, ...(agyCtx.model ? { model: agyCtx.model } : {}) } : {}), _src: src };
  let items = await parseFile(file, parseAcp);
  const acpCtx = items.ctx || null, acpMax = items.ctxMax || 0;
  // OpenCode's background commands: their latest output, re-read while they run.
  await backgroundTails(items);
  src.files.push(...await Promise.all(items.filter(x => x.bg?.status === 'running' && x.bg.file).map(x => fileStamp(x.bg.file))));
  // A terminal session continued in the chat: what was said before the chat started recording comes first.
  // A session recorded from its first prompt (an OpenCode subagent) has that prompt in both places — the DB
  // row is stamped just before chat-sdk records the same message, prefix ("You are a subagent…") and all — so
  // the copies the recording starts with are dropped from the DB side instead of showing twice.
  const from = Date.parse(items[0]?.ts);
  if (own && from) {
    const pre = own.items.filter(x => Date.parse(x.ts) < from);
    const sameMsg = (a, b) => {
      if (a.role !== b.role || typeof a.text !== 'string' || typeof b.text !== 'string') return false;
      const [ta, tb] = [a.text.trim(), b.text.trim()];
      return ta === tb || (Math.min(ta.length, tb.length) >= 20 && (ta.includes(tb) || tb.includes(ta)));
    };
    let overlap = 0;
    for (let k = Math.min(pre.length, items.length, 25); k > 0 && !overlap; k--)
      if (pre.slice(-k).every((x, i) => sameMsg(x, items[i]))) overlap = k;
    items = [...pre.slice(0, pre.length - overlap), ...items];
  }
  // A subagent (OpenCode's task tool) has its own session transcript: the row shows its latest step.
  await Promise.all(items.filter(x => x.agent?.sessionId && /^[\w-]{8,64}$/.test(x.agent.sessionId)).map(async ({ agent }) => {
    try {
      const all = await parseFile(acpFile(agent.sessionId, home), parseAcp), x = all.length > 1 ? all.at(-1) : null;
      agent.last = x && { role: x.role, name: x.name, summary: x.summary, text: x.text?.slice(0, 300), ts: x.ts, steps: all.length };
    } catch {}
  }));
  const ctx = agyCtx
    ? { ...agyCtx, max: acpCtx?.max || acpMax || agyCtx.max,
        ...(acpCtx?.session?.cost != null ? { session: { ...agyCtx.session, cost: acpCtx.session.cost } } : {}) }
    : acpCtx;
  return { sessionId, items, ...(ctx ? { ctx } : {}), ...(ctx?.model ? { model: ctx.model } : {}), _src: src };
}

async function readSegment(seg = {}, home = os.homedir()) {
  // A dynamic ACP provider (providers.json source) records its chat like Antigravity's ACP sessions.
  let acpProvider = false;
  try { acpProvider = !!require('./providers').load()[seg.harness]?.source; } catch {}
  const r = seg.harness === 'claude' ? await claudeSegment(seg, home)
    : seg.harness === 'codex' ? await codexSegment(seg, home)
    : ['antigravity', 'opencode', 'zcode'].includes(seg.harness) || acpProvider ? await acpSegment(seg, home)
    : { items: [], unsupported: true };
  await delegatedSubagents(r.items, home);
  if (r._src && r.items.some(x => (x.bg?.status === 'running' && !x.bg.file) || x.agent?.status === 'running')) delete r._src;
  return r;
}

// TerminalVibe's delegate_task (delegate-mcp.js): a subagent on another harness. Its run file
// (~/.terminalvibe/subagents/<key>.json) names the session it runs in; that session's transcript is its thread.
const isDelegate = name => /terminalvibe[._]+delegate_task$/.test(name || '');
const jsonInput = v => { if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } } return v && typeof v === 'object' ? v : null; };
const DELEGATE_NAMES = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' };
// A run still marked running whose process is gone (TerminalVibe or the agent was killed) was stopped.
const alive = pid => { if (!Number.isInteger(pid) || pid <= 1) return false; try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const delegateHarness = h => { const k = String(h || '').trim().toLowerCase().replace(/[\s_]+/g, '-'); return { codex: 'codex', claude: 'claude', 'claude-code': 'claude', opencode: 'opencode', 'open-code': 'opencode' }[k] || null; };
const rawOutputs = new WeakMap(); // call -> its output as recorded and as shown: items are read again, the session line only once
async function delegatedSubagents(items, home) {
  // Some harnesses record the tool input as a JSON string (and may spell the harness "Codex"): normalize both
  // before filtering, or the row (and its model) is dropped entirely.
  for (const x of items) if (x.role === 'tool' && isDelegate(x.name)) {
    x.input = jsonInput(x.input);
    if (x.input) { const h = delegateHarness(x.input.harness); if (h) x.input.harness = h; }
  }
  const calls = items.filter(x => x.role === 'tool' && isDelegate(x.name) && x.input && typeof x.input.prompt === 'string' && DELEGATE_NAMES[x.input.harness]);
  if (!calls.length) return;
  const { delegateKey } = require('./delegate-mcp');
  // Every run of a call's harness + prompt (one file each: <key>.<startedAt>.<pid>.<request>.json; <key>.json before that).
  const dir = path.join(home, '.terminalvibe', 'subagents');
  let names = []; try { names = await fs.promises.readdir(dir); } catch {}
  const runsOf = new Map();
  for (const key of new Set(calls.map(x => delegateKey(x.input.harness, x.input.prompt.trim())))) {
    const files = names.filter(n => n.startsWith(key + '.') && n.endsWith('.json'));
    const runs = (await Promise.all(files.map(n => fs.promises.readFile(path.join(dir, n), 'utf8').then(JSON.parse).catch(() => null))))
      .filter(r => r && typeof r === 'object').sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    runsOf.set(key, runs);
  }
  // A finished call names its session in its result: that run. A call still running: the earliest run started
  // after it that no other call has, in the order the calls were made.
  const claimed = new Set();
  const raw = x => { const r = rawOutputs.get(x); return r && r.shown === x.output ? r.raw : x.output; };
  const sessionOf = x => typeof raw(x) === 'string' ? /^\[[^\]\n]+ session ([^\s\]·]+)[^\]\n]*\]\n/.exec(raw(x))?.[1] || null : null;
  const pick = new Map();
  for (const x of calls) {
    const sid = sessionOf(x), run = sid && runsOf.get(delegateKey(x.input.harness, x.input.prompt.trim())).find(r => !claimed.has(r) && r.sessionId === sid);
    if (run) { pick.set(x, run); claimed.add(run); }
  }
  for (const x of calls) {
    if (pick.has(x) || sessionOf(x)) continue;
    const at = Date.parse(x.ts) || 0;
    const pool = runsOf.get(delegateKey(x.input.harness, x.input.prompt.trim())).filter(r => !claimed.has(r) && (r.startedAt || 0) >= at - 5000);
    // Concurrent calls with the same prompt may spawn out of order: prefer the run carrying this call's model.
    const want = typeof x.input.model === 'string' && x.input.model.trim() ? x.input.model.trim() : null;
    const run = pool.find(r => (typeof r.model === 'string' && r.model.trim() ? r.model.trim() : null) === want) || pool[0];
    if (run) { pick.set(x, run); claimed.add(run); }
  }
  // One id per call, disambiguated: parallel calls in one message share a timestamp (and prompt key).
  const idSeen = new Map(), idOf = calls.map((x, n) => {
    const base = `tv-${delegateKey(x.input.harness, x.input.prompt.trim())}-${Date.parse(x.ts) || n}`;
    const count = (idSeen.get(base) || 0) + 1; idSeen.set(base, count);
    return count > 1 ? `${base}-${count}` : base;
  });
  await Promise.all(calls.map(async (x, n) => {
    const { harness, prompt, description, model } = x.input;
    const run = pick.get(x) || null;
    const sid = sessionOf(x), rawOutput = raw(x);
    if (x.output !== rawOutput) x.output = rawOutput;
    if (typeof x.output === 'string') x.output = x.output.replace(/^\[[^\]\n]+ session [^\]\n]+\]\n/, '').replace(/\n\[terminalvibe subagent [^\]\n]+\]\s*$/, ''); // the report, without its session line / run footer
    const runStatus = run?.status === 'running' && !alive(run.pid) ? 'stopped' : run?.status;
    // A background delegate_task call returned at once with a started-marker: while its run goes it has no
    // output yet, and once finished its report (or failure) is the run file's, not the marker text.
    const bgStarted = /^\[terminalvibe subagent [^\]\n]+ started\]/.test(x.output || '');
    if (bgStarted && run) {
      if (runStatus === 'completed') x.output = run.report || '';
      else if (runStatus === 'failed') x.output = `The subagent failed: ${run.error || 'failed'}`;
      else if (runStatus === 'stopped') x.output = 'The subagent failed: Stopped';
      else x.output = undefined;
    } else if (run && x.output === undefined && (runStatus === 'completed' || runStatus === 'failed')) {
      // The marker was already consumed by an earlier read of these (cached) items: a finished run's stored
      // outcome is still the output once the call itself has none.
      x.output = runStatus === 'completed' ? run.report || '' : `The subagent failed: ${run.error || 'failed'}`;
    }
    rawOutputs.set(x, { raw: rawOutput, shown: x.output });
    // delegate_task reports a failed/stopped run as plain output text (some harnesses never flag the call error),
    // and a launch that failed before spawn leaves no run file at all: read the status out of the text.
    const failedText = /^The subagent failed:/.test(x.output || ''), stoppedText = /^The subagent failed: Stopped\b/.test(x.output || '');
    const wantModel = typeof model === 'string' && model.trim() ? model.trim() : null;
    const runModel = typeof run?.model === 'string' && run.model.trim() ? run.model.trim() : null;
    // One id per call (a thread opened for it is found again by this id).
    const agent = x.agent = { toolUseId: idOf[n], harness, sessionId: run?.sessionId || sid || null, type: DELEGATE_NAMES[harness],
      description: String(description || ''), prompt, model: wantModel || runModel, since: run?.startedAt || Date.parse(x.ts) || null,
      // A matched run file is the truth while it goes (a background call's marker output must not read as done);
      // text/error only decide when there is no run to ask.
      status: stoppedText ? 'stopped'
        : run ? runStatus === 'running' ? 'running' : runStatus === 'completed' ? 'completed' : runStatus === 'stopped' && x.output !== undefined && !bgStarted ? 'failed' : runStatus === 'stopped' ? 'stopped' : 'failed'
        : x.error || failedText ? 'failed' : x.output !== undefined ? 'completed' : 'running',
      ms: run?.endedAt && run.startedAt ? run.endedAt - run.startedAt : null, last: null };
    if (!agent.sessionId) return;
    try {
      const child = await readSegment({ harness, sessionId: agent.sessionId, since: agent.since }, home), all = child.items, l = all.length > 1 ? all.at(-1) : null;
      agent.last = l && { role: l.role, name: l.name, summary: l.summary, text: l.text?.slice(0, 300), ts: l.ts, steps: all.length };
      agent.model ||= child.model || child.ctx?.model || null; // the model it ran on
    } catch {}
  }));
}

// ── Thread folders: ~/.terminalvibe/threads/<id>/ ──
// thread.json  : title, project, folder and the thread's agent sessions
// history.json : the combined chat of every session, TerminalVibe's own copy
// handoff.md   : the full history given to the next agent on a switch
const threadsRoot = home => path.join(home, '.terminalvibe', 'threads');
function threadDir(id, root) {
  if (!/^[\w-]{1,64}$/.test(id || '')) throw new Error('Invalid thread id');
  return path.join(root, id);
}
// Keep composer attachments with the thread so draft and transcript paths survive temp cleanup.
async function saveThreadAttachment(id, name, bytes, home = os.homedir()) {
  const root = path.join(threadDir(id, threadsRoot(home)), 'attachments');
  await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
  return require('./dropped-files').saveDroppedFile(name, bytes, root);
}
const imageFiles = new WeakMap(); // parsed image -> files by thread (parse results are cached)
// Pasted images are saved in the thread folder: the panel and the handoff get file paths, not base64.
async function saveImages(dir, items) {
  if (!items.some(it => it.images?.some(image => typeof image !== 'string'))) return items;
  return Promise.all(items.map(async it => {
    if (!it.images) return it;
    const images = [];
    for (const im of it.images) {
      if (typeof im === 'string') { images.push(im); continue; }
      let saved = imageFiles.get(im);
      if (!saved) imageFiles.set(im, saved = new Map());
      let file = saved.get(dir);
      if (!file) {
        file = path.join(dir, 'images', crypto.createHash('sha1').update(im.data).digest('hex').slice(0, 16) + '.' + IMG_EXT[im.mediaType]);
        try {
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          await fs.promises.writeFile(file, Buffer.from(im.data, 'base64'), { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
          saved.set(dir, file);
        } catch { continue; } // a failed save drops the preview, never the history
      }
      images.push(file);
    }
    return { ...it, images };
  }));
}

const dirQueues = new Map(); // dir -> tail promise: one sync/delete at a time per thread folder
function enqueueThreadDir(dir, fn) {
  const tail = (dirQueues.get(dir) || Promise.resolve()).catch(() => {}).then(fn);
  const settled = tail.catch(() => {});
  dirQueues.set(dir, settled);
  settled.then(() => { if (dirQueues.get(dir) === settled) dirQueues.delete(dir); });
  return tail;
}
const written = new Map(); // dir -> metadata and parsed item references from the last write
const savedHistories = new Map();
const latestHistoryCache = new Map(); // dir -> { rev, metaKey, items, segments }
let historyRevSeq = 0;
const HISTORY_CACHE_LIMIT = 8; // per-dir cap
const HISTORY_CACHE_MAX_BYTES = 16 * 1024 * 1024; // 16 MB byte budget across retained dirs
const hashText = s => crypto.createHash('sha1').update(s).digest('hex');
function trimSavedHistories() {
  let total = 0;
  for (const v of savedHistories.values()) total += v.size || 0;
  while (savedHistories.size > HISTORY_CACHE_LIMIT || (savedHistories.size > 1 && total > HISTORY_CACHE_MAX_BYTES)) {
    const oldestKey = savedHistories.keys().next().value;
    total -= savedHistories.get(oldestKey)?.size || 0;
    savedHistories.delete(oldestKey);
  }
}
async function readSavedRecord(dir) {
  const file = path.join(dir, 'history.json');
  try {
    const stat = await fs.promises.stat(file);
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cached = savedHistories.get(dir);
    if (cached?.stamp === stamp) {
      // Touch for LRU order
      savedHistories.delete(dir);
      savedHistories.set(dir, cached);
      return cached;
    }
    const raw = await fs.promises.readFile(file, 'utf8');
    const rawHash = hashText(raw);
    const data = JSON.parse(raw);
    // Valid JSON with the wrong shape (hand-edited, cross-version) must not poison every later
    // read: normalize segments once here so downstream never dereferences a missing/null/string items.
    const segments = (Array.isArray(data?.segments) ? data.segments : [])
      .filter(s => s && typeof s === 'object' && !Array.isArray(s))
      .map(s => ({ ...s, items: Array.isArray(s.items) ? s.items : [] }));
    const sources = data?.sources && typeof data.sources === 'object' ? data.sources : null;
    const rec = { stamp, size: stat.size, segments, sources, rawHash };
    savedHistories.delete(dir);
    savedHistories.set(dir, rec);
    trimSavedHistories();
    return rec;
  } catch {
    savedHistories.delete(dir);
    return { stamp: null, size: 0, segments: [], sources: null, rawHash: null };
  }
}
async function sourceFresh(src, old) {
  if (!src || !old?.items?.length) return false;
  if (old.items.some(x => (x.bg?.status === 'running' && !x.bg.file) || x.agent?.status === 'running')) return false;
  if (Array.isArray(src.files)) {
    const checks = await Promise.all(src.files.map(async f => {
      if (f.dir) {
        const cur = await dirStamp(f.path);
        return cur.mtimeMs === f.mtimeMs;
      }
      const cur = await fileStamp(f.path);
      return cur.size === f.size && cur.mtimeMs === f.mtimeMs;
    }));
    if (!checks.every(Boolean)) return false;
  }
  if (src.db) {
    const cur = await openCodeDbStamp(src.db.path);
    if (cur !== src.db.stamp) return false;
    if (src.v !== 2) return false; // saved before the DB+ACP merge dropped their shared prompt: re-read once
  }
  return true;
}
function buildPreviewSegments(segments) {
  if (!segments.some(s => s.items.length)) return null;
  return latestItems(segments, PREVIEW_ITEMS).map(segment => ({
    ...segment, previewOffset: segment.trimmed || 0,
  }));
}

const fileExists = p => fs.promises.access(p).then(() => true, () => false);

// Refresh a thread's folder from the agents' transcripts and return its full history.
// A session whose transcript is gone (deleted, cleaned up) keeps the copy saved earlier.
// polled: the chat's 1s refresh. Its saved copy is written at most every SAVE_EVERY while a reply streams (it is a copy
// of the transcripts, megabytes long); everything else (opening, handoff, fork, search) writes right away.
const SAVE_EVERY = 10000;
const lateSaves = new Map(); // dir -> { timer, save }
function saveLater(dir, meta, home, root) {
  const save = () => { const s = lateSaves.get(dir); if (s) clearTimeout(s.timer); lateSaves.delete(dir); return syncThread(meta, home, root).catch(() => {}); };
  const old = lateSaves.get(dir);
  if (old) { old.save = save; return; }
  const entry = { save, timer: setTimeout(() => entry.save(), SAVE_EVERY) };
  entry.timer.unref?.();
  lateSaves.set(dir, entry);
}
async function syncThreadInner(meta = {}, home = os.homedir(), root = threadsRoot(home), polled = false) {
  const dir = threadDir(meta.id, root);
  const segs = (Array.isArray(meta.segments) ? meta.segments : []).slice(-20);
  const savedRec = await readSavedRecord(dir);
  const saved = savedRec.segments;
  const savedByKey = new Map();
  for (const x of saved) {
    const key = `${x.harness}\0${x.since ?? ''}`;
    if (!savedByKey.has(key)) savedByKey.set(key, x);
  }
  const savedSources = savedRec.sources;
  const fresh = new Array(segs.length);
  const sources = {};
  const claimed = segs.map(s => s.sessionId).filter(Boolean);
  let allReused = segs.length > 0;
  // Segments that already know their sessionId (or are frozen) are independent: read them in parallel.
  const ready = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.frozen) { fresh[i] = { items: [], ...(s.unsupported ? { unsupported: true } : {}) }; continue; }
    if (s.sessionId) {
      const segKey = `${s.harness}:${s.since ?? ''}:${s.sessionId}`;
      const old = savedByKey.get(`${s.harness}\0${s.since ?? ''}`);
      const oldSrc = savedSources?.[segKey];
      ready.push((async () => {
        if (oldSrc && await sourceFresh(oldSrc, old)) {
          sources[segKey] = oldSrc;
          fresh[i] = {
            sessionId: old.sessionId || s.sessionId,
            items: old.items,
            ...(old.usedModel ? { model: old.usedModel } : {}),
            ...(old.turnState ? { turnState: old.turnState } : {}),
            ...(old.ctx ? { ctx: old.ctx } : {}),
            _reused: true,
          };
          return;
        }
        allReused = false;
        const f = await readSegment({ ...s, exclude: claimed }, home).catch(() => ({ items: [] }));
        if (f._src && f.items.length) sources[segKey] = f._src;
        fresh[i] = { ...f, items: await saveImages(dir, f.items) };
      })());
    } else {
      allReused = false;
    }
  }
  if (ready.length) await Promise.all(ready);
  for (let i = 0; i < segs.length; i++) {
    if (fresh[i]) continue;
    allReused = false;
    const f = await readSegment({ ...segs[i], exclude: claimed }, home).catch(() => ({ items: [] }));
    if (f.sessionId && !claimed.includes(f.sessionId)) claimed.push(f.sessionId);
    if (f._src && f.items.length && f.sessionId) sources[`${segs[i].harness}:${segs[i].since ?? ''}:${f.sessionId}`] = f._src;
    fresh[i] = { ...f, items: await saveImages(dir, f.items) };
  }
  const merged = segs.map((s, i) => {
    const old = savedByKey.get(`${s.harness}\0${s.since ?? ''}`);
    const f = fresh[i];
    const items = f.items.length || !old ? f.items : old.items;
    return { harness: s.harness, sessionId: f.sessionId || s.sessionId || old?.sessionId || null, since: s.since,
      model: s.model || null, usedModel: f.model || f.ctx?.model || (f.items.length ? null : old?.usedModel || null), effort: s.effort || null, handoff: !!s.handoff, ...(s.frozen ? { frozen: true } : {}), ...(f.unsupported ? { unsupported: true } : {}), ...(f.turnState ? { turnState: f.turnState } : {}), ...(f.ctx ? { ctx: f.ctx } : {}), items };
  });
  const thread = { id: meta.id, title: String(meta.title || 'New thread'), projectId: meta.projectId || null, cwd: meta.cwd || null,
    createdAt: meta.createdAt || null, segments: merged.map(({ items, unsupported, ...s }) => s) };
  const items = merged.map(s => s.items);
  const metadata = JSON.stringify(thread);
  const prior = written.get(dir);
  const canSkipSerialize = allReused && savedRec.rawHash && savedRec.segments.length === merged.length
    && (!prior || prior.metadata === metadata)
    && (prior?.threadExists || await fileExists(path.join(dir, 'thread.json')));
  if (canSkipSerialize) {
    if (!prior) {
      if (written.size >= HISTORY_CACHE_LIMIT) written.delete(written.keys().next().value);
      written.set(dir, { metadata, items, historyHash: savedRec.rawHash, threadExists: true });
    }
    return merged;
  }
  if (prior?.metadata !== metadata || !items.every((list, i) => list === prior.items[i] || (!list.length && !prior.items[i].length))) {
    if (polled && prior && Date.now() - prior.at < SAVE_EVERY) { saveLater(dir, meta, home, root); return merged; }
    const cleanSegments = merged.map(({ unsupported, ...s }) => s);
    const hasSources = Object.keys(sources).length > 0;
    const history = JSON.stringify(hasSources ? { segments: cleanSegments, sources } : { segments: cleanSegments });
    const historyHash = hashText(history);
    const unchangedOnDisk = !prior && savedRec.rawHash === historyHash && await fileExists(path.join(dir, 'thread.json'));
    // Write only what changed: a new token rewrites history.json, not thread.json (and a rename
    // the reverse). With no prior in-memory record both are (re)written, as before.
    const metaChanged = !prior || prior.metadata !== metadata;
    const histChanged = !prior || prior.historyHash !== historyHash;
    if (!unchangedOnDisk && (metaChanged || histChanged)) {
      await fs.promises.mkdir(dir, { recursive: true });
      const writes = [];
      if (metaChanged) writes.push(fs.promises.writeFile(path.join(dir, 'thread.json'), JSON.stringify(thread, null, 2)));
      if (histChanged) {
        writes.push(fs.promises.writeFile(path.join(dir, 'history.json'), history));
        if (history.length > 128 * 1024) {
          const preview = buildPreviewSegments(merged);
          if (preview) {
            writes.push(fs.promises.writeFile(path.join(dir, 'preview.json'), JSON.stringify({
              historySize: Buffer.byteLength(history),
              keys: merged.map(s => `${s.harness}:${s.since ?? ''}`),
              preview,
            })));
          }
        }
      }
      await Promise.all(writes);
      if (histChanged) try {
        const st = await fs.promises.stat(path.join(dir, 'history.json'));
        const stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
        savedHistories.delete(dir);
        savedHistories.set(dir, { stamp, size: st.size, segments: cleanSegments, sources: hasSources ? sources : null, rawHash: historyHash });
        trimSavedHistories();
      } catch {}
    }
    if (written.size >= HISTORY_CACHE_LIMIT) written.delete(written.keys().next().value);
    written.set(dir, { metadata, items, historyHash, threadExists: true, at: Date.now() });
  }
  return merged;
}

// Serialize syncs and deletes per thread folder: a delete landing mid-sync used to either
// resurrect the folder (sync rewrote it after the rm) or reject with ENOENT (rm between mkdir
// and the writes). Queued, the delete runs only once the in-flight sync has finished writing.
async function syncThread(meta = {}, home = os.homedir(), root = threadsRoot(home), polled = false) {
  return enqueueThreadDir(threadDir(meta.id, root), () => syncThreadInner(meta, home, root, polled));
}

function latestItems(segments, budget) {
  const out = segments.map(s => ({ ...s }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].items.length > budget) {
      out[i].trimmed = out[i].items.length - budget;
      out[i].items = budget ? out[i].items.slice(-budget) : [];
    }
    budget = Math.max(0, budget - out[i].items.length);
  }
  return out;
}
// Read the saved tail without waiting for the agents' transcripts or writing files.
async function threadHistoryPreview(meta, home = os.homedir(), root = threadsRoot(home)) {
  const dir = threadDir(meta.id, root);
  const segs = (Array.isArray(meta.segments) ? meta.segments : []).slice(-20);
  if (!segs.length) return null;
  // Fast path 1: already cached in memory and unchanged on disk.
  const cached = savedHistories.get(dir);
  const historyFile = path.join(dir, 'history.json');
  let historyStat = null;
  try { historyStat = await fs.promises.stat(historyFile); } catch { savedHistories.delete(dir); return null; }
  const stamp = `${historyStat.ino}:${historyStat.size}:${historyStat.mtimeMs}:${historyStat.ctimeMs}`;
  if (cached?.stamp === stamp) {
    const segments = segs.map(s => cached.segments.find(x => x.since === s.since && x.harness === s.harness) || { items: [] });
    return buildPreviewSegments(segments);
  }
  // Fast path 2: read tiny preview.json written alongside large history.json files.
  if (historyStat.size > 128 * 1024) {
    try {
      const p = JSON.parse(await fs.promises.readFile(path.join(dir, 'preview.json'), 'utf8'));
      const keys = segs.map(s => `${s.harness}:${s.since ?? ''}`);
      if (p && p.historySize === historyStat.size && Array.isArray(p.keys) && p.keys.length === keys.length
        && p.keys.every((k, i) => k === keys[i]) && Array.isArray(p.preview)) {
        return p.preview;
      }
    } catch {}
  }
  const saved = (await readSavedRecord(dir)).segments;
  const segments = segs.map(s => saved.find(x => x.since === s.since && x.harness === s.harness) || { items: [] });
  return buildPreviewSegments(segments);
}

const historyReads = new Map();
// What an item looked like when it was last sent. Items are updated in place (a tool's output, a subagent's latest
// step), so nested objects are kept as JSON; a diff (files) never changes once set.
const itemSnap = it => {
  const o = {};
  for (const k in it) { const v = it[k]; o[k] = v && typeof v === 'object' && k !== 'files' ? JSON.stringify(v) : v; }
  return o;
};
const sameSnap = (a, b) => {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(k => k in a && (a[k] === b[k]
    || (k === 'files' && JSON.stringify(a[k]) === JSON.stringify(b[k]))));
};
// For each item, the revision it last changed in: a reader that has revision R only needs the items changed since.
function trackItems(prev, merged, rev) {
  const shape = JSON.stringify(merged.map(s => [s.harness, s.since ?? null]));
  const from = prev?.shape === shape ? prev : null;
  return { shape, since: from ? from.since : rev, track: merged.map((s, i) => s.items.map((it, j) => {
    const snap = itemSnap(it), old = from?.track[i][j];
    return old && sameSnap(old.snap, snap) ? old : { snap, rev };
  })) };
}
async function threadHistoryWithRev(meta, home = os.homedir(), root = threadsRoot(home), polled = false) {
  const key = JSON.stringify([root, home, meta]);
  if (historyReads.has(key)) return historyReads.get(key);
  const result = syncThread(meta, home, root, polled).then(merged => {
    const dir = threadDir(meta.id, root);
    const prev = latestHistoryCache.get(dir);
    const items = merged.map(s => s.items);
    const segMeta = merged.map(s => `${s.sessionId || ''}|${s.usedModel || ''}|${s.turnState?.status || ''}|${s.turnState?.at || ''}|${s.ctx?.used || 0}|${s.ctx?.max || 0}`).join(';');
    if (prev && prev.metaKey === key && prev.segMeta === segMeta
      && prev.items.length === items.length && prev.items.every((list, i) => list === items[i])) {
      return { rev: prev.rev, segments: prev.segments };
    }
    const segments = merged;
    const rev = ++historyRevSeq;
    if (latestHistoryCache.size >= HISTORY_CACHE_LIMIT) latestHistoryCache.delete(latestHistoryCache.keys().next().value);
    latestHistoryCache.set(dir, { rev, metaKey: key, segMeta, items, segments, ...trackItems(prev, segments, rev) });
    return { rev, segments };
  }).finally(() => historyReads.delete(key));
  historyReads.set(key, result);
  return result;
}
async function threadHistory(meta, home = os.homedir(), root = threadsRoot(home)) {
  return (await threadHistoryWithRev(meta, home, root)).segments;
}
// rev: the revision the caller has, or { rev, patch: true } when it kept that revision's segments. It then gets
// patch: each segment without its items, plus how many it has now and the [index, item] pairs that changed.
async function threadHistorySince(meta, have, home = os.homedir(), root = threadsRoot(home)) {
  const rev = have && typeof have === 'object' ? have.rev : have;
  const res = await threadHistoryWithRev(meta, home, root, !!rev);
  if (rev && res.rev === rev) return { unchanged: true, rev: res.rev };
  const cur = have?.patch && latestHistoryCache.get(threadDir(meta.id, root));
  if (!cur || cur.rev !== res.rev || !(rev >= cur.since)) return res;
  return { rev: res.rev, patch: res.segments.map(({ items, ...s }, i) => ({ ...s, count: items.length,
    changed: items.flatMap((it, j) => cur.track[i][j].rev > rev ? [[j, it]] : []) })) };
}

// Live state of one subagent call, used by that subagent's own thread view to show its working row. Reuses the
// parent's history (which already carries the call's status and latest step), without sending all its items.
async function subagentStatus(meta, call, home = os.homedir()) {
  if (!call || !meta) return null;
  try {
    const segments = await threadHistory(meta, home);
    const a = segments.flatMap(s => s.items || []).find(x => x.role === 'tool' && (x.agent?.toolUseId === call || (x.agent?.harness && x.agent.sessionId === call)))?.agent; // (a delegated run opened from the Background tray is known by its session)
    return a ? { status: a.status, since: a.since || null, last: a.last || null } : null;
  } catch { return null; }
}

// What the next agent is told about the history file. One list, so the wording is easy to tune.
const HANDOFF_INSTRUCTIONS = [
  'This is the conversation so far in this TerminalVibe thread, from earlier coding agents. Treat it as your own memory: the user is continuing the same work with you.',
  'Use it silently: never tell the user you read it, never recap or summarize it, and never comment on how much or how little it contains.',
  "Answer the user's latest message directly; bring in earlier details only when they matter for it.",
];
const xml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = s => xml(s).replace(/"/g, '&quot;');

// Full history as XML, so the next agent of the thread starts with the whole context.
async function writeHandoff(meta = {}, home = os.homedir(), root = threadsRoot(home)) {
  const names = meta.names || {};
  const merged = await syncThread(meta, home, root);
  let out = `<terminalvibe_handoff project="${attr(meta.cwd || 'unknown')}">\n<instructions>\n${HANDOFF_INSTRUCTIONS.map(l => '- ' + l).join('\n')}\n</instructions>\n<conversation>\n`;
  for (const s of merged) {
    out += `<session agent="${attr(names[s.harness] || s.harness)}"${s.model && s.model !== 'default' ? ` model="${attr(s.model)}"` : ''}${s.unsupported && !s.items.length ? ' transcript="unavailable"' : ''}>\n`;
    for (const it of s.items) {
      if (it.role === 'thinking') continue; // the previous agent's private reasoning stays out of the handoff
      // So does an agent reading an earlier handoff file (plumbing; the chat itself shows that step).
      if (it.role === 'tool' && /[\\/]\.terminalvibe[\\/](?:threads[\\/][^\\/]+[\\/]handoff\.(?:xml|md)|handoffs[\\/])/i.test(it.summary || '')) continue;
      out += it.role === 'tool'
        ? `<tool name="${attr(it.name)}"${it.error ? ' failed="true"' : ''}>${xml(it.summary)}</tool>\n`
        : `<message role="${it.role}">\n${xml(it.text)}\n${(it.images || []).map(p => `<image path="${attr(p)}"/>\n`).join('')}</message>\n`;
    }
    out += '</session>\n';
  }
  out += '</conversation>\n</terminalvibe_handoff>\n';
  const file = path.join(threadDir(meta.id, root), 'handoff.xml');
  await fs.promises.writeFile(file, out);
  return file;
}

// Fork: a new thread whose history is the parent's, up to and including one message.
// Its sessions are frozen copies (see syncThread); pasted images are copied into its own folder,
// so deleting the parent never breaks the fork. Returns the fork's segments for the renderer.
async function forkThread({ meta, seg, item, id, title } = {}, home = os.homedir(), root = threadsRoot(home)) {
  const dir = threadDir(id, root);
  if (id === meta?.id) throw new Error('Invalid thread id');
  const merged = await syncThread(meta, home, root);
  seg = Number(seg); item = Number(item);
  if (!Number.isInteger(seg) || !Number.isInteger(item) || !merged[seg] || item < 0 || item >= merged[seg].items.length) throw new Error('Invalid fork point');
  await fs.promises.mkdir(path.join(dir, 'images'), { recursive: true });
  // One copy per file: sessions share an image's file, and two copies at once to one target fail on Windows (EBUSY).
  const copies = new Map();
  const copyImages = async it => {
    if (!it.images?.length) return it;
    const images = [];
    for (const src of it.images) {
      const dst = path.join(dir, 'images', path.basename(src));
      if (!copies.has(dst)) copies.set(dst, fs.promises.copyFile(src, dst).then(() => true, () => false));
      if (await copies.get(dst)) images.push(dst); // a missing image drops its preview only
    }
    return { ...it, images };
  };
  const segments = await Promise.all(merged.slice(0, seg + 1).map(async (s, i) =>
    ({ ...s, frozen: true, items: await Promise.all((i === seg ? s.items.slice(0, item + 1) : s.items).map(copyImages)) })));
  const thread = { id, title: String(title || 'Fork'), projectId: meta.projectId || null, cwd: meta.cwd || null, createdAt: Date.now(),
    forkOf: { id: meta.id, seg, item }, segments: segments.map(({ items, unsupported, ...s }) => s) };
  await fs.promises.writeFile(path.join(dir, 'thread.json'), JSON.stringify(thread, null, 2));
  await fs.promises.writeFile(path.join(dir, 'history.json'), JSON.stringify({ segments: segments.map(({ unsupported, ...s }) => s) }));
  return segments.map(({ items, ...s }) => s);
}

// Deleting a thread deletes its folder; the agents' own transcripts stay.
async function deleteThread(id, home = os.homedir(), root = threadsRoot(home)) {
  const dir = threadDir(id, root);
  // Queued behind any in-flight sync of this folder (see syncThread): caches are cleared and the
  // folder removed only after that sync settled, so it cannot rewrite/re-cache a deleted thread.
  return enqueueThreadDir(dir, async () => {
    clearTimeout(lateSaves.get(dir)?.timer); lateSaves.delete(dir); // or a late save would bring the folder back
    written.delete(dir);
    savedHistories.delete(dir);
    latestHistoryCache.delete(dir);
    await fs.promises.rm(dir, { recursive: true, force: true });
    return true;
  });
}

// Full-text search across all saved thread histories. Uses in-memory savedHistories when warm,
// and pre-filters raw JSON text before JSON.parse so scanning dozens of threads stays fast.
function makeSearchSnippet(text, idx, len) {
  const flat = String(text || '').replace(/\s+/g, ' ');
  const start = Math.max(0, idx - 42);
  const end = Math.min(flat.length, idx + len + 76);
  let out = flat.slice(start, end).trim();
  if (start > 0) out = '…' + out;
  if (end < flat.length) out = out + '…';
  return out;
}
function scanThreadSegments(segments, needle) {
  let matches = 0, best = null, bestRank = 99;
  const roleRank = { user: 0, assistant: 1, tool: 2, thinking: 3, event: 4 };
  for (const seg of segments || []) {
    for (const it of seg?.items || []) {
      if (!it || it.role === 'usage') continue;
      const fields = it.role === 'tool'
        ? [it.summary, it.detail, it.output, it.name]
        : [it.text];
      for (const raw of fields) {
        if (typeof raw !== 'string' || !raw) continue;
        const flat = raw.replace(/\s+/g, ' ');
        const lower = flat.toLowerCase();
        let pos = lower.indexOf(needle);
        if (pos === -1) continue;
        const rank = roleRank[it.role] ?? 5;
        if (!best || rank < bestRank) {
          best = { role: it.role, snippet: makeSearchSnippet(flat, pos, needle.length) };
          bestRank = rank;
        }
        while (pos !== -1) {
          matches++;
          if (matches >= 99) break;
          pos = lower.indexOf(needle, pos + needle.length);
        }
      }
    }
  }
  return matches ? { matches, role: best.role, snippet: best.snippet } : null;
}
async function searchThreads(query, threadIds = null, home = os.homedir(), root = threadsRoot(home)) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [];
  await Promise.all([...lateSaves.values()].map(s => s.save()));
  let ids = Array.isArray(threadIds) ? threadIds.filter(Boolean).map(String) : null;
  if (!ids) {
    try {
      const ents = await fs.promises.readdir(root, { withFileTypes: true });
      ids = ents.filter(e => e.isDirectory()).map(e => e.name);
    } catch { return []; }
  }
  const results = [];
  const CONCURRENCY = 12;
  let cursor = 0;
  async function worker() {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      const dir = threadDir(id, root);
      let segments = null;
      const cached = savedHistories.get(dir);
      if (cached?.segments) {
        segments = cached.segments;
      } else {
        try {
          const raw = await fs.promises.readFile(path.join(dir, 'history.json'), 'utf8');
          if (!raw.toLowerCase().includes(needle)) continue;
          const data = JSON.parse(raw);
          segments = (Array.isArray(data?.segments) ? data.segments : [])
            .filter(s => s && typeof s === 'object' && !Array.isArray(s))
            .map(s => ({ ...s, items: Array.isArray(s.items) ? s.items : [] }));
        } catch { continue; }
      }
      const hit = scanThreadSegments(segments, needle);
      if (hit) results.push({ id, ...hit });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
  return results.slice(0, 60);
}

module.exports = { detectAgents, saveThreadAttachment, syncThread, threadHistory, threadHistorySince, threadHistoryPreview, searchThreads, subagentStatus, writeHandoff, forkThread, deleteThread, toolSummary, toolOutput, parseClaude, parseCodex, parseAcp, acpFile, fileChange, openCodeFiles, openCodeDbPath };

if (require.main === module) {
  const assert = require('assert');
  // Context windows: 1M for current models, 200k for Haiku 4.5 and pre-4.6 models, and never below a prompt that outgrew 200k.
  for (const [m, w] of [['claude-opus-5-5', 1e6], ['claude-haiku-5-5', 1e6], ['claude-opus-4-6', 1e6], ['claude-haiku-4-5-20251001', 2e5],
    ['claude-sonnet-4-5-20250929', 2e5], ['claude-opus-4-1-20250805', 2e5], ['claude-sonnet-4-20250514', 2e5], ['claude-sonnet-4-5[1m]', 1e6]]) assert.strictEqual(claudeWindow(m), w, m);
  // Compacted: the meter reads what is left, and the typed /compact comes before its line.
  const compacted = parseClaude([
    { type: 'assistant', message: { model: 'claude-opus-5-6', content: 'Done', usage: { input_tokens: 5, cache_read_input_tokens: 800000 } } },
    { type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 12000 } },
    { type: 'user', isCompactSummary: true, message: { content: 'Summary' } },
    { type: 'user', message: { content: '<command-name>/compact</command-name>\n<command-args></command-args>' } },
  ].filter(r => isClaudeRow(JSON.stringify(r))));
  assert.deepStrictEqual(compacted.map(m => m.kind || m.text), ['Done', '/compact', 'compact']);
  assert.strictEqual(claudeContext(compacted.last).used, 12000);
  const ctx = claudeContext({ model: 'claude-haiku-4-5', input: 5, cacheRead: 210000, cacheWrite: 0, output: 10 });
  assert.deepStrictEqual([ctx.used, ctx.max], [210015, 1e6]);
  const items = parseClaude([
    { type: 'assistant', message: { model: 'claude-opus-5-5', content: [], usage: { input_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50, output_tokens: 30 } } },
    { type: 'cost-state', totalCostUSD: 1.5, modelUsage: { 'claude-opus-5-5': { inputTokens: 10, outputTokens: 30, cacheReadInputTokens: 1000, cacheCreationInputTokens: 50 } } },
  ]);
  assert.deepStrictEqual(items.session, { input: 10, cacheRead: 1000, cacheWrite: 50, output: 30, cost: 1.5 });
  assert.strictEqual(claudeContext(items.last, items.session).used, 1082);
  const agy = parseAgyContext([
    { type: 'USER_INPUT', content: 'hi' },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 13000, cache_read_tokens: 0, output_tokens: 200 },
    { type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 2500, cache_read_tokens: 13200, output_tokens: 300 },
  ]);
  assert.deepStrictEqual(agy, {
    used: 16000, max: 1048576, model: 'gemini-4-neon-high',
    last: { input: 2500, cacheRead: 13200, cacheWrite: 0, output: 300 },
    session: { input: 15500, cacheRead: 13200, cacheWrite: 0, output: 500, cost: null },
  });
  const acp = parseAcp([
    { role: 'user', text: 'hi' },
    { role: 'usage', used: 13254, max: 1048576, model: 'gemini-4-neon' },
    { role: 'usage', turn: { input: 13235, cacheRead: 0, cacheWrite: 0, output: 19 }, max: 1048576, model: 'gemini-4-neon' },
    { role: 'assistant', text: 'ok' },
  ]);
  assert.deepStrictEqual(acp.ctx, {
    used: 13254, max: 1048576, model: 'gemini-4-neon',
    last: { input: 13235, cacheRead: 0, cacheWrite: 0, output: 19 },
    session: { input: 13235, cacheRead: 0, cacheWrite: 0, output: 19, cost: null },
  });
  console.log('threads: ok');
}
