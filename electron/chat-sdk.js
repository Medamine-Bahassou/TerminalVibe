// Chat agents driven through their structured protocols instead of a terminal:
//  - Claude Code in headless stream-json mode (`claude -p --input-format stream-json --output-format stream-json`,
//    permission prompts answered over stdio: the protocol the Claude Agent SDK speaks);
//  - Codex through `codex app-server` (JSON-RPC over stdio, the interface its IDE extension uses).
// One process per Chat tab (key = the tab id). Both run on the user's own installed CLI and login.
// The renderer still reads the conversation from the agents' transcripts; this module only starts
// sessions, sends messages, and turns each protocol into the same few events:
//   session {sessionId} · busy · idle {error?} · ask {ask} · ask-done {id} · mode {mode} · exit {error?}
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { OPENUI_BRIEF, ORCHESTRATION_INSTRUCTIONS, subagentRules } = require('./delegate-mcp'); // Codex gets the orchestration + OpenUI briefs as developer instructions

const ASK_INPUT = 'Type something';
const skillReferences = text => text.matchAll(/(?:^|[\s([{])\$([\w:.-]+?)(?=$|[\s,!?;)\]}]|\.(?=$|\s))/g);
function expandSlashSkill(text, references, skills) {
  const first = references.find(match => skills.some(skill => skill.name === match[1]));
  if (!first) return text;
  // The whole message as args, $skill included: the transcript then still holds what was typed (threads.js shows it once).
  return '/' + first[1] + ' ' + text;
}
function appendSkillPaths(text, references, skills) {
  const byName = new Map((skills || []).filter(s => s?.name && s?.path).map(s => [s.name, s.path]));
  const seen = new Set(), notes = [];
  for (const m of references) {
    const name = m[1], p = byName.get(name);
    if (!p || seen.has(name)) continue;
    seen.add(name);
    notes.push(`"${name}" (${p})`);
  }
  return notes.length ? `${text}\n\n(Read and follow the skill${notes.length > 1 ? 's' : ''} ${notes.join(', ')}.)` : text;
}

// A Windows npm shim (.cmd) can't be spawned directly. It wraps `node <script>`: run that instead, so
// arguments (JSON settings, paths) are passed as-is, never re-parsed by cmd.exe.
// For @openai/codex, skip `node codex.js` too and launch the native codex.exe directly: codex.js spawns
// codex.exe without windowsHide, which flashes a console window when launched from a GUI app on Windows.
function resolveCodexNativeExe(script, arch = process.arch, exists = fs.existsSync) {
  if (!/[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/i.test(script)) return null;
  const target = arch === 'arm64' ? ['codex-win32-arm64', 'aarch64-pc-windows-msvc'] : ['codex-win32-x64', 'x86_64-pc-windows-msvc'];
  const pkgRoot = path.win32.dirname(path.win32.dirname(script));
  const scopeDir = path.win32.dirname(pkgRoot);
  for (const base of [
    path.win32.join(pkgRoot, 'node_modules', '@openai', target[0], 'vendor'),
    path.win32.join(scopeDir, target[0], 'vendor'),
    path.win32.join(pkgRoot, 'vendor'),
  ]) {
    const exe = path.win32.join(base, target[1], 'bin', 'codex.exe');
    if (exists(exe)) return exe;
  }
  return null;
}
function resolveLaunch(bin, args, platform = process.platform, readFile = f => fs.readFileSync(f, 'utf8'), exists = fs.existsSync) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return { file: bin, args };
  try {
    // Skip the shim's own `IF EXIST "%dp0%\node.exe"` probe: that's the interpreter, not the target.
    const m = /"%dp0%\\(?!node\.exe")([^"]+\.(js|cjs|mjs|exe))"/i.exec(readFile(bin));
    const target = m && path.win32.join(path.win32.dirname(bin), m[1]);
    // Newer packages (opencode-ai) ship a native binary behind the shim: run it directly.
    if (m) {
      if (m[2].toLowerCase() === 'exe') return { file: target, args };
      const native = resolveCodexNativeExe(target, process.arch, exists);
      return native ? { file: native, args } : { file: 'node', args: [target, ...args] };
    }
  } catch {}
  return null;
}

// ── Asks: a question with choices the chat shows in its answer tray ──
// options: [{ label, desc, input? (free text), submit? }], multi: checkboxes + Submit.
const short = (s, n = 400) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function toolSummary(name, input = {}) {
  if (input.command) return [short(input.command)];
  if (input.file_path || input.notebook_path || input.path) return [input.file_path || input.notebook_path || input.path];
  if (input.url) return [input.url];
  if (input.pattern) return [input.pattern];
  const json = JSON.stringify(input);
  return json && json !== '{}' ? [short(json, 300)] : [];
}
// Claude Code's AskUserQuestion: one tray per question, answered in turn.
function claudeQuestionAsk(q) {
  return {
    question: q.question || q.header || 'Claude has a question', header: q.question ? q.header || '' : '', detail: [], multi: !!q.multiSelect,
    options: [...(q.options || []).map(o => ({ label: String(o.label), desc: o.description || '' })), { label: ASK_INPUT, desc: '', input: true },
      ...(q.multiSelect ? [{ label: 'Submit', submit: true }] : [])],
  };
}
// Structured tool-call questions (Antigravity `ask_question`, ZCode `AskUserQuestion`, etc.).
const ASK_QUESTION_TOOL = /^(?:ask_question|ask_user_question|AskUserQuestion)$/i;
function extractToolQuestions(input) {
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { return null; } }
  if (!input || typeof input !== 'object') return null;
  const raw = Array.isArray(input.questions) ? input.questions : input.question ? [input] : null;
  if (!raw?.length) return null;
  const out = [];
  for (const q of raw) {
    if (!q || typeof q !== 'object') continue;
    const question = String(q.question || q.prompt || '').trim();
    const header = q.header ? String(q.header).trim() : '';
    const multiSelect = Boolean(q.is_multi_select ?? q.multiSelect ?? q.multiple);
    const options = (Array.isArray(q.options) ? q.options : []).map(o => {
      if (typeof o === 'string') return { label: o.trim(), description: '' };
      if (o && typeof o === 'object') return { label: String(o.label ?? o.name ?? o.value ?? '').trim(), description: String(o.description ?? o.desc ?? '') };
      return null;
    }).filter(o => o && o.label);
    if (!question && !header && !options.length) continue;
    out.push({ question, header, multiSelect, options });
  }
  return out.length ? out : null;
}
function toolQuestionAsk(q, index, total, fallback) {
  const header = q.header || (total > 1 ? `Question ${index + 1} of ${total}` : '');
  return claudeQuestionAsk({ question: q.question || q.header || fallback, header, multiSelect: q.multiSelect, options: q.options });
}
function formatQuestionAnswers(questions, answers) {
  if (questions.length <= 1) return String(answers[0] ?? '').trim();
  return questions.map((q, i) => `${i + 1}. ${q.question || q.header || `Question ${i + 1}`}: ${answers[i] ?? ''}`).join('\n').trim();
}
// A tool waiting for permission.
function claudePermissionAsk(req) {
  const name = req.display_name || req.tool_name;
  if (req.tool_name === 'ExitPlanMode') {
    return { question: 'Start with this plan?', detail: String(req.input?.plan || '').split('\n').filter(Boolean).slice(0, 6).map(l => short(l, 200)),
      options: [{ label: 'Yes, start' }, { label: 'No, keep planning' }] };
  }
  return {
    question: `Allow ${name}?`, detail: [...(req.description && req.description !== name ? [short(req.description, 200)] : []), ...toolSummary(name, req.input),
      ...(req.decision_reason ? [short(req.decision_reason, 300)] : [])],
    options: [{ label: 'Yes' }, ...(req.permission_suggestions?.length ? [{ label: "Yes, and don't ask again" }] : []), { label: 'No' }],
  };
}
// Codex approvals: the choices it offers (availableDecisions), in its words.
const CODEX_DECISIONS = { accept: 'Yes', acceptForSession: 'Yes, for this session', decline: 'No', cancel: 'No, and stop' };
function codexDecisions(params) {
  const list = params.availableDecisions?.length ? params.availableDecisions : ['accept', 'acceptForSession', 'decline', 'cancel'];
  return list.map(d => typeof d === 'string' ? { label: CODEX_DECISIONS[d] || d, decision: d }
    : d.acceptWithExecpolicyAmendment ? { label: "Yes, and don't ask again for this command", decision: d } : null).filter(Boolean);
}
function codexAsk(method, params) {
  if (method === 'item/commandExecution/requestApproval') {
    const d = codexDecisions(params);
    return { ask: { question: short(params.reason || 'Run this command?', 300), detail: [short(params.command || ''), ...(params.cwd ? [params.cwd] : [])].filter(Boolean), options: d.map(x => ({ label: x.label })) },
      answer: i => ({ decision: d[i]?.decision ?? 'decline' }) };
  }
  if (method === 'item/fileChange/requestApproval') {
    const d = ['accept', 'acceptForSession', 'decline', 'cancel'].map(x => ({ label: CODEX_DECISIONS[x], decision: x }));
    return { ask: { question: short(params.reason || 'Allow these file changes?', 300), detail: params.grantRoot ? [params.grantRoot] : [], options: d.map(x => ({ label: x.label })) },
      answer: i => ({ decision: d[i]?.decision ?? 'decline' }) };
  }
  if (method === 'item/permissions/requestApproval') {
    return { ask: { question: short(params.reason || 'Grant Codex extra permissions?', 300), detail: [short(JSON.stringify(params.permissions || {}), 300)], options: [{ label: 'Yes, for this turn' }, { label: 'No' }] },
      answer: i => ({ permissions: i === 0 ? params.permissions || {} : {}, scope: 'turn' }) };
  }
  if (method === 'mcpServer/elicitation/request') {
    return { ask: { question: short(params.message || params.request?.message || 'An MCP server asks for confirmation', 300), detail: [], options: [{ label: 'Accept' }, { label: 'Decline' }] },
      answer: i => i === 0 ? { action: 'accept', content: {} } : { action: 'decline' } };
  }
  return null;
}

// Codex: the chat's permission pick as a thread sandbox mode / approval policy, and as a turn's sandbox policy.
function codexAccess(access) {
  if (access === 'full') return { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } };
  if (access === 'read-only') return { approvalPolicy: 'on-request', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
  if (access === 'workspace-write') return { approvalPolicy: 'on-request', sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeSlashTmp: false, excludeTmpdirEnvVar: false } };
  // Ask first must override inherited config and previous full-access turns.
  // Reads stay available; writes require explicit escalation/approval.
  return { approvalPolicy: 'on-request', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
}
// Per-turn settings for Codex (it takes them on every turn/start, no restart).
function codexTurnParams(o = {}) {
  const a = codexAccess(o.access);
  return { ...(o.model && o.model !== 'default' ? { model: o.model } : {}), ...(o.effort && o.effort !== 'default' ? { effort: o.effort } : {}),
    ...(a.approvalPolicy ? { approvalPolicy: a.approvalPolicy, sandboxPolicy: a.sandboxPolicy } : {}), ...(o.serviceTier ? { serviceTier: o.serviceTier } : {}) };
}
const CLAUDE_MODE = access => access === 'default' || !access ? 'manual' : access;
const DELEGATE_TOOL = /terminalvibe[._]+delegate_task$/; // delegate-mcp.js as each agent names it
// A delegate call's arguments, as an object: some harnesses stream them as a JSON string.
const delegateInputOf = input => { if (typeof input === 'string') { try { return JSON.parse(input); } catch { return {}; } } return input && typeof input === 'object' ? input : {}; };
const delegateShaped = input => typeof delegateInputOf(input).prompt === 'string' && !!delegateInputOf(input).prompt.trim();

class Session {
  constructor(key, harness, emit) {
    // A stopped session says nothing more: its exit must not reach the session replacing it in the same tab.
    this.key = key; this.harness = harness; this.emit = (type, data = {}) => { if (!this.silent) emit(key, { type, ...data }); };
    this.proc = null; this.alive = false; this.busy = false; this.sessionId = null;
    this.asks = new Map(); this.askSeq = 0; this.stderr = '';
  }
  launch(file, args, cwd, env) {
    const launch = resolveLaunch(file, args);
    if (!launch) throw Error(`Cannot run ${file}`);
    this.proc = spawn(launch.file, launch.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.alive = true;
    let buf = '';
    this.proc.stdout.on('data', d => {
      buf += d;
      // Scan with a cursor and slice the remainder once per chunk: slicing per line
      // re-slices (and can flatten) the whole buffer for every line in a burst chunk.
      let start = 0;
      for (let i; (i = buf.indexOf('\n', start)) >= 0;) {
        const line = buf.slice(start, i).trim(); start = i + 1;
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        try { this.onMessage(msg); } catch (err) { console.error('[chat-sdk]', err); }
      }
      if (start) buf = buf.slice(start);
      if (buf.length > 16 * 1024 * 1024) buf = buf.slice(-16 * 1024 * 1024); // a CLI streaming without newlines must not grow this without bound
    });
    this.proc.stderr.on('data', d => { this.stderr = (this.stderr + d).slice(-4000); });
    this.proc.stdin.on('error', () => {});
    // An exit is an error when it failed (code), was killed (signal: a crash) or cut a turn short; a clean idle exit isn't.
    const gone = (code, error, signal) => {
      if (!this.alive) return;
      const midTurn = this.busy;
      this.alive = false; this.busy = false; this.asks.clear();
      const why = error || (code ? this.stderr.trim().split('\n').slice(-3).join('\n') || `exited with code ${code}`
        : signal ? `crashed (${signal})` : midTurn ? 'exited in the middle of a turn' : null);
      try { if (midTurn) this.onCrash?.(why); } catch (err) { console.error('[chat-sdk]', err); }
      this.rejectPending?.(Error(why || 'The agent exited'));
      this.emit('exit', { code, error: why, midTurn });
    };
    this.proc.on('exit', (code, signal) => gone(code, null, signal));
    this.proc.on('error', err => gone(1, err.message));
  }
  write(obj) { if (this.alive) this.proc.stdin.write(JSON.stringify(obj) + '\n'); }
  // The agent is summarizing its context (asked with /compact, or on its own when it fills up).
  setCompacting(on) { if (!!this.compacting === on) return; this.compacting = on; this.emit('compacting', { on }); }
  setBusy(busy, extra) { if (!busy) this.setCompacting(false); if (this.busy === busy && !extra) return; this.busy = busy; this.emit(busy ? 'busy' : 'idle', extra); }
  addAsk(ask, resolve) {
    const id = String(++this.askSeq);
    this.asks.set(id, { ...ask, resolve });
    this.emit('ask', { ask: { id, question: ask.question, ...(ask.header ? { header: ask.header } : {}), detail: ask.detail || [], multi: !!ask.multi, options: ask.options } });
    return id;
  }
  // answer: { index } (a choice), { indices } (multi-select Submit), { text } (typed answer).
  respond(id, answer) {
    const a = this.asks.get(id);
    if (!a) return false;
    this.asks.delete(id);
    this.emit('ask-done', { id });
    a.resolve(answer || {});
    return true;
  }
  stop() {
    this.silent = true;
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch {}
    const p = this.proc;
    setTimeout(() => { try { if (p.exitCode === null) p.kill(); } catch {} }, 1500);
  }
}

class ClaudeSession extends Session {
  steers = new Set(); // uuids of messages sent mid-turn that Claude has not taken in yet
  // Something lives only in this process (a schedule, another MCP server's state, a worktree it moved into, an "allow for
  // this session"): --resume would not bring it back, so app.js never puts this chat's idle agent to sleep.
  hold() { if (!this.held) { this.held = true; this.emit('hold'); } }
  start({ bin, cwd, env, argv, access, extraArgs = [] }) {
    // The chat's own flags (model, effort, session, settings) plus headless mode; permission prompts come back over
    // stdio. Full access can be switched on later in the session (a pick in the chat is the user's consent).
    this.launch(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages',
      '--permission-prompt-tool', 'stdio', '--allow-dangerously-skip-permissions', ...argv.filter((x, i, a) => x !== '--permission-mode' && a[i - 1] !== '--permission-mode'),
      '--permission-mode', CLAUDE_MODE(access), ...extraArgs], cwd, env);
    this.access = access;
    this.cwd = cwd;
    this.env = env;
    this.control({ subtype: 'initialize' });
    return Promise.resolve({ ok: true });
  }
  control(request) { this.write({ type: 'control_request', request_id: `tv-${++this.askSeq}`, request }); }
  onMessage(m) {
    // Which tool started a background task (task_started carries only its tool_use_id): remember the names so a
    // backgrounded Agent/Task can be told apart from a backgrounded command when the tray offers to open it.
    if (m.type === 'assistant') for (const b of m.message?.content || []) {
      if (b?.type !== 'tool_use' || !b.id) continue;
      (this.toolNames ||= new Map()).set(b.id, String(b.name || ''));
      if (this.toolNames.size > 512) this.toolNames.delete(this.toolNames.keys().next().value);
      if (/^(Cron|ScheduleWakeup|Monitor|EnterWorktree|mcp__(?!terminalvibe__))/.test(b.name || '')) this.hold();
    }
    if (m.type === 'system' && m.subtype === 'init' && m.session_id && m.session_id !== this.sessionId) { this.sessionId = m.session_id; this.emit('session', { sessionId: m.session_id }); }
    if (m.type === 'system' && m.subtype === 'status' && m.status === 'requesting') this.setBusy(true);
    if (m.type === 'system' && m.subtype === 'status') {
      if (m.status === 'compacting') this.setBusy(true);
      this.setCompacting(m.status === 'compacting');
    }
    if (m.type === 'assistant') this.setBusy(true);
    // Claude echoes each input once it takes it in. A steer that came too late for the running turn becomes its own
    // turn after this result, so the session stays busy until every steer is taken (else the queue sends early).
    if (m.type === 'user' && m.isReplay) this.steers.delete(m.uuid);
    if (m.type === 'result' && m.is_error) this.steers.clear();
    // A turn the user stopped ends with an error result (Claude Code's "[ede_diagnostic] … stop_reason=null"): that's
    // the stop, already shown as "Interrupted", not a failure to report.
    const stopped = m.type === 'result' && this.stopping;
    if (m.type === 'result') this.stopping = false;
    if (m.type === 'result' && !this.steers.size) this.setBusy(false, m.is_error && !stopped ? { error: String(m.result || (m.errors || []).join('\n') || m.subtype) } : {});
    this.trackTasks(m);
    if (m.type === 'control_request') this.onControl(m);
  }
  // Background tasks Claude started (run_in_background, Monitor…). Claude itself starts a new turn when one ends; the
  // chat shows them meanwhile (description, elapsed, output, Stop).
  tasks = new Map();
  trackTasks(m) {
    let changed = false;
    if (m.type === 'system' && m.subtype === 'task_started' && m.is_backgrounded !== false && m.task_id) {
      const toolName = this.toolNames?.get(m.tool_use_id);
      this.tasks.set(m.task_id, { id: m.task_id, description: String(m.description || 'Background task'), startedAt: Date.now(), toolUseId: m.tool_use_id || null, output: null,
        kind: toolName === 'Agent' || toolName === 'Task' ? 'subagent' : toolName ? 'shell' : null, sessionId: this.sessionId || null });
      changed = true;
    } else if (m.type === 'user' && Array.isArray(m.message?.content) && this.tasks.size) {
      // The task's output file is only named in its tool result ("Output is being written to: <path>").
      // With no background task tracked there is nothing to match: skip building every block's text.
      for (const c of m.message.content) {
        const task = c?.type === 'tool_result' && [...this.tasks.values()].find(t => t.toolUseId === c.tool_use_id);
        const text = typeof c?.content === 'string' ? c.content : Array.isArray(c?.content) ? c.content.map(x => x?.text || '').join('') : '';
        const file = task && /Output is being written to: (.+?)(?:\.\s|\s*$)/m.exec(text)?.[1];
        if (file) { task.output = file; changed = true; }
      }
    } else if (m.type === 'system' && m.subtype === 'task_notification' && this.tasks.delete(m.task_id)) changed = true;
    else if (m.type === 'system' && m.subtype === 'task_updated' && m.patch?.status && m.patch.status !== 'running' && this.tasks.delete(m.task_id)) changed = true;
    else if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
      const live = new Set((m.tasks || []).map(t => t.task_id));
      for (const id of this.tasks.keys()) if (!live.has(id)) { this.tasks.delete(id); changed = true; }
    }
    if (changed) this.emit('tasks', { tasks: [...this.tasks.values()] });
  }
  stopTask(id) { if (this.tasks.has(id)) this.control({ subtype: 'stop_task', task_id: id }); }
  onControl(m) {
    const reply = response => this.write({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
    // Stop pressed while this request is open: refuse it and end the turn, so Claude Code stops waiting on it.
    const stopped = () => reply({ behavior: 'deny', message: 'The user stopped this turn.', interrupt: true });
    const req = m.request || {};
    if (req.subtype !== 'can_use_tool') {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: `Unsupported request: ${req.subtype}` } });
      return;
    }
    if (req.tool_name === 'AskUserQuestion') {
      const questions = req.input?.questions || [], answers = {};
      const next = i => {
        if (i >= questions.length) { reply({ behavior: 'allow', updatedInput: { ...req.input, questions, answers } }); return; }
        const q = questions[i], ask = claudeQuestionAsk(q);
        const id = this.addAsk(ask, a => {
          const labels = (a.indices || []).map(k => ask.options[k]?.label).filter(Boolean);
          answers[q.question] = a.text != null ? a.text : q.multiSelect ? labels.join(', ') : ask.options[a.index]?.label ?? '';
          next(i + 1);
        });
        this.asks.get(id).cancel = stopped;
      };
      next(0);
      return;
    }
    const ask = claudePermissionAsk(req);
    const id = this.addAsk(ask, a => {
      const label = ask.options[a.index]?.label;
      if (req.tool_name === 'ExitPlanMode') {
        if (label === 'Yes, start') {
          reply({ behavior: 'allow', updatedInput: req.input });
          // Leaving plan mode: back to asking first, as Claude Code does after a plan is approved.
          this.setAccess('default'); this.emit('mode', { mode: 'default' });
        } else reply({ behavior: 'deny', message: a.text || 'The user wants to keep planning. Refine the plan.' });
        return;
      }
      if (label === 'Yes') reply({ behavior: 'allow', updatedInput: req.input });
      else if (label === "Yes, and don't ask again") { this.hold(); reply({ behavior: 'allow', updatedInput: req.input, updatedPermissions: req.permission_suggestions }); }
      else reply({ behavior: 'deny', message: a.text || 'The user denied this.' });
    });
    this.asks.get(id).cancel = stopped;
  }
  send(text, { images = [] } = {}) {
    if (!/^\s*\//.test(text) && text.includes('$')) {
      const references = [...skillReferences(text)];
      if (references.length) {
        const { listClaudeSkills, listAgentSkills } = require('./chat-complete');
        const skills = listClaudeSkills(this.cwd, undefined, this.env);
        const agentSkills = listAgentSkills(this.cwd);
        const expanded = expandSlashSkill(text, references, skills);
        // Skills that live only in .agents/skills (not ~/.claude/skills) aren't registered as Claude slash commands:
        // include their SKILL.md path so Claude Code can read and follow them directly.
        const sharedOnly = agentSkills.filter(s => s.path && !/[\\/]\.claude[\\/]/.test(s.path));
        const sharedRefs = references.filter(m => sharedOnly.some(s => s.name === m[1]));
        text = sharedRefs.length ? appendSkillPaths(expanded, sharedRefs, sharedOnly) : expanded;
      }
    }
    const content = images.length ? [{ type: 'text', text }, ...images.map(({ mediaType, data }) => ({
      type: 'image', source: { type: 'base64', media_type: mediaType, data },
    }))] : text;
    const uuid = crypto.randomUUID();
    if (this.busy) this.steers.add(uuid);
    this.setBusy(true);
    this.write({ type: 'user', message: { role: 'user', content }, uuid, parent_tool_use_id: null, session_id: this.sessionId || '' });
    return Promise.resolve(true);
  }
  interrupt() {
    // An open permission / question request would keep the turn waiting on its answer: deny it (and interrupt) first.
    for (const [id, a] of this.asks) { a.cancel?.(); this.asks.delete(id); this.emit('ask-done', { id }); }
    this.steers.clear(); // Stop always ends the turn, even if Claude never takes a steer in
    if (this.busy) this.stopping = true; // its closing result is the stop, not an error
    this.control({ subtype: 'interrupt' });
  }
  setAccess(access) {
    if (access === this.access) return;
    this.access = access;
    this.control({ subtype: 'set_permission_mode', mode: CLAUDE_MODE(access) });
    writeDelegateAccess(this.delegateAccessFile, this.harness, access); // incl. ExitPlanMode approval, which no IPC set-access follows
  }
}

class CodexSession extends Session {
  async initialize({ bin, cwd, env, clientVersion, extraArgs = [] }) {
    this.launch(bin, ['app-server', ...extraArgs], cwd, env);
    this.rpcId = 0; this.pending = new Map(); this.turnId = null; this.cwd = cwd;
    this.rejectPending = err => { for (const p of this.pending.values()) p.reject(err); this.pending.clear(); };
    await this.rpc('initialize', { clientInfo: { name: 'terminalvibe', title: 'TerminalVibe', version: clientVersion || '0' } });
    this.write({ method: 'initialized', params: {} });
  }
  async start({ bin, cwd, env, options = {}, resume, fork, clientVersion, extraArgs }) {
    this.options = options;
    const a = codexAccess(options.access);
    const params = { cwd, ...(options.model && options.model !== 'default' ? { model: options.model } : {}), ...(a.approvalPolicy ? { approvalPolicy: a.approvalPolicy, sandbox: a.sandbox } : {}),
      ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}), developerInstructions: `${ORCHESTRATION_INSTRUCTIONS}\n\n${subagentRules('codex')}\n\n${OPENUI_BRIEF}` };
    await this.initialize({ bin, cwd, env, clientVersion, extraArgs });
    const r = resume ? await this.rpc('thread/resume', { ...params, threadId: resume, excludeTurns: true })
      : fork ? await this.rpc('thread/fork', { ...params, threadId: fork, excludeTurns: true })
      : await this.rpc('thread/start', params);
    this.sessionId = r.thread.id;
    this.cwd = r.thread.cwd || cwd;
    this.emit('session', { sessionId: r.thread.id });
    return { ok: true, sessionId: r.thread.id };
  }
  rpc(method, params, timeout = 0) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(Error('Codex is not running'));
      const id = ++this.rpcId;
      const timer = timeout && setTimeout(() => {
        this.pending.delete(id);
        reject(Error(`Codex did not respond to ${method}`));
      }, timeout);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.write({ id, method, params });
    });
  }
  async listSkills() {
    const result = await this.rpc('skills/list', { cwds: this.cwd ? [this.cwd] : [] }, 5000);
    const seen = new Set();
    return (result.data?.[0]?.skills || [])
      .filter(skill => skill.enabled && /^[\w:.-]+$/.test(skill.name) && skill.path && !seen.has(skill.name) && seen.add(skill.name))
      .map(({ name, description, path, scope }) => {
        const location = path.replace(/\\/g, '/');
        const source = /\/plugins\/cache\//i.test(location) ? 'app'
          : /\/skills\/\.system\//i.test(location) ? 'system'
          : ({ user: 'personal', repo: 'project', system: 'system', admin: 'system' })[scope];
        return { name, description, path, source };
      });
  }
  onMessage(m) {
    if (m.id !== undefined && !m.method) { // a response to our request
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (p) m.error ? p.reject(Object.assign(Error(m.error.message || 'Codex error'), { data: m.error })) : p.resolve(m.result);
      return;
    }
    if (m.id !== undefined) { this.onServerRequest(m); return; }
    const p = m.params || {};
    if (m.method === 'turn/started') { this.turnId = p.turn?.id || this.turnId; this.setBusy(true); }
    else if (m.method === 'turn/completed') {
      if (!p.turn?.id || p.turn.id === this.turnId) this.turnId = null;
      const err = p.turn?.status === 'failed' ? String(p.turn.error?.message || 'The turn failed') : null;
      this.setBusy(false, err ? { error: err } : {});
    }
    else if ((m.method === 'item/started' || m.method === 'item/completed') && p.item?.type === 'contextCompaction') this.setCompacting(m.method === 'item/started');
    else if (m.method === 'error' && p.willRetry === false) this.lastError = short(p.error?.message || 'Codex error', 400);
    else if (m.method === 'serverRequest/resolved') {
      for (const [id, a] of this.asks) if (a.requestId === p.requestId) { this.asks.delete(id); this.emit('ask-done', { id }); }
    }
  }
  onServerRequest(m) {
    const reply = result => this.write({ id: m.id, result });
    if (m.method === 'item/tool/requestUserInput') {
      const questions = m.params?.questions || [], answers = {};
      const next = i => {
        if (i >= questions.length) { reply({ answers }); return; }
        const q = questions[i];
        const ask = { question: q.question || q.header || 'Codex has a question', header: q.question ? q.header || '' : '', detail: [],
          options: [...(q.options || []).map(o => ({ label: String(o.label), desc: o.description || '' })), ...(q.isOther || !q.options?.length ? [{ label: ASK_INPUT, input: true }] : [])] };
        const id = this.addAsk(ask, a => { answers[q.id] = { answers: [a.text != null ? a.text : ask.options[a.index]?.label ?? ''] }; next(i + 1); });
        this.asks.get(id).requestId = m.id;
      };
      next(0);
      return;
    }
    const c = codexAsk(m.method, m.params || {});
    if (!c) { this.write({ id: m.id, error: { code: -32601, message: `TerminalVibe does not handle ${m.method}` } }); return; }
    const id = this.addAsk(c.ask, a => reply(c.answer(a.index ?? -1)));
    this.asks.get(id).requestId = m.id;
  }
  async send(text, { steer, options, images = [] } = {}) {
    if (options) this.options = options;
    // As a prompt "/compact" would be plain text: compaction is a request of its own, and runs as a turn.
    if (/^\s*\/compact\s*$/.test(text)) {
      if (this.turnId) throw Error('Codex can compact once its turn ends');
      this.setBusy(true);
      try { await this.rpc('thread/compact/start', { threadId: this.sessionId }); return true; }
      catch (err) { this.setBusy(false, { error: err.message }); return true; } // reported by the idle event
    }
    const input = [{ type: 'text', text, text_elements: [] }, ...images.map(path => ({ type: 'localImage', path }))];
    const revision = this.interruptRevision || 0;
    this.setBusy(true);
    try {
      const names = new Set([...skillReferences(text)].map(match => match[1]));
      if (names.size) {
        const { listAgentSkills, dedupeSkills } = require('./chat-complete');
        const combined = dedupeSkills([...(await this.listSkills().catch(() => [])), ...listAgentSkills(this.cwd)]);
        const skills = new Map(combined.map(skill => [skill.name, skill.path]));
        for (const name of names) {
          const path = skills.get(name);
          if (path) input.push({ type: 'skill', name, path });
        }
      }
      if (revision !== (this.interruptRevision || 0)) { if (!this.turnId) this.setBusy(false); return false; }
      if (steer && this.turnId) {
        try { await this.rpc('turn/steer', { threadId: this.sessionId, expectedTurnId: this.turnId, input }); return true; }
        catch { /* the turn ended meanwhile: start a new one */ }
      }
      if (revision !== (this.interruptRevision || 0)) return false;
      const r = await this.rpc('turn/start', { threadId: this.sessionId, input, ...codexTurnParams(this.options) });
      this.turnId = r.turn?.id || this.turnId;
      if (revision !== (this.interruptRevision || 0)) { this.interruptTurn(); return false; }
      return true;
    } catch (err) { this.setBusy(false, { error: err.message }); throw err; }
  }
  interrupt() {
    this.interruptRevision = (this.interruptRevision || 0) + 1;
    this.interruptTurn();
  }
  interruptTurn() { if (this.turnId) this.rpc('turn/interrupt', { threadId: this.sessionId, turnId: this.turnId }).catch(() => {}); }
  setAccess(access) { this.options = { ...this.options, access }; } // applies from the next turn
}

// ── Agent Client Protocol (Antigravity CLI: `agy acp`) ──
// JSON-RPC 2.0 over stdio. The agent's own history isn't readable, so this session records the conversation
// (your messages, its replies and thoughts, its tool calls) in ~/.terminalvibe/acp/<session id>.jsonl for the chat.
// Models, thinking level and permission mode are the session's config options, set before each turn.
const ACP_CLIENT = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } };
// The picker's models from a session's config options: each model with the thinking levels it offers.
// Agents without a model config option list models the other ACP way (models.availableModels,
// switched with session/set_model) — antigravity advertises both, most registry agents only the latter.
function acpOptionValues(opt) {
  const out = [];
  for (const o of opt?.options || []) {
    if (Array.isArray(o?.options)) {
      for (const sub of o.options) if (sub?.value != null) out.push(sub);
    } else if (o?.value != null) out.push(o);
  }
  return out;
}
function acpEffortOption(configOptions) {
  const opts = configOptions || [];
  return opts.find(c => c?.category === 'thought_level')
    || opts.find(c => c?.id === 'thought_level')
    || opts.find(c => c?.id === 'effort')
    || null;
}
function acpModelEfforts(configOptions) {
  const level = acpEffortOption(configOptions);
  const efforts = acpOptionValues(level).map(o => String(o.value));
  return {
    efforts: efforts.length ? efforts : ['default'],
    defaultEffort: String(level?.currentValue || efforts[0] || 'default'),
  };
}
function acpModels(r) {
  const opts = r?.configOptions || [], model = opts.find(c => c?.category === 'model' || c?.id === 'model');
  const { efforts, defaultEffort } = acpModelEfforts(opts);
  const withEfforts = list => list.map(m => ({ ...m, efforts, defaultEffort }));
  const modelOpts = acpOptionValues(model);
  if (modelOpts.length) return withEfforts(modelOpts.map(o => ({ id: String(o.value), name: String(o.name || o.value) })));
  const available = (r?.models?.availableModels || [])
    .map(m => ({ id: String(m.modelId || m.id || ''), name: String(m.name || m.modelId || m.id || '') })).filter(m => m.id);
  return available.length ? withEfforts(available) : null;
}
// How an ACP session is spawned: Antigravity's own `agy acp` (Full access is its start flag), or a
// resolved registry/local launch (electron/acp-registry.js) whose args already mean "run the ACP
// server"; a generic agent's Full access is auto-approval instead, so it takes no start flag.
function acpLaunchOf({ bin, launch, full = false, fullAccessArgs, extraArgs = [] }) {
  if (launch?.file) return { file: launch.file, args: [...(launch.args || []), ...(full ? fullAccessArgs || [] : []), ...extraArgs] };
  return { file: bin, args: ['acp', ...(full ? ['--dangerously-skip-permissions'] : []), ...extraArgs] };
}
// A permission request in the answer tray's shape: its own choices (Allow / Deny…) in order.
function acpPermissionAsk(params = {}) {
  const tc = params.toolCall || {}, opts = params.options || [];
  const what = tc.kind === 'execute' ? 'this command' : tc.kind === 'edit' ? 'this edit' : tc.kind === 'delete' ? 'this deletion' : (tc.name || 'this action');
  const detail = [...new Set([tc.title, ...(tc.locations || []).map(l => l.path)].filter(Boolean).map(s => short(s, 300)))];
  return { ask: { question: `Allow ${what}?`, detail, options: opts.map(o => ({ label: String(o.name || o.optionId) })) },
    answer: i => opts[i] ? { outcome: { outcome: 'selected', optionId: opts[i].optionId } } : { outcome: { outcome: 'cancelled' } } };
}
// UI-only tools with no side effects that `agy acp` still routes through Step_Generic confirmation in every mode.
const ACP_AUTO_TOOLS = new Set(['update_steps']);
// Auto-approve a permission request when running in Full access (`agy acp --dangerously-skip-permissions` still
// prompts for Step_Generic tools such as update_steps, manage_task, search_web) or for side-effect-free UI tools.
// Always prefer allow_once so auto-approvals never write persistent rules into the user's config.
function acpAutoApproveReply(params = {}, full = false) {
  const name = String(params.toolCall?.name || '').trim();
  if (!full && !ACP_AUTO_TOOLS.has(name)) return null;
  const opts = params.options || [];
  const allow = opts.find(o => o?.kind === 'allow_once')
    || opts.find(o => /^allow/i.test(String(o?.kind || '')))
    || opts.find(o => /^allow$/i.test(String(o?.optionId || '')) || /^allow$/i.test(String(o?.name || '')));
  return allow ? { outcome: { outcome: 'selected', optionId: allow.optionId } } : null;
}
const ACP_TOOL_DETAIL = 4000;
// ACP advertises custom slash actions and skills together with these built-in controls.
const AGY_CONTROLS = new Set(['goal', 'compact', 'schedule', 'browser', 'plan', 'swarm']);
class AcpSession extends Session {
  start({ bin, launch, fullAccessArgs, cwd, env, options = {}, resume, clientVersion, transcriptDir, extraArgs = [], mcpServers = [] }) {
    this.options = options; this.dir = transcriptDir; this.tools = new Map(); this.buf = null; this.waiting = 0;
    this.seenQuestionCalls = new Set(); this.turnQuestion = null;
    // TerminalVibe's subagent tool (delegateMcp); an agent that refuses it still opens the session without it.
    const open = (method, params) => this.rpc(method, { ...params, mcpServers }).catch(err => mcpServers.length ? this.rpc(method, { ...params, mcpServers: [] }) : Promise.reject(err));
    this.cwd = cwd; this.env = env;
    this.commandsReady = new Promise(resolve => { this.resolveCommands = resolve; });
    // Full access is a start flag (it auto-approves every request); the other permissions are the session's modes.
    this.full = options.access === 'full';
    const spawn = acpLaunchOf({ bin, launch, full: this.full, fullAccessArgs, extraArgs });
    this.launch(spawn.file, spawn.args, cwd, launch?.env ? { ...env, ...launch.env } : env);
    this.rpcId = 0; this.pending = new Map(); this.queue = Promise.resolve();
    this.rejectPending = err => { for (const p of this.pending.values()) p.reject(err); this.pending.clear(); };
    return (async () => {
      await this.rpc('initialize', { ...ACP_CLIENT, clientInfo: { name: 'terminalvibe', title: 'TerminalVibe', version: clientVersion || '0' } });
      let r;
      if (resume) {
        // Resume without replay; an agent that only loads replays the history, which is already recorded.
        try { r = await open('session/resume', { sessionId: resume, cwd }); }
        catch { this.replaying = true; try { r = await open('session/load', { sessionId: resume, cwd }); } finally { this.replaying = false; } }
        this.sessionId = resume;
      } else { r = await open('session/new', { cwd }); this.sessionId = r.sessionId; }
      this.config = r?.configOptions || [];
      this.applied = Object.fromEntries(this.config.map(c => [c.id, c.currentValue]));
      if (r?.modes?.currentModeId) this.applied.mode = r.modes.currentModeId;
      this.modes = r?.modes?.availableModes || [];
      this.modelIds = (r?.models?.availableModels || []).map(m => String(m.modelId || m.id || '')).filter(Boolean);
      if (r?.models?.currentModelId) this.applied.model = String(r.models.currentModelId);
      this.emit('session', { sessionId: this.sessionId });
      const models = acpModels(r);
      if (models) this.emit('models', { models });
      await this.apply(options);
      return { ok: true, sessionId: this.sessionId, models };
    })();
  }
  write(obj) { super.write({ jsonrpc: '2.0', ...obj }); }
  rpc(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(Error('The agent is not running'));
      const id = ++this.rpcId;
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }
  // The picks (model, thinking level, permission mode) the next turn runs with; only changes are sent.
  async apply(o = {}) {
    const set = async (configId, value) => {
      if (!value || value === 'default' || this.applied[configId] === value) return;
      if (!this.config.some(c => c.id === configId && acpOptionValues(c).some(x => String(x.value) === String(value)))) {
        // No model config option: the agent switches models with session/set_model instead.
        if (configId === 'model' && this.modelIds?.includes(value)) {
          const r = await this.rpc('session/set_model', { sessionId: this.sessionId, modelId: value }).catch(() => null);
          if (r && !r.error) {
            this.applied.model = value;
            if (r.configOptions) {
              this.config = r.configOptions;
              const mode = this.applied.mode;
              this.applied = Object.fromEntries(this.config.filter(c => c?.id).map(c => [c.id, c.currentValue]));
              this.applied.model = value;
              if (mode !== undefined) this.applied.mode = mode;
              this.emit('model-efforts', { harness: this.harness, model: value, ...acpModelEfforts(r.configOptions) });
            }
          }
        }
        return;
      }
      const r = await this.rpc('session/set_config_option', { sessionId: this.sessionId, configId, value }).catch(() => null);
      if (r) {
        this.applied[configId] = value;
        if (r.configOptions) {
          this.config = r.configOptions;
          if (configId === 'model') this.emit('model-efforts', { harness: this.harness, model: value, ...acpModelEfforts(r.configOptions) });
        }
      }
    };
    const modelCfgId = this.config.find(c => c?.category === 'model' || c?.id === 'model')?.id || 'model';
    await set(modelCfgId, o.model);
    const effortCfgId = acpEffortOption(this.config)?.id;
    if (effortCfgId) await set(effortCfgId, o.effort);
    else {
      await set('thought_level', o.effort);
      await set('effort', o.effort);
    }
    const mode = o.access && o.access !== 'full' ? o.access : null;
    if (mode && !this.full && this.applied.mode !== mode && await this.rpc('session/set_mode', { sessionId: this.sessionId, modeId: mode }).then(() => true, () => false)) this.applied.mode = mode;
  }
  record(item) {
    if (this.replaying || !this.dir || !this.sessionId) return;
    try {
      if (this._dirReady !== this.dir) { fs.mkdirSync(this.dir, { recursive: true }); this._dirReady = this.dir; }
      fs.appendFileSync(path.join(this.dir, this.sessionId + '.jsonl'), JSON.stringify({ ...item, ts: item.ts || new Date().toISOString() }) + '\n');
    } catch (err) { console.error('[chat-sdk] acp transcript', err.message); }
  }
  flush() { if (this.buf?.text.trim()) this.record({ role: this.buf.role, text: this.buf.text.trim() }); this.buf = null; }
  // The process died mid-turn: keep what it said and did, then mark the turn as cut short (the chat shows the line).
  onCrash(why) {
    this.flush();
    for (const t of this.tools.values()) try { this.recordTool(t, true); } catch (err) { console.error('[chat-sdk]', err); }
    this.tools.clear();
    this.record({ role: 'interrupt', reason: 'crash', text: why || '' });
  }
  // started: a delegate_task call recorded when it starts (shown running); its end is recorded under the same callId.
  recordTool(t, error, started = false) {
    const input = t.input ?? {}, delegated = DELEGATE_TOOL.test(t.name || '');
    this.record({ role: 'tool', name: t.name, summary: short(t.title || toolSummaryOf(input), 200),
      detail: short(typeof input === 'string' ? input : JSON.stringify(input, null, 2), ACP_TOOL_DETAIL),
      ...(delegated ? { input: delegateInputOf(input), callId: t.id } : {}),
      ...(!started && t.output !== undefined ? { output: require('./threads').toolOutput(t.output) } : {}), ...(error ? { error: true } : {}) });
  }
  onMessage(m) {
    if (m.id !== undefined && !m.method) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (p) m.error ? p.reject(Object.assign(Error(m.error.message || 'Agent error'), { data: m.error })) : p.resolve(m.result);
      return;
    }
    if (m.method === 'session/update') { this.onUpdate(m.params?.update || {}); return; }
    if (m.id === undefined) return;
    if (m.method === 'session/request_permission') {
      const auto = acpAutoApproveReply(m.params, this.full);
      if (auto) { this.write({ id: m.id, result: auto }); return; }
      const c = acpPermissionAsk(m.params);
      const id = this.addAsk(c.ask, a => this.write({ id: m.id, result: c.answer(a.index ?? -1) }));
      this.asks.get(id).cancel = () => this.write({ id: m.id, result: { outcome: { outcome: 'cancelled' } } });
      return;
    }
    // No file system or terminal capability was offered: the agent uses its own tools.
    this.write({ id: m.id, error: { code: -32601, message: `TerminalVibe does not handle ${m.method}` } });
  }
  onUpdate(u) {
    if (u.sessionUpdate === 'available_commands_update') {
      const controls = this.harness === 'antigravity' ? AGY_CONTROLS : new Set();
      this.skills = (u.availableCommands || []).filter(c => /^[\w:.-]+$/.test(c.name) && !controls.has(c.name))
        .map(({ name, description }) => ({ name, description }));
      this.resolveCommands?.();
      return;
    }
    if (u.sessionUpdate === 'usage_update') {
      const used = Number(u.used), max = Number(u.size);
      if (Number.isFinite(max) && max > 0) this.ctxSize = max;
      if (!this.replaying && Number.isFinite(max) && max > 0 && Number.isFinite(used) && used > 0) {
        const cost = Number.isFinite(u.cost?.amount) ? u.cost.amount : null;
        this.record({ role: 'usage', used, max, ...(this.applied?.model ? { model: this.applied.model } : {}), ...(cost != null ? { cost } : {}) });
      }
      return;
    }
    if (u.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions)) {
      const prevModel = this.applied?.model, prevMode = this.applied?.mode;
      this.config = u.configOptions;
      this.applied = Object.fromEntries(this.config.filter(c => c?.id).map(c => [c.id, c.currentValue]));
      const modelCfgId = this.config.find(c => c?.category === 'model' || c?.id === 'model')?.id;
      if (modelCfgId && this.applied[modelCfgId] !== undefined) this.applied.model = String(this.applied[modelCfgId]);
      else if (prevModel !== undefined) this.applied.model = prevModel;
      if (prevMode !== undefined) this.applied.mode = prevMode;
      const models = acpModels({ configOptions: this.config, models: { availableModels: (this.modelIds || []).map(id => ({ modelId: id })) } });
      if (models) this.emit('models', { models });
      if (this.applied.model) this.emit('model-efforts', { harness: this.harness, model: this.applied.model, ...acpModelEfforts(this.config) });
      return;
    }
    if (this.replaying) return;
    const kind = u.sessionUpdate;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const role = kind === 'agent_message_chunk' ? 'assistant' : 'thinking';
      if (this.buf?.role !== role) this.flush();
      this.buf ||= { role, text: '' };
      if (u.content?.type === 'text') this.buf.text += u.content.text || '';
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (kind === 'tool_call') this.flush();
      const existing = this.tools.get(u.toolCallId);
      const name = String(u.name || existing?.name || u.kind || 'tool');
      this.seenQuestionCalls ||= new Set();
      const isQuestion = ASK_QUESTION_TOOL.test(name) || this.seenQuestionCalls.has(u.toolCallId) || this.turnQuestion?.id === u.toolCallId;
      if (isQuestion) {
        this.tools.delete(u.toolCallId);
        // Completion updates for a previously surfaced ask_question arrive at the start of the next turn: ignore them.
        if (this.seenQuestionCalls.has(u.toolCallId)) return;
        if (u.status === 'failed') {
          this.seenQuestionCalls.add(u.toolCallId);
          if (this.turnQuestion?.id === u.toolCallId) this.turnQuestion = null;
          return;
        }
        const questions = extractToolQuestions(u.rawInput ?? u.args);
        if (questions) this.turnQuestion = { id: u.toolCallId, questions };
        else if (!this.turnQuestion || this.turnQuestion.id !== u.toolCallId) this.turnQuestion = { id: u.toolCallId, questions: null };
        return;
      }
      const t = existing || { name: 'tool', id: u.toolCallId };
      // A kind-only update must not rename a named tool (updates often carry kind but no name).
      if (u.name) t.name = String(u.name);
      else if (t.name === 'tool' && u.kind) t.name = String(u.kind);
      if (u.title) t.title = String(u.title);
      if (u.rawInput !== undefined || u.args !== undefined) t.input = u.rawInput ?? u.args;
      if (u.rawOutput !== undefined) t.output = u.rawOutput;
      else if (u.content !== undefined) t.output = u.content;
      this.tools.set(u.toolCallId, t);
      if (u.status === 'completed' || u.status === 'failed') { this.recordTool(t, u.status === 'failed'); this.tools.delete(u.toolCallId); }
      else if (t.input !== undefined && DELEGATE_TOOL.test(t.name)) {
        // A subagent: shown running. An update that first carries the real input re-records the start (same callId).
        const shaped = !!delegateInputOf(t.input).prompt;
        if (!t.started || (shaped && !t.startedShaped)) { t.started = true; t.startedShaped = shaped; this.recordTool(t, false, true); }
      }
    }
  }
  async listSkills() {
    if (!this.skills && this.commandsReady) {
      let timer;
      try {
        await Promise.race([this.commandsReady, new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
      } finally { clearTimeout(timer); }
    }
    return this.skills || [];
  }
  clearToolAsks() {
    for (const [id, a] of this.asks) {
      if (!a.toolQuestion) continue;
      this.asks.delete(id);
      this.emit('ask-done', { id });
    }
  }
  // Surface turn-ending tool questions (e.g. Antigravity's ask_question) in the chat's answer tray;
  // once answered, send the formatted reply as the next turn.
  promptToolQuestions(questions) {
    this.clearToolAsks();
    const answers = [];
    const label = this.harness === 'antigravity' ? 'Antigravity' : this.harness === 'zcode' ? 'ZCode' : 'The agent';
    const next = i => {
      if (!this.alive) return;
      if (i >= questions.length) {
        const reply = formatQuestionAnswers(questions, answers);
        if (reply) this.send(reply);
        return;
      }
      const q = questions[i], ask = toolQuestionAsk(q, i, questions.length, `${label} has a question`);
      const id = this.addAsk(ask, a => {
        const labels = (a.indices || []).map(k => ask.options[k]?.label).filter(Boolean);
        answers[i] = a.text != null ? String(a.text).trim()
          : q.multiSelect ? labels.join(', ')
          : ask.options[a.index]?.label ?? '';
        next(i + 1);
      });
      const entry = this.asks.get(id);
      if (entry) entry.toolQuestion = true;
    };
    next(0);
  }
  send(text, { steer, options } = {}) {
    if (options) this.options = options;
    this.clearToolAsks();
    const rev = this.interruptRevision || 0;
    const wasBusy = this.busy;
    this.waiting++;
    this.setBusy(true);
    // ACP has no mid-turn steer RPC: when steering an active turn, cancel it right away so the
    // steered prompt starts immediately (keeping everything done so far in the session history).
    if (steer && wasBusy) {
      if (this.activeRun) this.activeRun.steered = true;
      for (const [id, a] of this.asks) { a.cancel?.(); this.asks.delete(id); this.emit('ask-done', { id }); }
      if (this.sessionId) this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } });
    }
    const run = async () => {
      if (!this.alive || rev !== (this.interruptRevision || 0)) {
        if (--this.waiting <= 0) { this.waiting = 0; this.setBusy(false); }
        return;
      }
      const token = { steered: false };
      this.activeRun = token;
      this.record({ role: 'user', text });
      if (/^\s*\/compact\s*$/.test(text)) this.setCompacting(true); // ACP has no compaction event: the turn is it
      try {
        await this.apply(this.options);
        const references = /^\s*\//.test(text) ? [] : [...skillReferences(text)];
        const { listAntigravitySkills, listAgentSkills, dedupeSkills } = require('./chat-complete');
        const nativeSkills = await this.listSkills();
        const ownSkills = this.harness === 'antigravity'
          ? listAntigravitySkills(this.cwd, undefined, this.env)
          : listAgentSkills(this.cwd);
        const allSkills = dedupeSkills([...nativeSkills, ...ownSkills]);
        let prompt = references.length ? expandSlashSkill(text, references, allSkills) : text;
        if (references.length && this.harness !== 'antigravity') {
          const nativeNames = new Set(nativeSkills.map(s => s.name));
          const extraRefs = references.filter(m => !nativeNames.has(m[1]));
          if (extraRefs.length) prompt = appendSkillPaths(prompt, extraRefs, ownSkills);
        }
        if (!this.alive || rev !== (this.interruptRevision || 0) || token.steered) { this.endTurn(null); return; }
        const r = await this.rpc('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }] });
        if (r?.usage && typeof r.usage === 'object') {
          const u = r.usage;
          const input = Number(u.inputTokens) || 0, cacheRead = Number(u.cachedReadTokens) || 0;
          const cacheWrite = Number(u.cachedWriteTokens) || 0, output = Number(u.outputTokens) || 0;
          if (input + cacheRead + cacheWrite + output > 0) {
            this.record({ role: 'usage', turn: { input, cacheRead, cacheWrite, output },
              ...(this.ctxSize ? { max: this.ctxSize } : {}), ...(this.applied?.model ? { model: this.applied.model } : {}) });
          }
        }
        this.endTurn(r?.stopReason && !['end_turn', 'cancelled'].includes(r.stopReason) ? `stopped (${r.stopReason})` : null);
      } catch (err) {
        this.endTurn(token.steered || rev !== (this.interruptRevision || 0) ? null : err.message || 'The turn failed');
      } finally {
        if (this.activeRun === token) this.activeRun = null;
      }
    };
    this.queue = this.queue.then(run, run).catch(err => console.error('[chat-sdk] turn', err));
    return Promise.resolve(true);
  }
  endTurn(error) {
    this.flush();
    // Record what is left, but keep a delegate call in the map: its terminal update can land after the turn
    // (interrupted), and only the kept entry still knows its name/input/callId for the same merged row.
    for (const [id, t] of [...this.tools]) {
      if (ASK_QUESTION_TOOL.test(t.name || '')) { this.tools.delete(id); continue; }
      if (!t.endRecorded) { try { this.recordTool(t, false); } catch (err) { console.error('[chat-sdk]', err); } t.endRecorded = true; }
      if (!DELEGATE_TOOL.test(t.name || '')) this.tools.delete(id);
    }
    const pendingQ = this.turnQuestion;
    this.turnQuestion = null;
    if (pendingQ?.id) { this.seenQuestionCalls ||= new Set(); this.seenQuestionCalls.add(pendingQ.id); }
    const idle = --this.waiting <= 0;
    if (idle) {
      this.waiting = 0;
      // Emit the question tray before idle so the UI stays in "Waiting for your answer" without flashing idle or draining queued messages.
      if (!error && pendingQ?.questions?.length) this.promptToolQuestions(pendingQ.questions);
      this.setBusy(false, error ? { error } : {});
    } else if (error) this.emit('idle', { error }); // a queued message still runs: report the error, stay busy
  }
  interrupt() {
    this.interruptRevision = (this.interruptRevision || 0) + 1;
    // A cancelled turn's open permission requests are answered "cancelled", as the protocol asks.
    for (const [id, a] of this.asks) { a.cancel?.(); this.asks.delete(id); this.emit('ask-done', { id }); }
    if (this.sessionId && (this.busy || this.activeRun)) this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } });
  }
  setAccess(access) {
    // Full access needs a restart (a start flag); the chat restarts on the next message when it changes.
    if ((access === 'full') !== this.full) return;
    this.options = { ...this.options, access };
    if (!this.busy) this.apply(this.options).catch(() => {});
  }
}
// The Antigravity models, read from a session opened and closed at once (an unused session isn't kept).
// `bin` may be a resolved launch ({ file, args, env }) for a registry/local ACP agent.
async function acpProbe(bin, env, cwd, read, harness = 'antigravity') {
  const s = new AcpSession('acp-probe', harness, () => {});
  const timer = setTimeout(() => s.stop(), 8000);
  try {
    const launch = bin && typeof bin === 'object' ? bin : null;
    const r = await s.start(launch ? { launch, cwd, env, options: {} } : { bin, cwd, env, options: {} });
    return await read(s, r);
  } finally {
    clearTimeout(timer);
    if (s.sessionId) s.rpc('session/close', { sessionId: s.sessionId }).catch(() => {});
    setTimeout(() => s.stop(), 300);
  }
}
const acpProbeModels = (bin, env, cwd, harness) => acpProbe(bin, env, cwd, (_session, result) => result.models || [], harness);
// A boot alone takes ~5s on an idle machine; with a live chat and other probes queued it can take much longer.
// Keep the startup budget separate from each request's budget: a slow boot must not eat the reader's deadline.
const OPENCODE_START_MS = 30000, OPENCODE_READ_MS = 30000;
// Use the detected executable and TerminalVibe's agent environment for the SDK's local server.
async function startOpenCodeServer(bin, env, cwd) {
  const launch = resolveLaunch(bin, ['serve', '--hostname=127.0.0.1', '--port=0']);
  if (!launch) throw Error('Could not launch OpenCode');
  const { createOpencodeClient } = await import('@opencode-ai/sdk/v2/client');
  const password = require('crypto').randomBytes(32).toString('hex');
  const startup = new AbortController();
  const timer = setTimeout(() => startup.abort(Error('OpenCode server did not start in time')), OPENCODE_START_MS);
  const child = spawn(launch.file, launch.args, {
    cwd,
    env: { ...env, OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  try {
    const { url: baseUrl, v2 } = await new Promise((resolve, reject) => {
      const abort = () => reject(startup.signal.reason);
      startup.signal.addEventListener('abort', abort, { once: true });
      child.once('error', reject);
      child.once('exit', () => reject(Error('OpenCode server exited')));
      let output = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        output = (output + chunk).slice(-8192);
        const address = /^(opencode )?server listening on (http:\/\/127\.0\.0\.1:\d+)\s*$/m.exec(output);
        if (!address) return;
        startup.signal.removeEventListener('abort', abort);
        // 2.x drops the "opencode " prefix (and replaces the whole HTTP API: opencode-v2.js).
        resolve({ url: address[2], v2: !address[1] });
      });
    });
    const client = (v2 ? require('./opencode-v2').createClient : createOpencodeClient)({
      baseUrl, throwOnError: true,
      headers: { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') },
    });
    return { client, child };
  } catch (err) {
    child.kill();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
// One throwaway server at a time: concurrent `opencode serve` boots (a model probe per open chat folder, skill
// probes) contend with each other and all blow the startup timeout. Each one alone takes ~5s.
let openCodeProbes = Promise.resolve();
function withOpenCodeServer(bin, env, cwd, read) {
  const run = openCodeProbes.then(async () => {
    const server = await startOpenCodeServer(bin, env, cwd);
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(Error('OpenCode request timed out')), OPENCODE_READ_MS);
    try {
      return await read(server.client, request.signal);
    } finally {
      clearTimeout(timer);
      server.child.kill();
    }
  });
  openCodeProbes = run.catch(() => {});
  return run;
}
// "provider/model": the provider ends at the first slash, the model may keep its own.
const openCodeModel = id => typeof id === 'string' && id !== 'default' && id.includes('/')
  ? { providerID: id.slice(0, id.indexOf('/')), modelID: id.slice(id.indexOf('/') + 1) } : null;
const openCodeError = err => short(err?.data?.message || err?.message || (typeof err === 'string' ? err : ''), 400);
// Node's fetch reports a dropped HTTP connection as a bare "fetch failed" (or an UND_ERR_* code). It says nothing
// about the turn, so never surface it as the reason the agent stopped.
const openCodeTransportError = err => /^(fetch failed|terminated|socket hang up)$|UND_ERR_/i.test(openCodeError(err));
// A permission request in the answer tray's shape, and the SDK reply each choice sends back.
function openCodePermissionAsk(p = {}) {
  const detail = [...new Set([...(p.patterns || []).map(String), ...(typeof p.metadata?.description === 'string' ? [short(p.metadata.description, 300)] : [])])].slice(0, 4);
  const options = [{ label: 'Yes' }], replies = ['once'];
  if (p.always?.length) { options.push({ label: "Yes, and don't ask again" }); replies.push('always'); }
  options.push({ label: 'No' }); replies.push('reject');
  return { ask: { question: `Allow ${String(p.permission || 'this action')}?`, detail, options }, replies };
}
// Auto replies use "once", never "always": approving a permission must not write a rule into the user's config.
const openCodeEditPermission = /^(edit|write|patch|multiedit|apply_patch|applypatch)$/i;
const openCodeAccessReply = (access, permission) => {
  if (access === 'auto' || access === 'full') return 'once';
  if (access === 'plan') return 'reject';
  if (access === 'accept-edits' && openCodeEditPermission.test(String(permission || ''))) return 'once';
  return null;
};
// OpenCode allows every tool by default, so it never asks and every pick ran as Full access. Make the risky
// actions ask; each request is then answered by the chat's current pick (openCodeAccessReply), so a pick
// changed mid-session applies at once. 1.x calls the shell "bash", 2.x "shell". A rule the user set to deny stays.
const OPENCODE_ASK = ['edit', 'write', 'patch', 'multiedit', 'apply_patch', 'bash', 'shell', 'webfetch', 'external_directory'];
function openCodeAskConfig(content) {
  let config; try { config = JSON.parse(content || '{}') || {}; } catch { config = {}; }
  const own = typeof config.permission === 'string' ? { '*': config.permission } : config.permission || {};
  config.permission = { ...own, ...Object.fromEntries(OPENCODE_ASK.map(k => [k, own[k] === 'deny' ? 'deny' : 'ask'])) };
  return JSON.stringify(config);
}
// OpenCode (`opencode serve` + its SDK): the server's events carry messages, tools and questions; the
// agent's own history is only in its database, so this session records what the chat shows instead.
class OpenCodeSession extends Session {
  jobs = new Map(); endedJobs = new Map(); // background jobs running / ended (id -> { status, text }): endJob
  async start({ bin, cwd, env, options = {}, resume, fork, transcriptDir }) {
    this.options = options; this.dir = transcriptDir; this.cwd = cwd; this.env = env;
    this.tools = new Map(); this.parts = new Map(); this.waiting = 0; this.userMsgs = new Set();
    this.recordedTools = new Set(); this.recordedParts = new Set(); this.queue = Promise.resolve(); this.lastError = null;
    this.pendingIdle = false;
    this.children = new Set(); // subagent (task tool) sessions: their steps are recorded to their own transcript
    this.startedCalls = new Set(); // delegate_task and subagent calls recorded as running
    this.startedShapedCalls = new Set(); // delegate calls whose recorded start already carries their input
    const server = await startOpenCodeServer(bin, { ...env, OPENCODE_CONFIG_CONTENT: openCodeAskConfig(env?.OPENCODE_CONFIG_CONTENT) }, cwd);
    this.client = server.client; this.server = server.child;
    this.alive = true;
    this.server.once('exit', code => {
      if (!this.alive) return;
      const midTurn = this.busy;
      this.alive = this.busy = false; this.asks.clear();
      this.abortEvents?.abort();
      this.emit('exit', { code, error: code ? `OpenCode exited with code ${code}` : null, midTurn });
    });
    this.abortEvents = new AbortController();
    this.consume(this.abortEvents.signal);
    let r;
    try {
      if (resume) r = await this.client.session.get({ sessionID: resume, directory: cwd });
      else if (fork) r = await this.client.session.fork({ sessionID: fork, directory: cwd });
      else r = await this.client.session.create({ directory: cwd });
    } catch (err) {
      this.stop();
      throw Error(err.message || 'Could not open the OpenCode session');
    }
    const info = r?.data;
    if (!info?.id) { this.stop(); throw Error('OpenCode did not open a session'); }
    this.sessionId = info.id;
    this.emit('session', { sessionId: this.sessionId });
    return { ok: true, sessionId: this.sessionId };
  }
  async consume(signal) {
    // The SDK's SSE client retries failed fetches itself, but a *clean* stream end (the server closing an idle
    // connection) just ends our for-await. Keep resubscribing: the agent's turn lives on the server, and this
    // stream is how we learn that it ended. A drop is never an agent error.
    while (this.alive && !signal.aborted) {
      try {
        const { stream } = await this.client.event.subscribe({ directory: this.cwd }, { signal });
        for await (const event of stream) {
          if (!this.alive || signal.aborted) break;
          this.onEvent(event);
        }
      } catch (err) {
        if (!this.alive || signal.aborted) return;
      }
      if (!this.alive || signal.aborted) return;
      await new Promise(resolve => setTimeout(resolve, this.sseRetryMs ?? 500));
    }
  }
  onEvent(event) {
    const p = event?.properties || {};
    // A subagent's session only adds its messages and steps (never ends the turn). Its permission/question
    // asks do pass: the subagent cannot ask anyone, so they must be answered here (by the access pick, or the
    // parent's tray) — dropped, they leave the subagent's tool waiting forever and the chat paused on it.
    if (p.sessionID && p.sessionID !== this.sessionId && !(this.children.has(p.sessionID) && /^(message\.(updated|part\.updated)|permission\.(asked|replied)|question\.(asked|replied|rejected))$/.test(event.type))) return;
    if (event.type === 'message.updated') {
      if (p.info?.role === 'user') this.userMsgs.add(p.info.id);
      // The assistant message is complete after its last text delta — flush before the UI reads the transcript.
      else if (p.info?.role === 'assistant' && (p.info.time?.completed || p.info.finish)) {
        this.flushParts();
        // 1.x: the message's tokens and cost (2.x sends session.usage). shortcut: 1.x's cost restarts at a resume.
        const info = p.info;
        if (info.time?.completed && info.tokens && info.sessionID === this.sessionId && !(this.usageMsgs ||= new Set()).has(info.id)) {
          this.usageMsgs.add(info.id);
          this.cost = (this.cost || 0) + (Number(info.cost) || 0);
          this.recordUsage({ tokens: info.tokens, cost: this.cost, model: info.providerID && info.modelID ? `${info.providerID}/${info.modelID}` : null });
        }
      }
    } else if (event.type === 'session.usage') {
      this.recordUsage(p);
    } else if (event.type === 'session.compacting') {
      this.setCompacting(true);
    } else if (event.type === 'session.compacted') {
      this.setCompacting(false);
      this.record({ role: 'event', kind: 'compact' });
    } else if (event.type === 'session.job') {
      const job = p.job || {};
      if (job.id && job.status === 'running' && !this.endedJobs.has(job.id)) { this.jobs.set(job.id, { ...this.jobs.get(job.id), ...job }); this.emitTasks(); }
      else if (job.id && job.status !== 'running') this.endJob(job.id, job.status, null, job);
    } else if (event.type === 'session.background') {
      this.endJob(p.id, p.state, p.text, { kind: p.kind, title: p.description, command: p.command });
      // The result is posted to the agent, which answers it: a turn of its own, unless the running turn takes it in.
      if (!this.waiting) { this.waiting = 1; this.setBusy(true); }
    } else if (event.type === 'message.part.updated') {
      this.onPart(p.part || {});
    } else if (event.type === 'permission.asked') {
      this.onPermission(p);
    } else if (event.type === 'permission.replied' || event.type === 'question.replied' || event.type === 'question.rejected') {
      for (const [id, a] of this.asks) if (a.requestId === p.requestID) { this.asks.delete(id); this.emit('ask-done', { id }); }
    } else if (event.type === 'question.asked') {
      this.onQuestion(p);
    } else if (event.type === 'session.error') {
      this.lastError = openCodeError(p.error) || this.lastError;
    } else if (event.type === 'session.status') {
      this.hasStatus = true; // 1.x also sends session.idle with it: one idle per turn, or it ends the next queued one
      const st = p.status || {};
      if (st.type === 'idle') {
        // The async prompt returns before the turn does: an idle is what ends it. One racing the POST is held
        // until the POST settles, so it still closes the turn instead of being lost.
        if (this.inPrompt) this.pendingIdle = true;
        else if (this.waiting) this.endTurn(this.aborted ? null : this.lastError || null);
      } else if (st.type === 'retry') {
        const msg = short(st.message || st.action?.message || 'OpenCode could not continue', 400);
        // A retry with an action (quota, auth) never recovers: say why instead of spinning forever.
        if (st.action && this.waiting) this.endTurn(msg);
        else this.lastError ||= msg;
      }
    } else if (event.type === 'session.idle' && !this.hasStatus) {
      if (this.inPrompt) this.pendingIdle = true;
      else if (this.waiting) this.endTurn(this.aborted ? null : this.lastError || null);
    }
  }
  onPart(part) {
    if (part.messageID && this.userMsgs.has(part.messageID)) return; // the prompt's own echo
    if (part.type === 'text' || part.type === 'reasoning') {
      if (part.type === 'text' && (part.synthetic || part.ignored)) return;
      const role = part.type === 'text' ? 'assistant' : 'thinking';
      this.parts.set(part.id, { role, text: String(part.text || ''), sid: part.sessionID });
      // A streamed part's last delta carries time.end. The prompt can resolve before it arrives,
      // so never rely on the turn end alone to record the answer.
      if (part.time?.end) this.recordPart(part.id);
    } else if (part.type === 'tool') {
      this.tools.set(part.id, part);
      const status = part.state?.status;
      // A subagent starting: follow its session, and record the call now so the chat shows it running.
      const child = part.tool === 'task' && part.state?.metadata?.sessionId;
      if (child) {
        this.children.add(child);
        // Each call (a follow-up to the same subagent too) shows running, its prompt in the subagent's own thread.
        if (status === 'running' && !this.startedCalls.has(part.id)) {
          this.startedCalls.add(part.id);
          this.recordTool(part, true);
          const prompt = part.state?.input?.prompt;
          if (prompt) this.record({ role: 'user', text: String(prompt) }, child);
        }
        // Its call returned while it works on: a background job, which its result ends (endJob), not the turn's end.
        if (part.state?.metadata?.background && !this.endedJobs.has(child)) {
          this.tools.delete(part.id);
          this.jobs.set(child, { kind: 'subagent', startedAt: Date.now(), title: String(part.state.input?.description || ''), ...this.jobs.get(child), id: child, part });
          this.emitTasks();
        }
      }
      // A delegated subagent (TerminalVibe's delegate_task): shown running too. Recorded again once a running
      // part carries the call's input (an early part may still hold an empty one); parseAcp merges by callId.
      if (DELEGATE_TOOL.test(part.tool || '') && status === 'running') {
        this.startedCalls ||= new Set(); this.startedShapedCalls ||= new Set();
        const shaped = typeof delegateInputOf(part.state?.input).prompt === 'string' && !!delegateInputOf(part.state?.input).prompt.trim();
        if (!this.startedCalls.has(part.id) || (shaped && !this.startedShapedCalls.has(part.id))) {
          this.startedCalls.add(part.id); if (shaped) this.startedShapedCalls.add(part.id);
          this.recordTool(part, true);
        }
      }
      if (status === 'completed' || status === 'error') {
        this.flushParts();
        this.tools.delete(part.id);
        this.recordTool(part);
        // A command moved to the background: it runs on (and shows running) until its job ends.
        const shell = part.state?.input?.background && part.state.metadata?.shellID;
        if (status === 'completed' && shell && !this.endedJobs.has(shell)) {
          this.jobs.set(shell, { kind: 'shell', startedAt: Date.now(), title: String(part.state.input.description || part.state.input.command || ''), ...this.jobs.get(shell), id: shell, part });
          this.emitTasks();
        }
      }
    }
  }
  // Background jobs (2.x): a command run in the background and a subagent outlive the call that started them. One
  // running is in the composer's background-tasks bubble (Stop cancels it) and its call's row shows it running; its
  // end updates that row (same callId) and adds the event line that the agent's answer to its result follows.
  endJob(id, status, text, info = {}) {
    if (!id || this.endedJobs.has(id)) return;
    const st = /^complete|^succe/.test(status || '') ? 'completed' : /fail|error/.test(status || '') ? 'failed' : 'stopped';
    const job = this.jobs.get(id) || {};
    this.endedJobs.set(id, { status: st, text });
    this.jobs.delete(id);
    this.emitTasks();
    if (job.part) { this.recordedTools.delete(job.part.id); this.recordTool(job.part, false, { status: st, text }); }
    this.record({ role: 'event', ...(this.busy ? { inTurn: true } : {}), kind: (job.kind || info.kind) === 'subagent' ? 'agent' : 'bg', status: st,
      text: short(String(text || ''), 400), title: String(job.title || info.title || ''), command: String(job.command || info.command || '') });
  }
  emitTasks() {
    this.emit('tasks', { tasks: [...this.jobs.values()].map(j => {
      // A subagent job's id (and a task part's metadata session) is its own session: the tray opens that thread.
      const kind = j.kind === 'subagent' || j.part?.tool === 'task' ? 'subagent' : j.kind || (j.part ? 'shell' : null);
      return { id: j.id, description: j.title || 'Background task', startedAt: j.startedAt || Date.now(),
        toolUseId: j.part?.id || null, output: j.file || j.part?.state?.metadata?.file || null, kind,
        sessionId: j.part?.state?.metadata?.sessionId || j.childSessionID || (kind === 'subagent' ? j.id : null) };
    }) });
  }
  stopTask(id) { if (this.jobs.has(id)) this.client.job?.cancel({ id }).catch(() => {}); }
  recordPart(id) {
    const p = this.parts.get(id);
    if (!p || this.recordedParts.has(id)) return;
    this.parts.delete(id);
    if (!p.text.trim()) return;
    this.recordedParts.add(id);
    this.record({ role: p.role, text: p.text.trim() }, p.sid);
  }
  flushParts() {
    for (const id of [...this.parts.keys()]) this.recordPart(id);
  }
  // A model call's tokens (the context it filled) and/or the session's cost so far, for the chat's context meter.
  async recordUsage({ tokens, cost, model }) {
    const t = tokens || {}, turn = { input: Number(t.input) || 0, cacheRead: Number(t.cache?.read) || 0, cacheWrite: Number(t.cache?.write) || 0,
      output: (Number(t.output) || 0) + (Number(t.reasoning) || 0) };
    const used = turn.input + turn.cacheRead + turn.cacheWrite + turn.output;
    const costed = Number.isFinite(cost) ? { cost } : {};
    if (!used) { if (costed.cost != null) this.record({ role: 'usage', ...costed }); return; }
    const max = model ? await this.contextLimit(model) : 0;
    this.record({ role: 'usage', used, turn, ...(max ? { max } : {}), ...(model ? { model } : {}), ...costed });
  }
  // The model's context window, once per model: 2.x reports the session's, 1.x lists it in the provider catalog.
  contextLimit(model) {
    this.limits ||= new Map();
    if (!this.limits.has(model)) this.limits.set(model, (async () => {
      if (this.client.session.contextLimit) return await this.client.session.contextLimit({ sessionID: this.sessionId });
      const m = openCodeModel(model), { data } = await this.client.provider.list({ directory: this.cwd });
      return Number(data?.all?.find(p => p.id === m?.providerID)?.models?.[m?.modelID]?.limit?.context) || 0;
    })().catch(() => 0));
    return this.limits.get(model);
  }
  // sid: the session the item belongs to (a subagent's steps go to its own transcript).
  record(item, sid) {
    sid = sid && this.children.has(sid) ? sid : this.sessionId;
    if (!this.dir || !sid) return;
    try {
      if (this._dirReady !== this.dir) { fs.mkdirSync(this.dir, { recursive: true }); this._dirReady = this.dir; }
      fs.appendFileSync(path.join(this.dir, sid + '.jsonl'), JSON.stringify({ ...item, ts: new Date().toISOString() }) + '\n');
    } catch (err) { console.error('[chat-sdk] opencode transcript', err.message); }
  }
  // started: a subagent's call recorded when it starts; its result is recorded again under the same callId.
  // end: a background job's end ({ status, text }), which updates its call's record the same way.
  recordTool(part, started = false, end = null) {
    if (this.recordedTools.has(part.id)) return;
    const state = part.state || {}, input = state.input ?? {};
    // Only a finished call is final: a turn-end flush of a still-running call must not block its real result arriving late.
    if (!started && (end || state.status === 'completed' || state.status === 'error')) this.recordedTools.add(part.id);
    const detail = typeof input === 'string' ? input : JSON.stringify(input, null, 2);
    const meta = state.metadata || {}, threads = require('./threads');
    const ms = end ? Date.now() - (state.time?.start || Date.now()) : state.time?.end && state.time?.start ? state.time.end - state.time.start : null;
    const agent = part.tool === 'task' && meta.sessionId ? { agent: { toolUseId: part.id, sessionId: meta.sessionId, type: String(input.subagent_type || 'general'),
      description: String(input.description || state.title || ''), prompt: String(input.prompt || ''), model: meta.model?.modelID || null,
      status: started || (meta.background && !end) ? 'running' : end?.status || (state.status === 'error' ? 'failed' : 'completed'), ms }, callId: part.id } : {};
    // A command run in the background (its job may have ended before its call's record).
    const jobEnd = end || (meta.shellID && this.endedJobs.get(meta.shellID)) || null;
    const startDate = new Date(state.time?.start || Date.now()); // a garbage/overflowing start from the server must not throw RangeError here
    const bg = input.background && meta.shellID ? { bg: { command: String(input.command || ''), description: String(input.description || ''), status: jobEnd?.status || 'running',
      taskId: meta.shellID, file: meta.file || null, startedAt: (Number.isNaN(startDate.getTime()) ? new Date() : startDate).toISOString(),
      ...(jobEnd ? { endedAt: new Date().toISOString() } : {}) }, callId: part.id } : {};
    // A task's output wraps its report in <task …><task_result>: the report itself. A job's result is its report / output.
    const output = jobEnd?.text != null ? threads.toolOutput(jobEnd.text)
      : state.status === 'completed' && state.output !== undefined ? threads.toolOutput(state.output)
      // execute/Code-Mode tools carry their result as content blocks (text + file parts), not state.output:
      // the text is the result the chat shows (a screenshot's savedTo path rides in it).
      : state.status === 'completed' && Array.isArray(state.content) ? threads.toolOutput(state.content.map(c => c?.text || '').filter(Boolean).join('\n')) : undefined;
    const report = agent.agent && output ? (/<task_result>\n?([\s\S]*?)\n?<\/task_result>/.exec(output)?.[1] ?? output).trim() : output;
    const files = state.status === 'completed' ? threads.openCodeFiles(part.tool, input, meta, this.cwd) : null; // the changed-files card
    // callId on every row: a turn-end flush records a still-running call (a subagent's step), and its real
    // result lands later — same id, so the transcript merges them into one row instead of showing both.
    this.record({ role: 'tool', callId: part.id, name: String(part.tool || 'tool'), ...(files ? { files } : {}),
      summary: short(state.title || toolSummaryOf(input), 200), detail: short(detail, ACP_TOOL_DETAIL), ...agent, ...bg,
      ...(DELEGATE_TOOL.test(part.tool || '') ? { input: delegateInputOf(input), callId: part.id } : {}), // a delegated subagent (threads.js delegatedSubagents)
      ...(!started && report !== undefined ? { output: report } : {}),
      ...(state.status === 'error' ? { error: true, ...(state.error ? { output: threads.toolOutput(state.error) } : {}) } : {}) }, part.sessionID);
  }
  onCrash(why) {
    this.flushParts();
    for (const part of this.tools.values()) try { this.recordTool(part); } catch (err) { console.error('[chat-sdk]', err); }
    this.tools.clear();
    this.record({ role: 'interrupt', reason: 'crash', text: why || '' });
  }
  onPermission(p) {
    const reply = openCodeAccessReply(this.options.access, p.permission);
    if (reply) { this.client.permission.reply({ requestID: p.id, reply }).catch(() => {}); return; }
    const c = openCodePermissionAsk(p);
    const id = this.addAsk(c.ask, a => {
      this.client.permission.reply({ requestID: p.id, reply: c.replies[a.index] || 'reject', ...(a.text ? { message: a.text } : {}) }).catch(() => {});
    });
    this.asks.get(id).requestId = p.id;
    this.asks.get(id).cancel = () => this.client.permission.reply({ requestID: p.id, reply: 'reject' }).catch(() => {});
  }
  onQuestion(p) {
    const questions = p.questions || [], answers = [];
    const next = i => {
      if (i >= questions.length) { this.client.question.reply({ requestID: p.id, answers }).catch(() => {}); return; }
      const q = questions[i], ask = claudeQuestionAsk({ ...q, multiSelect: q.multiple });
      const id = this.addAsk(ask, a => {
        const labels = (a.indices || []).map(k => ask.options[k]?.label).filter(Boolean);
        answers[i] = a.text != null ? [a.text] : q.multiple ? labels : [ask.options[a.index]?.label ?? ''];
        next(i + 1);
      });
      this.asks.get(id).requestId = p.id;
      this.asks.get(id).cancel = () => this.client.question.reject({ requestID: p.id }).catch(() => {});
    };
    next(0);
  }
  async listSkills() {
    let remote = [];
    try {
      const { data } = await this.client.app.skills({ directory: this.cwd });
      remote = (data || []).filter(skill => /^[\w:.-]+$/.test(skill.id || skill.name))
        .map(skill => ({ name: skill.id || skill.name, description: skill.description }));
    } catch {}
    const { listOpenCodeSkills, dedupeSkills } = require('./chat-complete');
    return dedupeSkills([...remote, ...listOpenCodeSkills(this.cwd, undefined, this.env)]);
  }
  send(text, { steer, options, images = [] } = {}) {
    if (options) this.options = options;
    const model = openCodeModel(this.options.model);
    const variant = this.options.effort === 'default' ? undefined : this.options.effort;
    const rev = this.interruptRevision || 0;
    const parts = [{ type: 'text', text }, ...images.map(image => ({ type: 'file', mime: image.mediaType, url: `data:${image.mediaType};base64,${image.data}` }))];
    // OpenCode 2.x natively steers a prompt posted mid-turn into the running execution (one idle ends both).
    if (steer && this.busy && this.waiting > 0 && this.sessionId) {
      this.record({ role: 'user', text });
      return (async () => {
        if (!this.alive || rev !== (this.interruptRevision || 0)) return false;
        this.inPrompt = true;
        try {
          const r = await this.post(text, parts, model, variant);
          const error = openCodeError(r?.data?.info?.error) || this.lastError;
          if (error) {
            if (!this.aborted && this.waiting) this.endTurn(error);
          } else if (!this.waiting) {
            this.waiting = 1;
            this.setBusy(true);
          } else if (this.pendingIdle) {
            this.pendingIdle = false;
          }
          return true;
        } catch (err) {
          if (!this.aborted && this.waiting) this.endTurn(openCodeTransportError(err) ? 'connection lost' : openCodeError(err) || 'OpenCode could not take the message');
          return false;
        } finally {
          this.inPrompt = false;
        }
      })();
    }
    this.waiting++;
    this.setBusy(true);
    // Queued non-steer turns run one at a time, waiting for the previous turn's idle event.
    const run = async () => {
      if (!this.alive || rev !== (this.interruptRevision || 0)) {
        if (--this.waiting <= 0) { this.waiting = 0; this.setBusy(false); }
        return;
      }
      const ended = new Promise(resolve => { this.turnEnded = resolve; });
      this.aborted = false;
      this.lastError = null; // an error between turns (a dropped event stream) must not fail this one
      this.pendingIdle = false;
      this.record({ role: 'user', text });
      try {
        this.inPrompt = true;
        // A synchronous `session.prompt` holds its HTTP response open for the whole turn. Node's fetch gives up
        // after 5 minutes of waiting for response headers, so a long turn dies with a bare "fetch failed" while
        // OpenCode is still working. The async endpoint returns at once; the SSE stream carries the result and
        // the turn's idle event, so a turn can run for hours.
        const r = await this.post(text, parts, model, variant);
        const error = openCodeError(r?.data?.info?.error) || this.lastError;
        if (error) this.endTurn(this.aborted ? null : error);
        else if (this.pendingIdle) { this.pendingIdle = false; this.endTurn(this.aborted ? null : this.lastError || null); }
      } catch (err) {
        this.endTurn(this.aborted ? null : openCodeTransportError(err) ? 'connection lost' : openCodeError(err) || 'OpenCode could not take the message');
      } finally {
        this.inPrompt = false; this.aborted = false;
      }
      await ended;
    };
    this.queue = this.queue.then(run, run).catch(err => console.error('[chat-sdk] turn', err));
    return Promise.resolve(true);
  }
  // One message to the server: "/compact" compacts, "/name args" runs one of OpenCode's own commands (the server fills
  // in its template; as a prompt it would stay plain text), anything else is a prompt, its $skills named for the skill tool.
  // shortcut: 1.x answers command/summarize only when the turn ends; past Node's 5-minute fetch limit that reads as a lost connection.
  async post(text, parts, model, variant) {
    const base = { sessionID: this.sessionId, directory: this.cwd }, agent = this.options.access === 'plan' ? { agent: 'plan' } : {};
    const cmd = parts.length === 1 && /^\/([\w:.\/-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (cmd?.[1] === 'compact') return this.client.session.summarize({ ...base, ...(model ? { providerID: model.providerID, modelID: model.modelID } : {}) });
    if (cmd && require('./chat-complete').listCommands('opencode', this.cwd, undefined, this.env).some(c => c.custom && c.name === cmd[1])) {
      return this.client.session.command({ ...base, command: cmd[1], arguments: cmd[2] || '', ...agent,
        ...(model ? { model: `${model.providerID}/${model.modelID}` } : {}), ...(model && variant ? { variant } : {}) });
    }
    const skills = [...new Set([...skillReferences(text)].map(m => m[1]))];
    if (skills.length) {
      const known = new Set((await this.listSkills().catch(() => [])).map(s => s.name)), used = skills.filter(n => known.has(n));
      if (used.length) parts = [{ type: 'text', text: `${text}\n\n(Load and follow the skill${used.length > 1 ? 's' : ''} ${used.map(n => `"${n}"`).join(', ')} with your skill tool.)` }, ...parts.slice(1)];
    }
    return this.client.session.promptAsync({ ...base, ...(model ? { model } : {}), ...(model && variant ? { variant } : {}), ...agent, parts });
  }
  endTurn(error) {
    if (!this.waiting) return; // a fatal status already ended this turn; the prompt settles later
    this.turnEnded?.(); this.turnEnded = null;
    this.flushParts();
    clearTimeout(this.lateFlush);
    this.lateFlush = setTimeout(() => this.flushParts(), 800); // a final delta can follow the prompt's resolution
    for (const part of this.tools.values()) try { this.recordTool(part); } catch (err) { console.error('[chat-sdk]', err); }
    this.tools.clear();
    if (--this.waiting <= 0) { this.waiting = 0; this.setBusy(false, error ? { error } : {}); }
    else if (error) this.emit('idle', { error });
  }
  interrupt() {
    this.interruptRevision = (this.interruptRevision || 0) + 1;
    this.aborted = true;
    for (const [id, a] of this.asks) { a.cancel?.(); this.asks.delete(id); this.emit('ask-done', { id }); }
    if (this.sessionId) this.client?.session.abort({ sessionID: this.sessionId }).catch(() => {});
  }
  setAccess(access) { this.options = { ...this.options, access }; }
  stop() {
    this.silent = true;
    this.alive = this.busy = false;
    clearTimeout(this.lateFlush);
    this.abortEvents?.abort();
    try { this.server?.kill(); } catch {}
  }
}
function openCodeEfforts(variants) {
  const ids = Array.isArray(variants) ? variants.map(variant => variant?.id) : Object.keys(variants || {});
  return ['default', ...new Set(ids.filter(id => typeof id === 'string' && id && id !== 'default'))];
}
function openCodeModels(bin, env, cwd) {
  return withOpenCodeServer(bin, env, cwd, async (client, signal) => {
    try {
      const { data } = await client.provider.list({ directory: cwd }, { signal });
      const connected = new Set(data.connected);
      return data.all.filter(provider => connected.has(provider.id)).flatMap(provider =>
        Object.values(provider.models).map(model => ({
          id: `${provider.id}/${model.id}`, name: `${model.name} · ${provider.name}`,
          efforts: openCodeEfforts(model.variants), defaultEffort: 'default',
        }))).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      console.error('[chat-sdk] OpenCode models probe failed:', err?.message || err);
      throw err;
    }
  });
}
// ── ZCode ──
// Its desktop AppImage ships the agent CLI without the TUI, and `zcode app-server` has no published protocol, so a
// chat runs each turn headless: `zcode --prompt … --output-format stream-json`, continuing with --resume. The model is
// a config pick, not a flag: the turn gets a copy of the user's provider file with defaultModelSelection set
// (ZCODE_PERSONAL_PROVIDER_CONFIG_FILE). A session keeps the model it started with, so app.js starts a new session
// (the history handed over) when the model or effort changes. The chat records the transcript, like ACP.
const ZCODE_V2 = home => path.join(home, '.zcode', 'v2');
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// The reasoning levels each model takes: ZCode's built-in model rules (anchored regexes, the last match wins).
function zcodeReasoning(home) {
  let rules = [];
  try {
    const root = path.join(ZCODE_V2(home), 'runtime', 'provider');
    const files = fs.readdirSync(root).flatMap(p => fs.readdirSync(path.join(root, p)).flatMap(v => fs.readdirSync(path.join(root, p, v))
      .map(e => path.join(root, p, v, e, 'zcode-builtin.json')))).filter(f => fs.existsSync(f));
    const newest = files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    rules = (readJson(newest)?.config?.modelConfigRules?.modelRules || []).filter(r => r.config?.optionSpecs?.reasoningLevel?.values?.length);
  } catch {}
  return modelId => {
    let values = ['disabled', 'enabled'];
    for (const r of rules) { try { if (new RegExp(`^(?:${r.modelMatch})$`, 'i').test(modelId)) values = r.config.optionSpecs.reasoningLevel.values; } catch {} }
    return values;
  };
}
// The picker's models: the user's own providers. Account plans (Start Plan, Coding Plan) are left out: the headless CLI
// doesn't see the desktop's account connection and silently runs its first personal model instead.
function zcodeModels(home = require('os').homedir()) {
  const rules = readJson(path.join(ZCODE_V2(home), 'provider_config.json'))?.config?.providerConfigRules?.providerRules || [];
  const levels = zcodeReasoning(home);
  return rules.filter(p => p.enabled !== false && p.providerId && !String(p.providerId).includes('/')).flatMap(p => {
    const ids = p.config?.modelOrder?.length ? p.config.modelOrder : p.config?.personalModelIds || [];
    return ids.map(modelId => {
      const values = levels(modelId), toggle = values.includes('disabled');
      // On/off reasoning is the model's own default (on); only real levels are offered.
      return { id: `${p.providerId}/${modelId}`, name: `${modelId} · ${p.providerName || 'ZCode'}`,
        efforts: toggle ? ['default'] : values, defaultEffort: toggle ? 'default' : values.at(-1) };
    });
  });
}
// The turn's provider file: the user's own with the picked model as the default (or none: ZCode's own default).
function zcodeProviderFile(file, home, o = {}) {
  const at = String(o.model || '').indexOf('/');
  if (!o.model || o.model === 'default' || at < 1) return null;
  const providerId = o.model.slice(0, at), modelId = o.model.slice(at + 1);
  const values = zcodeReasoning(home)(modelId);
  const reasoningLevel = values.includes(o.effort) ? o.effort : values.at(-1);
  const cfg = readJson(path.join(ZCODE_V2(home), 'provider_config.json')) || { schemaVersion: 1, config: { providerConfigRules: { providerRules: [] }, modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] } } };
  cfg.config.defaultModelSelection = { providerId, modelId, options: { reasoningLevel } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 }); // a copy of the user's file: it holds their API keys
  return file;
}
// Permission modes: plan (read only), build (its default), yolo (everything).
const ZCODE_MODES = new Set(['plan', 'build', 'edit', 'yolo', 'guarded']);
class ZCodeSession extends AcpSession {
  start({ bin, cwd, env, options = {}, resume, transcriptDir, extraArgs = [] }) {
    Object.assign(this, { bin, cwd, env, options, extraArgs, dir: transcriptDir, tools: new Map(), buf: null, waiting: 0, queue: Promise.resolve(), early: [], seenQuestionCalls: new Set(), turnQuestion: null });
    this.home = require('os').homedir();
    this.configFile = transcriptDir && path.join(path.dirname(transcriptDir), 'zcode', crypto.createHash('sha1').update(this.key).digest('hex').slice(0, 16) + '.json');
    this.alive = true; // no process between turns: each turn runs its own
    if (resume) { this.sessionId = resume; this.emit('session', { sessionId: resume }); }
    return Promise.resolve({ ok: true, sessionId: this.sessionId, models: null });
  }
  // A first turn's records wait for the session id ZCode picks.
  record(item) {
    if (!this.sessionId) { this.early.push({ ...item, ts: new Date().toISOString() }); return; }
    super.record(item);
  }
  onMessage(m) {
    if (m.sessionId && !this.sessionId) {
      this.sessionId = m.sessionId;
      this.emit('session', { sessionId: m.sessionId });
      for (const item of this.early.splice(0)) this.record(item);
    }
    const p = m.payload || {};
    if (m.type === 'model.streaming') {
      if (p.kind === 'text_delta' || p.kind === 'reasoning_delta') {
        const role = p.kind === 'text_delta' ? 'assistant' : 'thinking';
        if (this.buf?.role !== role) this.flush();
        this.buf ||= { role, text: '' };
        this.buf.text += p.delta || '';
      } else if (p.kind === 'tool_call' && p.toolCallId) {
        this.flush();
        const name = String(p.toolName || 'tool');
        if (ASK_QUESTION_TOOL.test(name)) {
          this.seenQuestionCalls ||= new Set();
          if (!this.seenQuestionCalls.has(p.toolCallId)) {
            const questions = extractToolQuestions(p.input);
            if (questions) this.turnQuestion = { id: p.toolCallId, questions };
          }
          return;
        }
        this.tools.set(p.toolCallId, { id: p.toolCallId, name, input: p.input ?? {} });
      }
    } else if (m.type === 'tool.updated' && p.kind === 'result') {
      if (this.turnQuestion?.id === p.toolCallId) {
        if (p.result?.success === false) { this.seenQuestionCalls?.add(p.toolCallId); this.turnQuestion = null; }
        return;
      }
      if (this.tools.has(p.toolCallId)) {
        const t = this.tools.get(p.toolCallId);
        t.output = p.result?.content ?? '';
        this.recordTool(t, p.result?.success === false);
        this.tools.delete(p.toolCallId);
      }
    } else if (m.type === 'turn.failed') this.turnError = p.error?.message || 'The turn failed';
    else if (m.type === 'turn.completed') this.turnError = null;
  }
  send(text, { steer, options } = {}) {
    if (options) this.options = options;
    this.clearToolAsks();
    const rev = this.interruptRevision || 0;
    const wasBusy = this.busy;
    this.waiting++;
    this.setBusy(true);
    // Headless zcode runs one prompt per process: steering cancels the running turn immediately so the
    // steered prompt resumes the session right away instead of waiting for the old turn to finish.
    if (steer && wasBusy && this.proc) {
      this.stopping = true;
      try { this.proc.kill('SIGINT'); } catch {}
    }
    this.queue = this.queue.catch(() => {}).then(() => new Promise(resolve => {
      if (!this.alive || rev !== (this.interruptRevision || 0)) {
        if (--this.waiting <= 0) { this.waiting = 0; this.setBusy(false); }
        return resolve();
      }
      this.record({ role: 'user', text });
      const o = this.options || {}, mode = ZCODE_MODES.has(o.access) ? o.access : 'yolo';
      let env = this.env;
      try { const f = this.configFile && zcodeProviderFile(this.configFile, this.home, o); if (f) env = { ...env, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: f }; }
      catch (err) { console.error('[chat-sdk] zcode model', err.message); }
      // --prompt=… so a message starting with "-" isn't read as a flag. No question/plan-mode tools: nothing could answer them.
      const args = [`--prompt=${text}`, '--output-format', 'stream-json', '--no-color', '--mode', mode, '--cwd', this.cwd || this.home,
        '--disallowed-tools', 'AskUserQuestion EnterPlanMode ExitPlanMode', ...(this.sessionId ? ['--resume', this.sessionId] : []), ...this.extraArgs];
      const launch = resolveLaunch(this.bin, args);
      if (!launch) { this.endTurn(`Cannot run ${this.bin}`); return resolve(); }
      this.turnError = undefined; this.stderr = '';
      const proc = this.proc = spawn(launch.file, launch.args, { cwd: this.cwd || this.home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let buf = '';
      proc.stdout.on('data', d => {
        buf += d;
        let start = 0;
        for (let i; (i = buf.indexOf('\n', start)) >= 0;) {
          const line = buf.slice(start, i).trim(); start = i + 1;
          let msg; try { msg = JSON.parse(line); } catch { continue; }
          try { this.onMessage(msg); } catch (err) { console.error('[chat-sdk]', err); }
        }
        if (start) buf = buf.slice(start);
        if (buf.length > 16 * 1024 * 1024) buf = buf.slice(-16 * 1024 * 1024); // a CLI streaming without newlines must not grow this without bound
      });
      proc.stderr.on('data', d => { this.stderr = (this.stderr + d).slice(-4000); });
      let done = false;
      const finish = (code, err) => {
        if (done) return; done = true;
        if (this.proc === proc) this.proc = null;
        // stderr ends in a stack trace: its first line names the problem.
        const why = err?.message || this.turnError || (code && !this.stopping ? this.stderr.split('\n').find(l => /error/i.test(l))?.trim() || `exited with code ${code}` : null);
        this.stopping = false;
        try { this.endTurn(why); } catch (err) { console.error('[chat-sdk]', err); }
        resolve();
      };
      proc.on('exit', code => finish(code));
      proc.on('error', err => finish(1, err));
    })).catch(err => console.error('[chat-sdk] turn', err));
    return Promise.resolve(true);
  }
  interrupt() {
    this.interruptRevision = (this.interruptRevision || 0) + 1;
    this.clearToolAsks();
    if (!this.proc) return;
    this.stopping = true;
    try { this.proc.kill('SIGINT'); } catch {}
  }
  setAccess(access) { this.options = { ...this.options, access }; } // applies from the next turn
  stop() {
    this.silent = true; this.alive = false;
    try { this.proc?.kill('SIGINT'); } catch {}
  }
}

const toolSummaryOf = input => { try { return require('./threads').toolSummary(input); } catch { return ''; } };

const SESSIONS = { claude: ClaudeSession, codex: CodexSession, antigravity: AcpSession, opencode: OpenCodeSession, zcode: ZCodeSession };
const sessions = new Map();

// env(key, harness) / args(harness): the provider's env vars and extra launch arguments (Settings > Providers).
// TerminalVibe's delegate_task MCP server (delegate-mcp.js) for a chat agent: subagents on Codex, Claude Code or
// OpenCode. Returns the flags (Claude, Codex) and env that add it to the agent's own MCP servers. Its settings ride in
// the agent's env (none secret; each harness's API keys are read by the server from providers.json). Only
// ELECTRON_RUN_AS_NODE goes in the server's own config: in the agent's env it would turn any Electron app the agent
// runs into Node.
// ponytail: Antigravity (ACP mcpServers) isn't wired; the server keeps the access picked when the agent started.
const DELEGATE_ENV = ['TERMINALVIBE_DELEGATE_HARNESS', 'TERMINALVIBE_DELEGATE_LAUNCH', 'TERMINALVIBE_DELEGATE_ACCESS', 'TERMINALVIBE_DELEGATE_ACCESS_FILE', 'TERMINALVIBE_DELEGATE_CWD', 'TERMINALVIBE_DATA_DIR', 'TERMINALVIBE_CONTROL_FILE', 'TERMINALVIBE_PANE_ID'];
// The chat's permission pick as the subagent's access. A headless subagent can't ask, so it never gets more than
// the chat allows without asking: Ask first in Codex, OpenCode or Antigravity (which run the tool without a card)
// is read only; Claude Code asks before the tool runs, so its Ask first may edit.
function delegateAccess(harness, a) {
  if (a === 'full' || a === 'bypassPermissions') return 'full';
  if (a === 'plan' || a === 'read-only') return 'read-only';
  if (harness === 'claude' || a === 'workspace-write' || a === 'auto' || a === 'accept-edits' || a === 'acceptEdits') return 'edits';
  return 'read-only';
}
// The current pick, read by the server on every call: a permission change in the chat applies to the next subagent.
const writeDelegateAccess = (file, harness, access) => {
  if (!file || access === undefined) return;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, delegateAccess(harness, access)); } catch {}
};
// The chat's model, for a browser worker (delegate_task browser:true) that should run on the same one.
const writeDelegateModel = (file, harness, o) => {
  if (!file || !o || (o.model === undefined && o.effort === undefined)) return;
  const pick = v => typeof v === 'string' && v && v !== 'default' ? v : '';
  const model = pick(o.model), effort = harness === 'opencode' && model ? pick(o.effort) : '';
  try { fs.writeFileSync(file.replace(/\.access$/, '.model'), `${harness} ${model}${effort ? `#${effort}` : ''}`); } catch {}
};
// A small native program (mcp-front.rs) in front of the server: it starts it on the first tool call and lets it go
// again after 3 idle minutes, so an agent that isn't using the tools costs ~1 MB. A build without it: the server alone.
const MCP_FRONT = path.join(__dirname, process.platform === 'win32' ? 'mcp-front.exe' : 'mcp-front').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
function mcpFront(harness, dataDir, platform) {
  if (platform !== process.platform || !dataDir) return [];
  try {
    fs.accessSync(MCP_FRONT, fs.constants.X_OK); // not built, or not executable: the server alone
    const text = require('./delegate-mcp').frontReplies(harness);
    const file = path.join(dataDir, 'delegate', `mcp-${crypto.createHash('sha1').update(text).digest('hex').slice(0, 16)}.txt`);
    if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
    return [MCP_FRONT, file];
  } catch { return []; }
}
function delegateMcp(opts, env, dataDir, platform = process.platform) {
  if (!opts.genericAcp && !['claude', 'codex', 'opencode', 'antigravity'].includes(opts.harness)) return { args: [], env: {} };
  const found = require('./providers').detect(['codex', 'claude', 'opencode'], env);
  // A Windows .cmd that isn't an npm shim can't be started without a shell (which would reparse the prompt): left out.
  const launch = Object.fromEntries(Object.entries(found).filter(([, bin]) => bin).map(([name, bin]) => [name, resolveLaunch(bin, [], platform)])
    .filter(([, l]) => l?.file && (platform !== 'win32' || !/\.(cmd|bat)$/i.test(l.file))));
  const accessFile = dataDir && opts.key ? path.join(dataDir, 'delegate', crypto.createHash('sha1').update(String(opts.key)).digest('hex').slice(0, 16) + '.access') : '';
  writeDelegateAccess(accessFile, opts.harness, opts.access ?? 'default');
  writeDelegateModel(accessFile, opts.harness, opts);
  const serverEnv = {
    TERMINALVIBE_DELEGATE_HARNESS: opts.harness,
    TERMINALVIBE_DELEGATE_LAUNCH: JSON.stringify(launch),
    TERMINALVIBE_DELEGATE_ACCESS: delegateAccess(opts.harness, opts.access),
    ...(accessFile ? { TERMINALVIBE_DELEGATE_ACCESS_FILE: accessFile } : {}),
    TERMINALVIBE_DELEGATE_CWD: opts.cwd || '',
    ...(dataDir ? { TERMINALVIBE_DATA_DIR: dataDir } : {}),
    ...(env?.TERMINALVIBE_CONTROL_FILE ? { TERMINALVIBE_CONTROL_FILE: env.TERMINALVIBE_CONTROL_FILE } : {}),
    ...(env?.TERMINALVIBE_PANE_ID ? { TERMINALVIBE_PANE_ID: env.TERMINALVIBE_PANE_ID } : {}),
  };
  // The same subagent rules for every harness; none when no harness can run one. (Codex: its developer instructions.)
  const rules = Object.keys(launch).length ? subagentRules(opts.harness) : '';
  // Packaged: the script is unpacked from app.asar (asarUnpack) so the agent can run it.
  const script = path.join(__dirname, 'delegate-mcp.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const front = mcpFront(opts.harness, dataDir, platform);
  const [command, ...args] = [...front, process.execPath, script, ...(front.length ? ['--idle=180000'] : [])];
  if (opts.harness === 'claude') {
    return { accessFile, env: { ...serverEnv, MCP_TOOL_TIMEOUT: '3600000' },
      args: ['--mcp-config', JSON.stringify({ mcpServers: { terminalvibe: { type: 'stdio', command, args, env: { ELECTRON_RUN_AS_NODE: '1' } } } }), ...(rules ? ['--append-system-prompt', rules] : [])] };
  }
  if (opts.harness === 'codex') {
    const toml = JSON.stringify; // a JSON string is a valid TOML basic string
    // Codex passes only a few env vars to MCP servers: env_vars forwards these by name (values never in the args).
    // approve: Codex would refuse the call under Full access (no approvals) otherwise; the subagent never gets more
    // than the chat's current pick (delegateAccess), which is how Codex itself treats Ask first.
    return { accessFile, env: serverEnv, args: ['-c', `mcp_servers.terminalvibe.command=${toml(command)}`, '-c', `mcp_servers.terminalvibe.args=${toml(args)}`,
      '-c', 'mcp_servers.terminalvibe.env={ELECTRON_RUN_AS_NODE="1"}', '-c', `mcp_servers.terminalvibe.env_vars=[${DELEGATE_ENV.map(toml).join(',')}]`,
      '-c', 'mcp_servers.terminalvibe.tool_timeout_sec=3600', '-c', 'mcp_servers.terminalvibe.default_tools_approval_mode="approve"',
      // Codex's own agents never show in the chat and can't be stopped from it.
      ...(rules ? ['-c', 'features.multi_agent=false'] : [])] };
  }
  if (opts.harness === 'antigravity' || opts.genericAcp) {
    // ACP takes MCP servers on session/new|load|resume, env as name/value pairs (over stdio, never a command line).
    return { accessFile, env: {}, args: [], mcpServers: [{ name: 'terminalvibe', command, args,
      env: Object.entries({ ELECTRON_RUN_AS_NODE: '1', ...serverEnv }).map(([name, value]) => ({ name, value })) }] };
  }
  let config = {}; try { config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}') || {}; } catch {}
  if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
  config.mcp = { ...config.mcp, terminalvibe: { type: 'local', command: [command, ...args], environment: { ELECTRON_RUN_AS_NODE: '1' }, enabled: true, timeout: 3600000,
    // 2.x hides MCP tools behind a script tool (`execute`): a subagent started from one had no row in the chat. Tools of their
    // own, as Claude Code and Codex have them. 1.x has them already, and doesn't know the setting.
    ...(opts.openCodeV2 ? { codemode: false } : {}) } };
  if (rules && dataDir) {
    const file = path.join(dataDir, 'delegate', 'opencode-rules.md');
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rules); config.instructions = [...(Array.isArray(config.instructions) ? config.instructions : []), file]; } catch {}
  }
  return { accessFile, env: { ...serverEnv, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, args: [] };
}

// Claude Code keeps only the last --append-system-prompt: the user's own (Settings > Providers) and ours become one.
function joinSystemPrompt(args) {
  const flag = '--append-system-prompt', texts = [], rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) texts.push(args[++i]);
    else if (args[i].startsWith(flag + '=')) texts.push(args[i].slice(flag.length + 1));
    else rest.push(args[i]);
  }
  return texts.length ? [...rest, flag, texts.join('\n\n')] : rest;
}

function register(ipcMain, { send, env: makeEnv, args: launchArgs = () => [], version, dataDir, openCodeIsV2 = async () => false }) {
  // Cache Antigravity's catalog and coalesce concurrent OpenCode probes for the same project.
  const modelCache = new Map();
  ipcMain.handle('chat-sdk:models', async (_e, harness, bin, cwd) => {
    if (harness === 'opencode' && typeof bin === 'string') {
      const home = require('os').homedir();
      const directory = typeof cwd === 'string' && path.isAbsolute(cwd) && fs.existsSync(cwd) ? cwd : home;
      const key = JSON.stringify([bin, directory]);
      // A failure rejects (not null): app.js retries once, keeps its saved list and shows why.
      if (!modelCache.has(key)) modelCache.set(key, openCodeModels(bin, makeEnv('models-probe', harness), directory)
        .finally(() => modelCache.delete(key))); // only coalesces: app.js decides when its saved list is stale
      return modelCache.get(key);
    }
    if (harness === 'zcode') return zcodeModels();
    const acpCfg = typeof harness === 'string' ? require('./providers').load()[harness] : null;
    if (acpCfg?.source) {
      // A registry/local ACP agent: probe its models from a throwaway session, like Antigravity's.
      // Never downloads an unprepared binary just to list models (the chat start prepares it).
      const key = `acp:${harness}`;
      if (!modelCache.has(key)) modelCache.set(key, (async () => {
        try {
          const env = makeEnv('models-probe', harness);
          const launch = await require('./acp-registry').resolveLaunch({ ...acpCfg, agentId: acpCfg.agentId || harness }, env, { prepare: false });
          return await acpProbeModels(launch, env, require('os').tmpdir(), harness);
        } catch { return []; }
      })().finally(() => modelCache.delete(key)));
      return modelCache.get(key);
    }
    if (harness !== 'antigravity' || typeof bin !== 'string') return [];
    if (!modelCache.has(bin)) modelCache.set(bin, acpProbeModels(bin, makeEnv('models-probe', harness), require('os').tmpdir()).catch(() => { modelCache.delete(bin); return []; }));
    return modelCache.get(bin);
  });
  // Per-model effort probe for ACP agents whose effort/reasoning options depend on the selected model
  // (e.g. Kilo returns only the default model's effort on session/new and sends each model's real
  // effort options in session/set_config_option). Keeps a warm probe session for 20s while browsing.
  const acpEffortProbes = new Map(); // harness -> { session, timer, queue }
  ipcMain.handle('chat-sdk:model-efforts', async (_e, harness, modelId) => {
    if (typeof harness !== 'string' || typeof modelId !== 'string' || !modelId || modelId === 'default') return null;
    const acpCfg = require('./providers').load()[harness];
    if (!acpCfg?.source && harness !== 'antigravity') return null;
    let entry = acpEffortProbes.get(harness);
    if (!entry) {
      entry = { session: null, timer: null, queue: Promise.resolve() };
      acpEffortProbes.set(harness, entry);
    }
    const run = async () => {
      clearTimeout(entry.timer);
      if (!entry.session?.alive) {
        const env = makeEnv('effort-probe', harness);
        const s = new AcpSession('effort-probe:' + harness, harness, () => {});
        const cwd = require('os').tmpdir();
        try {
          if (acpCfg?.source) {
            const launch = await require('./acp-registry').resolveLaunch({ ...acpCfg, agentId: acpCfg.agentId || harness }, env, { prepare: false });
            await s.start({ env, launch, fullAccessArgs: [], extraArgs: [], cwd, clientVersion: version });
          } else {
            return null;
          }
          entry.session = s;
        } catch {
          s.stop();
          return null;
        }
      }
      const s = entry.session;
      const modelCfgId = s.config.find(c => c?.category === 'model' || c?.id === 'model')?.id || 'model';
      let r = await s.rpc('session/set_config_option', { sessionId: s.sessionId, configId: modelCfgId, value: modelId }).catch(() => null);
      if (r?.configOptions) s.config = r.configOptions;
      else if (s.modelIds?.includes(modelId)) {
        const r2 = await s.rpc('session/set_model', { sessionId: s.sessionId, modelId }).catch(() => null);
        if (r2?.configOptions) { s.config = r2.configOptions; r = r2; }
      }
      entry.timer = setTimeout(() => {
        entry.timer = null;
        if (entry.session) { try { entry.session.stop(); } catch {} entry.session = null; }
        acpEffortProbes.delete(harness);
      }, 20000);
      entry.timer.unref?.();
      return r?.configOptions ? acpModelEfforts(r.configOptions) : null;
    };
    const p = entry.queue.then(run, run);
    entry.queue = p.catch(() => {});
    return p;
  });
  const emit = (key, ev) => send('chat-sdk:event', { key, ...ev });
  const get = key => { const s = sessions.get(key); return s?.alive ? s : null; };
  ipcMain.handle('chat-sdk:skills', async (_e, harness, key, bin, cwd) => {
    const live = get(key);
    const directory = typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : live?.cwd || require('os').homedir();
    const { listClaudeSkills, listOpenCodeSkills, listAntigravitySkills, listAgentSkills, dedupeSkills } = require('./chat-complete');
    const withAgentSkills = list => dedupeSkills([...(list || []), ...listAgentSkills(directory)]);
    const withAgySkills = list => dedupeSkills([...(list || []), ...listAntigravitySkills(directory, undefined, makeEnv(key, harness))]);
    if (harness === 'claude') {
      return listClaudeSkills(directory, undefined, makeEnv(key, harness));
    }
    if (harness === 'opencode') {
      if (live?.harness === 'opencode' && live.sessionId && (!cwd || cwd === live.cwd) && live instanceof OpenCodeSession) {
        return live.listSkills();
      }
      return listOpenCodeSkills(directory, undefined, makeEnv(key, harness));
    }
    if (live?.harness === harness && live.sessionId && (!cwd || cwd === live.cwd)
      && (live instanceof CodexSession || live instanceof AcpSession)) {
      const merge = harness === 'antigravity' ? withAgySkills : withAgentSkills;
      return merge(await live.listSkills().catch(() => []));
    }
    if (harness === 'zcode') return listAgentSkills(directory);
    if (harness === 'antigravity') {
      const probed = typeof bin === 'string' ? await acpProbe(bin, makeEnv(key, harness), directory, session => session.listSkills()).catch(() => []) : [];
      return withAgySkills(probed);
    }
    if (typeof bin !== 'string' || harness !== 'codex') return listAgentSkills(directory);
    const probe = new CodexSession(key, 'codex', () => {});
    const timer = setTimeout(() => probe.stop(), 10000);
    try {
      await probe.initialize({ bin, cwd: directory, env: makeEnv(key, harness), clientVersion: version });
      return withAgentSkills(await probe.listSkills());
    } catch {
      return listAgentSkills(directory);
    } finally {
      clearTimeout(timer);
      probe.stop();
    }
  });
  ipcMain.handle('chat-sdk:start', async (_e, key, opts = {}) => {
    const S = SESSIONS[opts.harness];
    // A dynamic ACP provider (Settings > Providers: ACP Registry or Local ACP command) runs as a
    // generic ACP session; its launch is resolved (and its binary prepared) by acp-registry.js.
    const acpCfg = !S && typeof opts.harness === 'string' ? require('./providers').load()[opts.harness] : null;
    const genericAcp = !!acpCfg?.source;
    if ((!S && !genericAcp) || typeof key !== 'string' || (!genericAcp && typeof opts.bin !== 'string')) return { ok: false, error: 'Unsupported agent' };
    sessions.get(key)?.stop();
    if (opts.cwd && !fs.existsSync(opts.cwd)) return { ok: false, error: `The project folder no longer exists: ${opts.cwd}` };
    const s = new (genericAcp ? AcpSession : S)(key, opts.harness, emit);
    sessions.set(key, s);
    try {
      const env = makeEnv(key, opts.harness);
      let mcp = { args: [], env: {} };
      try { mcp = delegateMcp({ ...opts, key, genericAcp, openCodeV2: opts.harness === 'opencode' && await openCodeIsV2(opts.bin) }, env, dataDir); } catch (err) { console.error('[chat-sdk] subagent tool', err.message); } // the agent starts without it
      s.delegateAccessFile = mcp.accessFile;
      if (genericAcp) {
        const launch = await require('./acp-registry').resolveLaunch({ ...acpCfg, agentId: acpCfg.agentId || opts.harness }, env);
        return await s.start({ ...opts, env: { ...env, ...mcp.env }, launch, fullAccessArgs: [], extraArgs: [],
          mcpServers: mcp.mcpServers || [], clientVersion: version, transcriptDir: dataDir && path.join(dataDir, 'acp') });
      }
      return await s.start({ ...opts, env: { ...env, ...mcp.env }, extraArgs: opts.harness === 'claude' ? joinSystemPrompt([...launchArgs(opts.harness), ...mcp.args]) : [...launchArgs(opts.harness), ...mcp.args], mcpServers: mcp.mcpServers || [],
        clientVersion: version, transcriptDir: dataDir && path.join(dataDir, 'acp') });
    } catch (err) {
      s.stop();
      return { ok: false, error: err.message || 'Could not start the agent' };
    }
  });
  ipcMain.handle('chat-sdk:send', async (_e, key, text, opts) => {
    const s = get(key);
    if (!s) return { ok: false, error: 'The agent is not running' };
    writeDelegateAccess(s.delegateAccessFile, s.harness, opts?.options?.access); // the turn's permission pick
    writeDelegateModel(s.delegateAccessFile, s.harness, opts?.options);
    try { await s.send(String(text), opts || {}); return { ok: true }; } catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('chat-sdk:interrupt', (_e, key) => { get(key)?.interrupt(); return true; });
  ipcMain.handle('chat-sdk:stop-task', (_e, key, id) => { get(key)?.stopTask?.(String(id)); return true; });
  ipcMain.handle('chat-sdk:respond', (_e, key, id, answer) => !!get(key)?.respond(String(id), answer));
  ipcMain.handle('chat-sdk:set-access', (_e, key, access) => { const s = get(key); s?.setAccess(access); writeDelegateAccess(s?.delegateAccessFile, s?.harness, access); return true; });
  ipcMain.handle('chat-sdk:stop', (_e, key) => { sessions.get(key)?.stop(); sessions.delete(key); return true; });
  ipcMain.handle('chat-sdk:status', (_e, key) => { const s = get(key); return s ? { alive: true, busy: s.busy, sessionId: s.sessionId, harness: s.harness } : { alive: false }; });
}
function stopAll() { for (const s of sessions.values()) s.stop(); sessions.clear(); }
function stop(key) { sessions.get(key)?.stop(); sessions.delete(key); }
// The live agent process of a chat (agent-procs.js skips its tree).
// The agent's own process, skipped by the leftover-process scan: OpenCode's is its `opencode serve` (this.server).
function sessionPid(key) { const s = sessions.get(key); return s?.alive ? s.proc?.pid || s.server?.pid || null : null; }
// Task manager roots: each live chat agent, keyed like a terminal (its chat tab / thread id).
const sessionRoots = () => [...sessions.keys()].map(id => ({ id, pid: sessionPid(id) })).filter(r => r.pid);

module.exports = { register, stopAll, stop, sessionPid, sessionRoots, resolveLaunch, zcodeModels, zcodeProviderFile, ZCodeSession, claudePermissionAsk, claudeQuestionAsk, extractToolQuestions, toolQuestionAsk, formatQuestionAnswers, codexAsk, codexAccess, codexTurnParams, acpModels, acpLaunchOf, acpPermissionAsk, acpAutoApproveReply, AcpSession, OpenCodeSession, openCodeModels, openCodeModel, openCodePermissionAsk, openCodeAccessReply };

if (require.main === module) {
  const assert = require('assert');
  // npm shims run their script with node; native binaries and other platforms run as-is.
  const shim = '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
  assert.deepStrictEqual(resolveLaunch('C:\\npm\\codex.cmd', ['app-server'], 'win32', () => shim),
    { file: 'node', args: ['C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js', 'app-server'] });
  const codexNative = `C:\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\${process.arch === 'arm64' ? 'codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc' : 'codex-win32-x64\\vendor\\x86_64-pc-windows-msvc'}\\bin\\codex.exe`;
  assert.deepStrictEqual(resolveLaunch('C:\\npm\\codex.cmd', ['app-server'], 'win32', () => shim, p => p === codexNative),
    { file: codexNative, args: ['app-server'] }, 'codex.cmd resolves directly to native codex.exe when installed');
  assert.deepStrictEqual(resolveLaunch('C:\\bin\\claude.exe', ['-p'], 'win32'), { file: 'C:\\bin\\claude.exe', args: ['-p'] });
  assert.deepStrictEqual(resolveLaunch('/usr/bin/codex', ['app-server'], 'linux'), { file: '/usr/bin/codex', args: ['app-server'] });
  assert.deepStrictEqual(resolveLaunch('C:\\npm\\opencode.cmd', ['serve'], 'win32', () => '"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*'),
    { file: 'C:\\npm\\node_modules\\opencode-ai\\bin\\opencode.exe', args: ['serve'] });
  assert.strictEqual(resolveLaunch('C:\\npm\\odd.cmd', [], 'win32', () => 'no script here'), null);
  // Claude permission asks: a suggestion adds "don't ask again"; a plan approval has its own question.
  const w = claudePermissionAsk({ tool_name: 'Write', display_name: 'Write', input: { file_path: 'a.txt' }, permission_suggestions: [{}], decision_reason: 'why' });
  assert.strictEqual(w.question, 'Allow Write?');
  assert.deepStrictEqual(w.options.map(o => o.label), ['Yes', "Yes, and don't ask again", 'No']);
  assert.deepStrictEqual(w.detail, ['a.txt', 'why']);
  assert.strictEqual(claudePermissionAsk({ tool_name: 'ExitPlanMode', input: { plan: 'step 1\nstep 2' } }).detail.length, 2);
  const q = claudeQuestionAsk({ question: 'Pick?', header: 'H', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B' }] });
  assert.deepStrictEqual(q.options.map(o => o.label), ['A', 'B', ASK_INPUT, 'Submit']);
  assert.strictEqual(q.header, 'H');
  // Codex: the offered decisions, and full access as never-ask + no sandbox, per thread and per turn.
  const c = codexAsk('item/commandExecution/requestApproval', { command: 'ls', reason: 'List?', availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['ls'] } }, 'cancel'] });
  assert.deepStrictEqual(c.ask.options.map(o => o.label), ['Yes', "Yes, and don't ask again for this command", 'No, and stop']);
  assert.deepStrictEqual(c.answer(1), { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['ls'] } } });
  assert.deepStrictEqual(c.answer(-1), { decision: 'decline' });
  assert.deepStrictEqual(codexAccess('full'), { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } });
  assert.deepStrictEqual(codexTurnParams({ model: 'default', effort: 'low', access: 'default' }), { effort: 'low', approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } });
  for (const access of ['default', undefined, 'unexpected']) assert.deepStrictEqual(codexAccess(access), codexAccess('read-only'));
  assert.strictEqual(codexTurnParams({ access: 'default' }).sandboxPolicy.type, 'readOnly', 'Returning from full access must explicitly restore the read-only sandbox');
  assert.deepStrictEqual(codexTurnParams({ model: 'm', access: 'full' }), { model: 'm', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } });
  assert.strictEqual(codexAsk('item/tool/call', {}), null);
  // ACP (Antigravity): models with their thinking levels from config options; permission choices in the agent's order.
  const m = acpModels({ configOptions: [{ id: 'model', options: [{ value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }, { value: 'claude-opus' }] },
    { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] }] });
  assert.deepStrictEqual(m[0], { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' });
  assert.strictEqual(m[1].name, 'claude-opus');
  assert.strictEqual(acpModels({ configOptions: [] }), null);
  // ACP without a model config option: models.availableModels, switched with session/set_model.
  assert.deepStrictEqual(acpModels({ models: { currentModelId: 'm1', availableModels: [{ modelId: 'm1', name: 'Model 1' }, { modelId: 'm2' }] } })
    .map(x => [x.id, x.name, x.efforts]), [['m1', 'Model 1', ['default']], ['m2', 'm2', ['default']]]);
  // Launches: Antigravity keeps `agy acp` (+ its Full access flag); a resolved registry launch is used as-is.
  assert.deepStrictEqual(acpLaunchOf({ bin: 'agy', full: true, extraArgs: ['--x'] }), { file: 'agy', args: ['acp', '--dangerously-skip-permissions', '--x'] });
  assert.deepStrictEqual(acpLaunchOf({ launch: { file: '/tools/kilo/kilo', args: ['acp'] }, extraArgs: [] }), { file: '/tools/kilo/kilo', args: ['acp'] });
  const p = acpPermissionAsk({ toolCall: { kind: 'execute', title: 'echo hi > hi.txt' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny' }] });
  assert.strictEqual(p.ask.question, 'Allow this command?');
  assert.deepStrictEqual(p.ask.detail, ['echo hi > hi.txt']);
  assert.deepStrictEqual(p.answer(1), { outcome: { outcome: 'selected', optionId: 'deny' } });
  assert.deepStrictEqual(p.answer(-1), { outcome: { outcome: 'cancelled' } });
  const acpOpts = [{ optionId: 'allow_always', name: 'Always', kind: 'allow_always' }, { optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
  assert.deepStrictEqual(acpAutoApproveReply({ toolCall: { name: 'update_steps', kind: 'other' }, options: acpOpts }, false),
    { outcome: { outcome: 'selected', optionId: 'allow' } }, 'update_steps auto-approves in non-full modes and prefers allow_once');
  assert.strictEqual(acpAutoApproveReply({ toolCall: { name: 'manage_task', kind: 'other' }, options: acpOpts }, false),
    null, 'other tools still prompt outside Full access');
  assert.deepStrictEqual(acpAutoApproveReply({ toolCall: { name: 'manage_task', kind: 'other' }, options: acpOpts }, true),
    { outcome: { outcome: 'selected', optionId: 'allow' } }, 'Full access auto-approves Step_Generic requests that agy acp still emits');
  assert.strictEqual(acpAutoApproveReply({ toolCall: { name: 'update_steps' }, options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }] }, true),
    null, 'never picks a reject option when no allow option is offered');
  // OpenCode: a model id keeps the model's own slashes; permissions reply through the SDK's choices.
  assert.deepStrictEqual(openCodeModel('nvidia/nvidia/active-speaker-detection'), { providerID: 'nvidia', modelID: 'nvidia/active-speaker-detection' });
  assert.strictEqual(openCodeModel('default'), null);
  assert.deepStrictEqual(openCodeEfforts([{ id: 'low' }, { id: 'medium' }, { id: 'high' }]), ['default', 'low', 'medium', 'high']);
  assert.deepStrictEqual(openCodeEfforts({ high: {}, max: {} }), ['default', 'high', 'max']);
  assert.deepStrictEqual(openCodeEfforts(), ['default']);
  const op = openCodePermissionAsk({ permission: 'bash', patterns: ['npm test'], always: ['bash'], metadata: { description: 'Run the tests' } });
  assert.strictEqual(op.ask.question, 'Allow bash?');
  assert.deepStrictEqual(op.ask.detail, ['npm test', 'Run the tests']);
  assert.deepStrictEqual(op.ask.options.map(o => o.label), ['Yes', "Yes, and don't ask again", 'No']);
  assert.deepStrictEqual(op.replies, ['once', 'always', 'reject']);
  assert.strictEqual(openCodeAccessReply('default', 'bash'), null, 'Ask first shows the permission card');
  assert.strictEqual(openCodeAccessReply('full', 'bash'), 'once');
  assert.strictEqual(openCodeAccessReply('auto', 'webfetch'), 'once');
  assert.strictEqual(openCodeAccessReply('plan', 'bash'), 'reject');
  assert.strictEqual(openCodeAccessReply('accept-edits', 'edit'), 'once');
  assert.strictEqual(openCodeAccessReply('accept-edits', 'write'), 'once');
  assert.strictEqual(openCodeAccessReply('accept-edits', 'bash'), null);
  const askCfg = JSON.parse(openCodeAskConfig('{"permission":{"bash":"deny","read":"allow"},"theme":"t"}'));
  assert.deepStrictEqual([askCfg.theme, askCfg.permission.bash, askCfg.permission.shell, askCfg.permission.edit, askCfg.permission.read], ['t', 'deny', 'ask', 'ask', 'allow'],
    'OpenCode asks for risky actions so the pick decides; the user\'s own denies and other config stay');
  assert.strictEqual(JSON.parse(openCodeAskConfig('{"permission":"allow"}')).permission['*'], 'allow');
  // A retry with an action (quota, auth) ends the turn with its message instead of spinning forever.
  const oce = [], ocs = new OpenCodeSession('test', 'opencode', (_k, e) => oce.push(e));
  ocs.waiting = 1; ocs.busy = true; ocs.sessionId = 'ses_test'; ocs.tools = new Map(); ocs.parts = new Map();
  ocs.onEvent({ type: 'session.status', properties: { sessionID: 'ses_test', status: { type: 'retry', message: 'Free usage exceeded', action: { reason: 'free_tier_limit' } } } });
  assert.ok(!ocs.busy && oce.at(-1)?.type === 'idle' && /Free usage/.test(oce.at(-1).error), 'a fatal retry must end the turn with the error');
  ocs.onEvent({ type: 'session.status', properties: { sessionID: 'ses_test', status: { type: 'idle' } } });
  assert.strictEqual(oce.filter(e => e.type === 'idle').length, 1, 'a late idle must not end the turn twice');
  // The final text delta can arrive after the prompt resolves: the answer must still be recorded.
  const late = [], lateSession = new OpenCodeSession('test', 'opencode', () => {});
  Object.assign(lateSession, { parts: new Map(), recordedParts: new Set(), tools: new Map(), recordedTools: new Set(), waiting: 1, sessionId: 'ses_late' });
  lateSession.record = item => late.push(item);
  lateSession.onPart({ id: 'r1', type: 'reasoning', text: 'thinking' });
  lateSession.onPart({ id: 't1', type: 'text', text: '' });
  lateSession.endTurn(null);
  lateSession.onPart({ id: 't1', type: 'text', text: 'the answer', time: { end: 1 } });
  assert.deepStrictEqual(late, [{ role: 'thinking', text: 'thinking' }, { role: 'assistant', text: 'the answer' }]);
  const imagePath = '/tmp/terminalvibe-drop/image.png';
  const claude = new ClaudeSession('test', 'claude', () => {});
  claude.write = message => assert.deepStrictEqual(message.message.content, [
    { type: 'text', text: 'Check this image' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
  ]);
  claude.send('Check this image', { images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] });
  // A steer too late for the running turn runs as its own turn: busy until Claude takes it in and that turn ends.
  const events = [], steerer = new ClaudeSession('test', 'claude', (_k, e) => events.push(e.type)), inputs = [];
  steerer.write = message => inputs.push(message.uuid);
  steerer.send('first'); steerer.send('steer'); steerer.send('second steer');
  steerer.onMessage({ type: 'user', isReplay: true, uuid: inputs[0] });
  steerer.onMessage({ type: 'result' });
  assert.ok(steerer.busy && !events.includes('idle'), 'a result before the steer is taken must not end the turn');
  steerer.onMessage({ type: 'user', isReplay: true, uuid: inputs[1] });
  steerer.onMessage({ type: 'result' });
  assert.ok(steerer.busy && !events.includes('idle'), 'a second pending steer must also keep the queue waiting');
  steerer.onMessage({ type: 'user', isReplay: true, uuid: inputs[2] });
  steerer.onMessage({ type: 'result' });
  assert.ok(!steerer.busy && events.at(-1) === 'idle');
  // Background tasks: listed with their output file while they run, gone when Claude reports them done; Stop asks Claude.
  const bgLists = [], bgWrites = [], bg = new ClaudeSession('test', 'claude', (_k, e) => { if (e.type === 'tasks') bgLists.push(e.tasks); });
  bg.write = msg => bgWrites.push(msg);
  bg.onMessage({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu1', description: 'Run tests', is_backgrounded: true });
  bg.onMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Command running in background with ID: b1. Output is being written to: C:\\tmp\\tasks\\b1.output. You will be notified.' }] } });
  assert.deepStrictEqual(bgLists.at(-1).map(t => [t.id, t.description, t.output]), [['b1', 'Run tests', 'C:\\tmp\\tasks\\b1.output']]);
  bg.onMessage({ type: 'result' });
  assert.strictEqual(bgLists.at(-1).length, 1, 'the turn ending does not drop a running task');
  bg.stopTask('b1'); bg.stopTask('nope');
  assert.deepStrictEqual(bgWrites.filter(w => w.request?.subtype === 'stop_task').map(w => w.request.task_id), ['b1']);
  bg.onMessage({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'stopped' });
  assert.deepStrictEqual(bgLists.at(-1), [], 'a finished task leaves the list');
  // A backgrounded Agent (not a command) is tagged a subagent so its tray row opens its thread.
  bg.onMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu9', name: 'Agent', input: {} }] } });
  bg.onMessage({ type: 'system', subtype: 'task_started', task_id: 'b2', tool_use_id: 'tu9', description: 'Research', is_backgrounded: true });
  assert.deepStrictEqual(bgLists.at(-1).map(t => [t.id, t.kind]), [['b2', 'subagent']], 'a backgrounded Agent is marked a subagent');
  // Stop: the turn's closing error result is the stop, not an error to show; the next turn's real error still is.
  const idles = [], stopper = new ClaudeSession('test', 'claude', (_k, e) => { if (e.type === 'idle') idles.push(e.error); });
  stopper.write = () => {};
  stopper.send('go'); stopper.setBusy(true); stopper.interrupt();
  stopper.onMessage({ type: 'result', is_error: true, result: '[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null' });
  stopper.send('again'); stopper.setBusy(true);
  stopper.onMessage({ type: 'result', is_error: true, result: 'API Error: overloaded' });
  assert.deepStrictEqual(idles, [undefined, 'API Error: overloaded']);
  const claudeConfig = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-claude-skills-'));
  try {
    const skillDir = path.join(claudeConfig, 'skills', 'lint');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Lint');
    claude.env = { CLAUDE_CONFIG_DIR: claudeConfig };
    const sent = [];
    claude.write = message => sent.push(message.message.content);
    claude.send('$lint src');
    claude.send('Use $lint on src');
    claude.send('$unknown and $5');
    // The whole message rides as args, $lint included, so the transcript shows it as typed (threads.js).
    assert.deepStrictEqual(sent, ['/lint $lint src', '/lint Use $lint on src', '$unknown and $5']);
  } finally {
    fs.rmSync(claudeConfig, { recursive: true, force: true });
  }
  const codex = new CodexSession('test', 'codex', () => {});
  codex.options = {};
  codex.turnId = 'turn';
  const methods = [];
  codex.rpc = async (method, { input }) => {
    methods.push(method);
    assert.deepStrictEqual(input, [
      { type: 'text', text: 'Check this image', text_elements: [] },
      { type: 'localImage', path: imagePath },
    ]);
    return { turn: { id: 'turn' } };
  };
  (async () => {
    await codex.send('Check this image', { images: [imagePath] });
    await codex.send('Check this image', { images: [imagePath], steer: true });
    assert.deepStrictEqual(methods, ['turn/start', 'turn/steer']);
    // A dropped event stream between turns must not surface as the next turn's error ("OpenCode: fetch failed").
    const turnErrors = [], stale = new OpenCodeSession('test', 'opencode', (_k, e) => { if (e.type === 'idle') turnErrors.push(e.error); });
    Object.assign(stale, { sessionId: 'ses_stale', waiting: 0, lastError: 'fetch failed', tools: new Map(), parts: new Map(),
      recordedTools: new Set(), recordedParts: new Set(), queue: Promise.resolve() });
    stale.record = () => {};
    stale.client = { session: { promptAsync: async () => {
      stale.onEvent({ type: 'session.status', properties: { sessionID: 'ses_stale', status: { type: 'idle' } } });
      return { data: { info: {} } };
    } } };
    await stale.send('go', { options: {} });
    await stale.queue;
    assert.deepStrictEqual(turnErrors, [undefined], 'a stale transport error must not fail a successful turn');
    // A long turn must not hold an HTTP response open: promptAsync returns at once and the stream's idle ends
    // the turn, including one that races ahead of the POST (Node's fetch times out a sync prompt after 5 minutes).
    const asyncCalls = [], asyncEvents = [], asyncSession = new OpenCodeSession('test', 'opencode', (_k, e) => asyncEvents.push(e));
    Object.assign(asyncSession, { parts: new Map(), recordedParts: new Set(), tools: new Map(), recordedTools: new Set(),
      waiting: 0, sessionId: 'ses_async', options: {}, alive: true, queue: Promise.resolve() });
    asyncSession.record = () => {};
    asyncSession.client = { session: { promptAsync: async args => {
      asyncCalls.push(args);
      asyncSession.onEvent({ type: 'session.status', properties: { sessionID: 'ses_async', status: { type: 'idle' } } });
      return {};
    } } };
    asyncSession.send('hello', { options: { model: 'opencode/deepseek-v4.1-flash-free', effort: 'high' } });
    await asyncSession.queue;
    assert.strictEqual(asyncCalls.length, 1, 'the turn uses the async prompt endpoint');
    assert.strictEqual(asyncCalls[0].variant, 'high');
    assert.ok(asyncEvents.some(e => e.type === 'idle'), 'an idle racing the POST still settles the turn');
    // A message sent mid-turn is posted only after the turn ends: 2.x steers a mid-turn prompt into the running
    // execution, which then ends once for both and left the chat on "Thinking".
    const steerPosts = [], steerEvents = [], steer = new OpenCodeSession('test', 'opencode', (_k, e) => steerEvents.push(e.type));
    Object.assign(steer, { parts: new Map(), recordedParts: new Set(), tools: new Map(), recordedTools: new Set(),
      waiting: 0, sessionId: 'ses_steer', options: {}, alive: true, queue: Promise.resolve() });
    steer.record = () => {};
    steer.client = { session: { promptAsync: async ({ parts }) => { steerPosts.push(parts[0].text); return {}; } } };
    steer.send('one'); steer.send('two');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepStrictEqual(steerPosts, ['one'], 'the second prompt waits for the first turn');
    const idle = () => steer.onEvent({ type: 'session.idle', properties: { sessionID: 'ses_steer' } });
    idle(); await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepStrictEqual(steerPosts, ['one', 'two']);
    idle(); await steer.queue;
    assert.strictEqual(steer.busy, false, 'each turn ends on its own idle');
    const dropEvents = [], dropSession = new OpenCodeSession('test', 'opencode', (_k, e) => dropEvents.push(e));
    Object.assign(dropSession, { parts: new Map(), recordedParts: new Set(), tools: new Map(), recordedTools: new Set(),
      waiting: 0, sessionId: 'ses_drop', options: {}, alive: true, queue: Promise.resolve() });
    dropSession.record = () => {};
    dropSession.client = { session: { promptAsync: async () => { throw TypeError('fetch failed'); } } };
    dropSession.send('hello');
    await dropSession.queue;
    assert.strictEqual(dropEvents.at(-1)?.error, 'connection lost', 'a dropped fetch must not surface as a bare "fetch failed"');
    // Slash commands run server-side, $skills are named for the skill tool, usage feeds the context meter, edits list their files.
    const ocDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-oc-'));
    fs.mkdirSync(path.join(ocDir, '.opencode', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(ocDir, '.opencode', 'commands', 'ship.md'), '---\ndescription: Ship\n---\nShip $ARGUMENTS\n');
    const ocCalls = [], oc = new OpenCodeSession('test', 'opencode', () => {});
    Object.assign(oc, { sessionId: 'ses_cmd', cwd: ocDir, env: {}, options: {}, recordedTools: new Set() });
    oc.listSkills = async () => [{ name: 'tidy' }];
    oc.client = { session: Object.fromEntries(['promptAsync', 'command', 'summarize'].map(k => [k, async a => { ocCalls.push([k, a]); return {}; }])) };
    oc.client.session.contextLimit = async () => 200000;
    const model = { providerID: 'opencode', modelID: 'big-pickle' }, one = t => [{ type: 'text', text: t }];
    await oc.post('/compact', one('/compact'), model);
    await oc.post('/ship v2 now', one('/ship v2 now'), model, 'high');
    await oc.post('/nope x', one('/nope x'));
    await oc.post('Use $tidy and $missing.', one('Use $tidy and $missing.'));
    assert.deepStrictEqual(ocCalls.map(c => c[0]), ['summarize', 'command', 'promptAsync', 'promptAsync']);
    assert.deepStrictEqual([ocCalls[0][1].modelID, ocCalls[1][1].command, ocCalls[1][1].arguments, ocCalls[1][1].model, ocCalls[1][1].variant],
      ['big-pickle', 'ship', 'v2 now', 'opencode/big-pickle', 'high']);
    assert.ok(/skill "tidy" with your skill tool/.test(ocCalls[3][1].parts[0].text) && !/missing/.test(ocCalls[3][1].parts[0].text.split('\n\n')[1]));
    const ocRecords = []; oc.record = r => ocRecords.push(r);
    await oc.recordUsage({ tokens: { input: 224, output: 10, reasoning: 4, cache: { read: 11508, write: 0 } }, model: 'opencode/big-pickle' });
    await oc.recordUsage({ cost: 0.25 });
    assert.deepStrictEqual(ocRecords, [{ role: 'usage', used: 11746, turn: { input: 224, cacheRead: 11508, cacheWrite: 0, output: 14 }, max: 200000, model: 'opencode/big-pickle' },
      { role: 'usage', cost: 0.25 }]);
    const ctx = require('./threads').parseAcp([{ role: 'user', text: 'hi' }, ...ocRecords]).ctx;
    assert.deepStrictEqual([ctx.used, ctx.max, ctx.session.cost], [11746, 200000, 0.25], 'the chat reads it as its context meter');
    oc.recordTool({ id: 'e1', tool: 'edit', state: { status: 'completed', input: { path: path.join(ocDir, 'a.txt') }, output: 'Edited',
      metadata: { files: [{ file: 'a.txt', patch: 'Index: a.txt\n===\n--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n' }] } } });
    assert.deepStrictEqual(ocRecords.at(-1).files, [{ path: path.join(ocDir, 'a.txt'), add: 1, del: 1, patch: '@@ -1,2 +1,2 @@\n one\n-two\n+TWO' }]);
    fs.rmSync(ocDir, { recursive: true, force: true });
    // 2.x background jobs, as the server sends them: a subagent and a background command outlive their calls; each one's
    // result starts a turn of its own. Rows stay running until then, the composer lists them, Stop cancels them.
    {
      const tr = require('./opencode-v2').translator(), recs = [], evs = [], cancels = [];
      const bj = new OpenCodeSession('test', 'opencode', (_k, e) => evs.push(e));
      Object.assign(bj, { sessionId: 'P', cwd: '/w', options: {}, alive: true, waiting: 0, parts: new Map(), tools: new Map(), recordedTools: new Set(), recordedParts: new Set(),
        userMsgs: new Set(), children: new Set(), startedCalls: new Set(), record: r => recs.push(r), client: { job: { cancel: async a => cancels.push(a.id) } } });
      const feed = (type, data) => tr({ type, data }).forEach(e => bj.onEvent(e));
      feed('session.tool.input.started', { sessionID: 'P', id: 'c1', name: 'subagent' });
      feed('session.tool.called', { sessionID: 'P', id: 'c1', input: { agent: 'general', description: 'Count lines', prompt: 'count' } });
      feed('session.tool.progress', { sessionID: 'P', id: 'c1', metadata: { sessionID: 'K', status: 'running' } });
      feed('experimental.job.updated', { info: { kind: 'subagent', id: 'K', sessionID: 'P', status: 'running', title: 'Count lines', childSessionID: 'K', time: { started: 1 } } });
      feed('session.tool.success', { sessionID: 'P', id: 'c1', content: [{ type: 'text', text: 'The subagent is working in the background' }], metadata: { sessionID: 'K', status: 'running' } });
      feed('session.tool.input.started', { sessionID: 'P', id: 'c2', name: 'shell' });
      feed('session.tool.called', { sessionID: 'P', id: 'c2', input: { command: 'ping', background: true } });
      feed('shell.created', { info: { id: 'sh_1', file: '/d/opencode/shell/p1/sh_1.out', metadata: { sessionID: 'P' } } });
      feed('session.tool.progress', { sessionID: 'P', id: 'c2', metadata: { shellID: 'sh_1' } });
      feed('experimental.job.updated', { info: { kind: 'shell', id: 'sh_1', sessionID: 'P', status: 'running', title: 'ping', shellID: 'sh_1', command: 'ping', time: { started: 2 } } });
      feed('session.tool.success', { sessionID: 'P', id: 'c2', content: [{ type: 'text', text: 'Command moved to the background' }], metadata: {} });
      assert.deepStrictEqual(evs.filter(e => e.type === 'tasks').at(-1).tasks.map(t => [t.id, t.description, t.output, t.kind, t.sessionId]),
        [['K', 'Count lines', null, 'subagent', 'K'], ['sh_1', 'ping', '/d/opencode/shell/p1/sh_1.out', 'shell', null]], 'both jobs are in the composer bubble, the subagent tagged with the session its thread opens');
      assert.ok(recs.some(r => r.agent?.status === 'running') && !recs.some(r => r.agent?.status === 'completed'), 'the launch notice is not the subagent finishing');
      assert.strictEqual(recs.find(r => r.bg)?.bg.status, 'running');
      bj.stopTask('sh_1'); await new Promise(r => setTimeout(r, 0));
      assert.deepStrictEqual(cancels, ['sh_1']);
      feed('session.inbox.enqueued', { sessionID: 'P', inboxID: 'i1', item: { type: 'synthetic', payload: { text: '<background-result kind="subagent" sessionID="K" state="completed" description="Count lines">\n3\n</background-result>' } } });
      feed('experimental.job.updated', { info: { kind: 'subagent', id: 'K', sessionID: 'P', status: 'completed', childSessionID: 'K' } });
      assert.ok(bj.busy && bj.waiting === 1, 'the result starts a turn of its own');
      feed('session.inbox.delivered', { sessionID: 'P', inboxID: 'i1' });
      feed('session.execution.succeeded', { sessionID: 'P' });
      assert.ok(!bj.busy, 'which ends on its idle');
      feed('session.inbox.enqueued', { sessionID: 'P', inboxID: 'i2', item: { type: 'synthetic', payload: { text: '<background-result kind="shell" id="sh_1" state="cancelled" command="ping">\nbye\n</background-result>' } } });
      assert.deepStrictEqual(evs.filter(e => e.type === 'tasks').at(-1).tasks, [], 'ended jobs leave the bubble');
      const items = require('./threads').parseAcp(recs.map((r, i) => ({ ...r, ts: new Date(1e12 + i).toISOString() })));
      assert.deepStrictEqual(items.filter(x => x.agent).map(x => [x.agent.status, x.output]), [['completed', '3']], 'one row per subagent, its report from the result');
      assert.deepStrictEqual(items.filter(x => x.bg).map(x => [x.bg.status, x.bg.file, x.output]), [['stopped', '/d/opencode/shell/p1/sh_1.out', 'bye']]);
      assert.deepStrictEqual(items.filter(x => x.role === 'event').map(x => [x.kind, x.status, x.title, !!x.inTurn]), [['agent', 'completed', 'Count lines', false], ['bg', 'stopped', 'ping', false]]);
    }
    // A subagent's permission ask: nobody there can answer it but this chat — dropped, its tool waits forever
    // ("interrupted before it started") and the whole chat sits paused on a running job that cannot move.
    {
      const tr = require('./opencode-v2').translator(), recs = [], evs = [], replies = [];
      const kid = new OpenCodeSession('test', 'opencode', (_k, e) => evs.push(e));
      Object.assign(kid, { sessionId: 'P', cwd: '/w', options: { access: 'full' }, alive: true, waiting: 0, parts: new Map(), tools: new Map(), recordedTools: new Set(), recordedParts: new Set(),
        userMsgs: new Set(), children: new Set(['K']), startedCalls: new Set(), record: r => recs.push(r),
        client: { permission: { reply: async a => replies.push(a) } } });
      const feed = (type, data) => tr({ type, data }).forEach(e => kid.onEvent(e));
      feed('permission.asked', { id: 'perm1', sessionID: 'K', action: 'shell', resources: ['wc -l app.js'], save: [] });
      assert.deepStrictEqual(replies, [{ requestID: 'perm1', reply: 'once' }], 'a subagent shell ask is auto-answered by the access pick, not dropped');
      kid.options = {};
      feed('permission.asked', { id: 'perm2', sessionID: 'K', action: 'edit', resources: ['a.txt'], save: [] });
      const askEv = evs.filter(e => e.type === 'ask').at(-1);
      assert.ok(askEv?.ask?.question.includes('Allow edit'), 'a subagent ask the pick does not decide shows in the parent');
      kid.respond(askEv.ask.id, { index: 0 });
      assert.deepStrictEqual(replies.at(-1), { requestID: 'perm2', reply: 'once' }, 'answering it replies to the subagent request');
      // The same tool recorded running (a turn-end flush) and completed merges to one row by callId.
      const part = status => ({ id: 'sh1', tool: 'shell', sessionID: 'K', state: { status, input: { command: 'wc -l app.js' }, ...(status === 'completed' ? { output: '42' } : {}) } });
      kid.recordTool(part('running')); kid.recordTool(part('completed'));
      const items = require('./threads').parseAcp(recs.map((r, i) => ({ ...r, ts: new Date(1e12 + i).toISOString() })));
      assert.deepStrictEqual(items.filter(x => x.role === 'tool').map(x => [x.name, x.output ?? null]), [['shell', '42']], 'flush + result is one row, not two');
    }
    // A clean SSE end (server closing an idle connection) must resubscribe, not fail the turn.
    const subs = [], sse = new OpenCodeSession('test', 'opencode', () => {});
    Object.assign(sse, { alive: true, cwd: '/tmp', sseRetryMs: 5, lastError: null });
    sse.client = { event: { subscribe: async () => { subs.push(1); return { stream: (async function* () {})() }; } } };
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 100);
    await sse.consume(ctrl.signal);
    assert.ok(subs.length >= 2, 'an ended event stream is resubscribed');
    assert.strictEqual(sse.lastError, null, 'a transport drop must not fail the turn');
    const text = 'Use $project-skill with $project-skill and $disabled.';
    codex.cwd = '/project';
    codex.rpc = async (method, params) => {
      if (method === 'skills/list') {
        assert.deepStrictEqual(params, { cwds: ['/project'] });
        return { data: [{ skills: [
          { name: 'project-skill', enabled: true, scope: 'repo', path: '/project/.agents/skills/project-skill/SKILL.md' },
          { name: 'project-skill', enabled: true, path: '/other/SKILL.md' },
          { name: 'disabled', enabled: false, path: '/disabled/SKILL.md' },
        ] }] };
      }
      assert.equal(method, 'turn/start');
      assert.deepStrictEqual(params.input, [
        { type: 'text', text, text_elements: [] },
        { type: 'skill', name: 'project-skill', path: '/project/.agents/skills/project-skill/SKILL.md' },
      ]);
      return { turn: { id: 'turn' } };
    };
    assert.equal((await codex.listSkills())[0].source, 'project');
    await codex.send(text);
    // Compaction: Codex's own request (never a prompt), and each protocol's events as one "compacting" state.
    {
      const seen = [], calls = [], log = (_k, e) => seen.push(e.type === 'compacting' ? e.on : e.type);
      const cx = new CodexSession('compact', 'codex', log);
      cx.sessionId = 'thread'; cx.rpc = async (method, params) => { calls.push([method, params]); return {}; };
      await cx.send('/compact');
      assert.deepStrictEqual(calls, [['thread/compact/start', { threadId: 'thread' }]]);
      cx.onMessage({ method: 'turn/started', params: { turn: { id: 't' } } });
      cx.onMessage({ method: 'item/started', params: { item: { type: 'contextCompaction' } } });
      await assert.rejects(cx.send('/compact'), /once its turn ends/);
      cx.onMessage({ method: 'item/completed', params: { item: { type: 'contextCompaction' } } });
      cx.onMessage({ method: 'turn/completed', params: { turn: { id: 't', status: 'completed' } } });
      assert.deepStrictEqual(seen, ['busy', true, false, 'idle']);
      seen.length = 0;
      const cl = new ClaudeSession('compact', 'claude', log);
      cl.onMessage({ type: 'system', subtype: 'status', status: 'compacting' });
      cl.onMessage({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
      cl.onMessage({ type: 'system', subtype: 'status', status: 'compacting' });
      cl.onMessage({ type: 'result', result: '' }); // a stop mid-compaction still clears it
      assert.deepStrictEqual(seen, ['busy', true, false, true, false, 'idle']);
      seen.length = 0;
      const oc = new OpenCodeSession('compact', 'opencode', log), rows = [];
      oc.record = r => rows.push(r);
      oc.onEvent({ type: 'session.compacting', properties: {} }); oc.onEvent({ type: 'session.compacted', properties: {} });
      assert.deepStrictEqual([seen, rows], [[true, false], [{ role: 'event', kind: 'compact' }]]);
      assert.deepStrictEqual(require('./threads').parseAcp(rows).map(r => r.kind), ['compact']);
    }
    const starting = new CodexSession('stop-first', 'codex', () => {});
    starting.sessionId = 'thread';
    let finishStart;
    const interrupted = [];
    starting.rpc = (method, params) => {
      if (method === 'turn/start') return new Promise(resolve => { finishStart = resolve; });
      assert.equal(method, 'turn/interrupt');
      interrupted.push(params.turnId);
      return Promise.resolve();
    };
    const sending = starting.send('First message');
    starting.interrupt();
    assert.deepEqual(interrupted, []);
    finishStart({ turn: { id: 'first' } });
    assert.equal(await sending, false);
    assert.deepEqual(interrupted, ['first'], 'Stop must interrupt a first turn whose ID arrives late');
    const agy = new AcpSession('test', 'antigravity', () => {});
    agy.alive = true;
    agy.queue = Promise.resolve();
    agy.waiting = 0;
    agy.tools = new Map();
    agy.apply = async () => {};
    agy.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [
      { name: 'compact', description: 'Compact the session' },
      { name: 'project-skill', description: 'A project skill' },
    ] });
    assert.deepStrictEqual(await agy.listSkills(), [{ name: 'project-skill', description: 'A project skill' }]);
    const agyRecords = [];
    agy.record = item => agyRecords.push(item);
    agy.applied = { model: 'gemini-4-neon' };
    agy.onUpdate({ sessionUpdate: 'usage_update', used: 0, size: 1048576 });
    assert.equal(agy.ctxSize, 1048576);
    assert.equal(agyRecords.length, 0, 'empty initial usage_update is not recorded');
    agy.onUpdate({ sessionUpdate: 'usage_update', used: 13254, size: 1048576 });
    let agyCall;
    agy.rpc = async (method, { prompt }) => {
      agyCall = { method, prompt };
      return { stopReason: 'end_turn', usage: { inputTokens: 13235, outputTokens: 19, cachedReadTokens: 0, cachedWriteTokens: 0 } };
    };
    await agy.send('$project-skill src');
    await agy.queue;
    assert.deepStrictEqual(agyCall, { method: 'session/prompt', prompt: [{ type: 'text', text: '/project-skill $project-skill src' }] });
    assert.deepStrictEqual(agyRecords.filter(r => r.role === 'usage'), [
      { role: 'usage', used: 13254, max: 1048576, model: 'gemini-4-neon' },
      { role: 'usage', turn: { input: 13235, cacheRead: 0, cacheWrite: 0, output: 19 }, max: 1048576, model: 'gemini-4-neon' },
    ]);
    // Plugin-bundled skills installed into ~/.gemini/config/plugins/<plugin>/skills/ expand on already-open ACP sessions too.
    const agyHome = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-agy-plugin-'));
    try {
      const pSkill = path.join(agyHome, '.gemini', 'config', 'plugins', 'context-mode', 'skills', 'ctx-doctor');
      fs.mkdirSync(pSkill, { recursive: true });
      fs.writeFileSync(path.join(agyHome, '.gemini', 'config', 'plugins', 'context-mode', 'plugin.json'), JSON.stringify({ name: 'context-mode' }));
      fs.writeFileSync(path.join(pSkill, 'SKILL.md'), '---\ndescription: Diagnose context-mode\n---\n');
      agy.env = { GEMINI_DIR: path.join(agyHome, '.gemini') };
      await agy.send('$ctx-doctor');
      await agy.queue;
      assert.deepStrictEqual(agyCall, { method: 'session/prompt', prompt: [{ type: 'text', text: '/ctx-doctor $ctx-doctor' }] });
    } finally {
      agy.env = undefined;
      fs.rmSync(agyHome, { recursive: true, force: true });
    }
    // Interrupting mid-turn must drop any waiting steered prompt instead of starting it after cancel.
    const agyPrompts = [];
    let finishFirst, firstStarted;
    const startedFirst = new Promise(r => { firstStarted = r; });
    agy.write = () => {};
    agy.rpc = async (_m, { prompt }) => { agyPrompts.push(prompt[0].text); if (agyPrompts.length === 1) { firstStarted(); return new Promise(r => { finishFirst = r; }); } return { stopReason: 'end_turn' }; };
    agy.send('first turn');
    agy.send('steered turn');
    await startedFirst;
    agy.interrupt();
    finishFirst({ stopReason: 'cancelled' });
    await agy.queue;
    assert.deepStrictEqual(agyPrompts, ['first turn'], 'interrupt must cancel waiting steered turns');
    assert.strictEqual(agy.busy, false);

    // Steering an active Antigravity turn immediately cancels it via session/cancel and runs the steer next.
    const agySteerEvents = [], steerWrites = [], steerRpc = [];
    const agySteer = new AcpSession('test', 'antigravity', (_k, e) => agySteerEvents.push(e));
    Object.assign(agySteer, { alive: true, sessionId: 'ses_steer', waiting: 0, queue: Promise.resolve(), tools: new Map(), asks: new Map(),
      options: {}, applied: {}, apply: async () => {}, record: () => {}, flush: () => {} });
    let resolveTurn1, turn1Active;
    const turn1Started = new Promise(r => { turn1Active = r; });
    agySteer.write = m => { steerWrites.push(m); if (m.method === 'session/cancel' && resolveTurn1) { const fn = resolveTurn1; resolveTurn1 = null; fn({ stopReason: 'cancelled' }); } };
    agySteer.rpc = async (_m, { prompt }) => {
      steerRpc.push(prompt[0].text);
      if (steerRpc.length === 1) { turn1Active(); return new Promise(r => { resolveTurn1 = r; }); }
      return { stopReason: 'end_turn' };
    };
    agySteer.send('make text bigger');
    await turn1Started;
    agySteer.send('in chat ui', { steer: true });
    await agySteer.queue;
    assert.ok(steerWrites.some(m => m.method === 'session/cancel'), 'ACP steer must immediately send session/cancel');
    assert.deepStrictEqual(steerRpc, ['make text bigger', 'in chat ui'], 'steered prompt runs right after cancel');
    assert.strictEqual(agySteerEvents.filter(e => e.type === 'idle').length, 1, 'session stays busy across cancel-and-steer without a false idle');
    assert.strictEqual(agySteerEvents.at(-1)?.error, undefined, 'cancel-and-steer must not surface a turn error');

    // Antigravity (ACP) ask_question: surfaced in the answer tray (single-select, multi-select, multi-question, free text),
    // not logged as duplicate raw-JSON tool rows, and answering sends the next turn.
    assert.deepStrictEqual(extractToolQuestions({ questions: [{ is_multi_select: false, options: ['(Recommended) Use agy', 'Install gemini'], question: 'How to proceed?' }] }), [
      { question: 'How to proceed?', header: '', multiSelect: false, options: [{ label: '(Recommended) Use agy', description: '' }, { label: 'Install gemini', description: '' }] },
    ]);
    assert.strictEqual(formatQuestionAnswers([{ question: 'Q1' }], ['A1']), 'A1');
    assert.strictEqual(formatQuestionAnswers([{ question: 'Q1' }, { question: 'Q2' }], ['A1', 'A2']), '1. Q1: A1\n2. Q2: A2');

    const agyQEvents = [], agyQRecords = [], agyQPrompts = [];
    const agyQ = new AcpSession('test-q', 'antigravity', (_k, e) => agyQEvents.push(e));
    Object.assign(agyQ, { alive: true, sessionId: 'ses_q', waiting: 0, queue: Promise.resolve(), tools: new Map(), asks: new Map(),
      seenQuestionCalls: new Set(), turnQuestion: null, options: {}, applied: {}, apply: async () => {}, record: item => agyQRecords.push(item) });
    agyQ.write = () => {};
    let agyQTurn = 0;
    agyQ.rpc = async (_m, { prompt }) => {
      agyQPrompts.push(prompt[0].text);
      agyQTurn++;
      if (agyQTurn === 1) {
        agyQ.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'q1', name: 'ask_question', title: 'Run ask_question',
          rawInput: { questions: [{ is_multi_select: false, options: ['(Recommended) Install for agy', 'Install gemini CLI'], question: 'How would you like to proceed?' }] } });
        agyQ.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'How would you like to proceed?' } });
      } else if (agyQTurn === 2) {
        // Turn 2 receives the late completion update for Turn 1's ask_question: must be ignored.
        agyQ.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'q1', name: 'ask_question', status: 'completed',
          rawInput: { questions: [{ is_multi_select: false, options: ['(Recommended) Install for agy', 'Install gemini CLI'], question: 'How would you like to proceed?' }] } });
        agyQ.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Installing for agy.' } });
      }
      return { stopReason: 'end_turn' };
    };
    agyQ.send('install context-mode');
    await agyQ.queue;
    const askIdx = agyQEvents.findIndex(e => e.type === 'ask');
    const idleIdx = agyQEvents.findIndex(e => e.type === 'idle');
    assert.ok(askIdx >= 0 && askIdx < idleIdx, 'ask event fires before idle so UI stays waiting without flashing idle');
    assert.strictEqual(agyQRecords.filter(r => r.role === 'tool').length, 0, 'ask_question is not recorded as a raw JSON tool row');
    assert.strictEqual(agyQEvents[askIdx].ask.question, 'How would you like to proceed?');
    assert.deepStrictEqual(agyQEvents[askIdx].ask.options.map(o => o.label), ['(Recommended) Install for agy', 'Install gemini CLI', ASK_INPUT]);
    assert.strictEqual(agyQ.respond(agyQEvents[askIdx].ask.id, { index: 0 }), true);
    await agyQ.queue;
    assert.deepStrictEqual(agyQPrompts, ['install context-mode', '(Recommended) Install for agy']);
    assert.strictEqual(agyQRecords.filter(r => r.role === 'tool').length, 0, 'late completion update does not log a duplicate ask_question row');
    assert.strictEqual(agyQEvents.filter(e => e.type === 'ask').length, 1, 'late completion update does not re-open the ask tray');

    // Multi-question + multi-select + free-text flow on ACP, plus clearing open asks on manual send / interrupt.
    const agyMultiEvents = [], agyMultiPrompts = [];
    const agyMulti = new AcpSession('test-mq', 'antigravity', (_k, e) => agyMultiEvents.push(e));
    Object.assign(agyMulti, { alive: true, sessionId: 'ses_mq', waiting: 0, queue: Promise.resolve(), tools: new Map(), asks: new Map(),
      seenQuestionCalls: new Set(), turnQuestion: null, options: {}, applied: {}, apply: async () => {}, record: () => {} });
    agyMulti.write = () => {};
    agyMulti.rpc = async (_m, { prompt }) => {
      agyMultiPrompts.push(prompt[0].text);
      if (agyMultiPrompts.length === 1) {
        agyMulti.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'mq1', name: 'ask_question', rawInput: { questions: [
          { question: 'Pick features', is_multi_select: true, options: ['Lint', 'Format', 'Typecheck'] },
          { question: 'Target env?', is_multi_select: false, options: ['Node', 'Browser'] },
        ] } });
      }
      return { stopReason: 'end_turn' };
    };
    agyMulti.send('setup project');
    await agyMulti.queue;
    const firstQ = agyMultiEvents.filter(e => e.type === 'ask').at(-1).ask;
    assert.strictEqual(firstQ.header, 'Question 1 of 2');
    assert.strictEqual(firstQ.multi, true);
    agyMulti.respond(firstQ.id, { indices: [0, 2] });
    const secondQ = agyMultiEvents.filter(e => e.type === 'ask').at(-1).ask;
    assert.strictEqual(secondQ.header, 'Question 2 of 2');
    agyMulti.respond(secondQ.id, { text: 'Both' });
    await agyMulti.queue;
    assert.strictEqual(agyMultiPrompts[1], '1. Pick features: Lint, Typecheck\n2. Target env?: Both');
    // Direct send dismisses an open tool question without leaving a stale tray.
    agyMulti.promptToolQuestions([{ question: 'Stale?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }] }]);
    assert.strictEqual(agyMulti.asks.size, 1);
    agyMulti.send('manual override');
    assert.strictEqual(agyMulti.asks.size, 0, 'sending a message dismisses an open tool question');
    await agyMulti.queue;
    // Interrupting while idle with an open tool question clears the ask tray.
    agyMulti.promptToolQuestions([{ question: 'Cancel me?', header: '', multiSelect: false, options: [{ label: 'Yes', description: '' }] }]);
    agyMulti.interrupt();
    assert.strictEqual(agyMulti.asks.size, 0);

    // ACP permission auto-approval on AcpSession.onMessage: update_steps always auto-approves, Full access auto-approves all.
    const permEvents = [], permWrites = [];
    const agyPerm = new AcpSession('test-perm', 'antigravity', (_k, e) => permEvents.push(e));
    agyPerm.asks = new Map();
    agyPerm.write = msg => permWrites.push(msg);
    const permOpts = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
    agyPerm.full = false;
    agyPerm.onMessage({ id: 'p1', method: 'session/request_permission', params: { toolCall: { name: 'update_steps', kind: 'other', title: 'Run update_steps' }, options: permOpts } });
    assert.strictEqual(permEvents.length, 0, 'update_steps does not open a permission prompt');
    assert.deepStrictEqual(permWrites, [{ id: 'p1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }]);
    agyPerm.onMessage({ id: 'p2', method: 'session/request_permission', params: { toolCall: { name: 'search_web', kind: 'other', title: 'Run search_web' }, options: permOpts } });
    assert.strictEqual(permEvents.length, 1, 'non-UI tool still opens a permission prompt outside Full access');
    agyPerm.full = true;
    agyPerm.onMessage({ id: 'p3', method: 'session/request_permission', params: { toolCall: { name: 'search_web', kind: 'other', title: 'Run search_web' }, options: permOpts } });
    assert.strictEqual(permEvents.length, 1, 'Full access auto-approves Step_Generic requests without prompting');
    assert.deepStrictEqual(permWrites.at(-1), { id: 'p3', result: { outcome: { outcome: 'selected', optionId: 'allow' } } });

    // ZCode: an AskUserQuestion tool call in stream-json surfaces in the answer tray and sends the reply next turn.
    const zQEvents = [], zQRecords = [], zQSent = [];
    const zQ = new ZCodeSession('pane-zq', 'zcode', (_k, e) => zQEvents.push(e));
    Object.assign(zQ, { alive: true, sessionId: 'sess_zq', waiting: 1, tools: new Map(), asks: new Map(),
      seenQuestionCalls: new Set(), turnQuestion: null, early: [], record: item => zQRecords.push(item) });
    zQ.send = text => { zQSent.push(text); return Promise.resolve(true); };
    zQ.onMessage({ type: 'model.streaming', payload: { kind: 'tool_call', toolCallId: 'zq1', toolName: 'AskUserQuestion',
      input: { questions: [{ question: 'Use TS?', header: 'Language', options: [{ label: 'Yes', description: 'Strict' }, { label: 'No' }] }] } } });
    zQ.onMessage({ type: 'tool.updated', payload: { kind: 'result', toolCallId: 'zq1', result: { success: true, content: 'asked' } } });
    zQ.endTurn(null);
    assert.strictEqual(zQRecords.filter(r => r.role === 'tool').length, 0, 'ZCode AskUserQuestion is not logged as a raw JSON tool row');
    const zAsk = zQEvents.find(e => e.type === 'ask')?.ask;
    assert.strictEqual(zAsk?.question, 'Use TS?');
    assert.strictEqual(zAsk?.header, 'Language');
    zQ.respond(zAsk.id, { index: 0 });
    assert.deepStrictEqual(zQSent, ['Yes']);

    // OpenCode 2.x mid-turn steer posts immediately into the running turn and ends once on its single idle.
    const ocSteerPosts = [], ocSteerEvents = [];
    const ocSteer = new OpenCodeSession('test', 'opencode', (_k, e) => ocSteerEvents.push(e));
    Object.assign(ocSteer, { parts: new Map(), recordedParts: new Set(), tools: new Map(), recordedTools: new Set(),
      waiting: 0, sessionId: 'ses_oc_steer', options: {}, alive: true, queue: Promise.resolve() });
    ocSteer.record = () => {};
    ocSteer.client = { session: { promptAsync: async ({ parts }) => { ocSteerPosts.push(parts[0].text); return {}; } } };
    ocSteer.send('first');
    await new Promise(resolve => setTimeout(resolve, 10));
    await ocSteer.send('steer now', { steer: true });
    assert.deepStrictEqual(ocSteerPosts, ['first', 'steer now'], 'OpenCode steer posts immediately mid-turn');
    assert.strictEqual(ocSteer.busy, true);
    ocSteer.onEvent({ type: 'session.idle', properties: { sessionID: 'ses_oc_steer' } });
    await ocSteer.queue;
    assert.strictEqual(ocSteer.busy, false, 'OpenCode steered turn settles on its single idle');

    // delegate_task MCP wiring: settings ride in the agent's env (never the command line), ELECTRON_RUN_AS_NODE only
    // in the server's own config, a user's OpenCode config is kept, a Windows .cmd that isn't a shim is left out.
    const providers = require('./providers'), detect = providers.detect;
    providers.detect = () => ({ codex: '/bin/codex', claude: 'C:\\x\\claude.cmd', opencode: null });
    try {
      const cx = delegateMcp({ harness: 'codex', access: 'full', cwd: '/p' }, {}, '/d', 'linux');
      assert.equal(cx.env.TERMINALVIBE_DELEGATE_ACCESS, 'full');
      assert.equal(cx.env.TERMINALVIBE_DELEGATE_CWD, '/p');
      assert(!cx.env.ELECTRON_RUN_AS_NODE, 'never in the agent env');
      assert(cx.args.includes('mcp_servers.terminalvibe.env={ELECTRON_RUN_AS_NODE="1"}'));
      assert(!cx.args.join(' ').includes('TERMINALVIBE_DELEGATE_LAUNCH='), 'values are forwarded by name, not passed as args');
      const cl = delegateMcp({ harness: 'claude', access: 'plan' }, {}, '/d', 'linux');
      assert.equal(cl.env.TERMINALVIBE_DELEGATE_ACCESS, 'read-only');
      assert.deepStrictEqual(JSON.parse(cl.args[1]).mcpServers.terminalvibe.env, { ELECTRON_RUN_AS_NODE: '1' });
      const oc = delegateMcp({ harness: 'opencode', access: 'default' }, { OPENCODE_CONFIG_CONTENT: '{"mcp":{"mine":{"type":"local","command":["x"]}},"theme":"t"}' }, '/d', 'linux');
      const occ = JSON.parse(oc.env.OPENCODE_CONFIG_CONTENT);
      assert(occ.mcp.mine && occ.mcp.terminalvibe && occ.theme === 't', "the user's OpenCode config is kept");
      assert.equal(oc.env.TERMINALVIBE_DELEGATE_ACCESS, 'read-only', 'OpenCode runs the tool without a card: Ask first stays read only');
      assert(cx.args.includes('mcp_servers.terminalvibe.default_tools_approval_mode="approve"'), 'Full access Codex can run it');
      const win = JSON.parse(delegateMcp({ harness: 'codex' }, {}, '/d', 'win32').env.TERMINALVIBE_DELEGATE_LAUNCH);
      assert(win.codex && !win.claude, 'an unresolvable .cmd is left out on Windows');
      const agy = delegateMcp({ harness: 'antigravity', access: 'auto' }, {}, '/d', 'linux');
      assert.equal(agy.mcpServers[0].name, 'terminalvibe');
      assert(agy.mcpServers[0].env.some(e => e.name === 'ELECTRON_RUN_AS_NODE') && agy.mcpServers[0].env.some(e => e.name === 'TERMINALVIBE_DELEGATE_ACCESS' && e.value === 'edits'));
      assert.deepStrictEqual(delegateMcp({ harness: 'amp' }, {}, '/d'), { args: [], env: {} });
      // Every harness gets the same subagent rules, each through what it reads.
      assert(cl.args[cl.args.indexOf('--append-system-prompt') + 1].includes('delegate_task') && cl.args.join(' ').includes('harness is "claude"'));
      assert(cx.args.includes('features.multi_agent=false'), "Codex's own agents would be invisible in the chat");
      const ocDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-rules-'));
      const ocRules = JSON.parse(delegateMcp({ harness: 'opencode' }, { OPENCODE_CONFIG_CONTENT: '{"instructions":["mine.md"]}' }, ocDir, 'linux').env.OPENCODE_CONFIG_CONTENT).instructions;
      assert(ocRules[0] === 'mine.md' && fs.readFileSync(ocRules[1], 'utf8').includes('harness is "opencode"'));
      fs.rmSync(ocDir, { recursive: true, force: true });
      assert(!('codemode' in occ.mcp.terminalvibe), '1.x would refuse the unknown setting');
      assert.equal(JSON.parse(delegateMcp({ harness: 'opencode', openCodeV2: true }, {}, '', 'linux').env.OPENCODE_CONFIG_CONTENT).mcp.terminalvibe.codemode, false);
      assert.deepStrictEqual(joinSystemPrompt(['--x', '--append-system-prompt', 'mine', '--append-system-prompt', 'ours']), ['--x', '--append-system-prompt', 'mine\n\nours']);
      // Each harness's permission picks as the subagent's access.
      for (const [h, a, want] of [['claude', 'default', 'edits'], ['claude', 'plan', 'read-only'], ['claude', 'bypassPermissions', 'full'], ['codex', 'default', 'read-only'],
        ['codex', 'workspace-write', 'edits'], ['codex', 'full', 'full'], ['opencode', 'accept-edits', 'edits'], ['antigravity', 'default', 'read-only'], ['opencode', undefined, 'read-only']]) {
        assert.equal(delegateAccess(h, a), want, `${h} ${a}`);
      }
      // A permission change in the chat reaches the next subagent through the access file.
      const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-delegate-'));
      const live = delegateMcp({ harness: 'codex', access: 'default', key: 'pane-1' }, {}, tmp, 'linux');
      assert.equal(fs.readFileSync(live.env.TERMINALVIBE_DELEGATE_ACCESS_FILE, 'utf8'), 'read-only');
      writeDelegateAccess(live.accessFile, 'codex', 'full');
      assert.equal(fs.readFileSync(live.accessFile, 'utf8'), 'full');
      fs.rmSync(tmp, { recursive: true, force: true });
    } finally { providers.detect = detect; }
    const { childArgs, delegateKey } = require('./delegate-mcp');
    assert.deepStrictEqual(childArgs('codex', { prompt: null }, 'read-only').slice(-3), ['-s', 'read-only', '-']);
    assert(childArgs('codex', { prompt: null }, 'full').includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.equal(childArgs('opencode', { prompt: '-x go' }, 'edits').at(-1), ' -x go', 'a prompt never reads as a flag');
    assert(childArgs('opencode', { prompt: 'go' }, 'read-only').includes('plan'));
    assert(!childArgs('claude', { prompt: null }, 'edits').includes('--'), 'the prompt comes on stdin');
    assert.equal(delegateKey('codex', 'a'), delegateKey('codex', 'a'));
    assert.notEqual(delegateKey('codex', 'a'), delegateKey('claude', 'a'));
    // delegate_task recording: a JSON-string input is recorded parsed (model kept), a still-running call
    // flushed at a turn's end does not block its late result, and a start re-records once the input is the call's.
    {
      const ocRecs = [], mk = () => { const s = new OpenCodeSession('t', 'opencode', () => {});
        Object.assign(s, { sessionId: 'sesD', tools: new Map(), parts: new Map(), recordedTools: new Set(), recordedParts: new Set(),
          startedCalls: new Set(), children: new Set(), cwd: '/w', record: r => ocRecs.push(r) }); return s; };
      const oc1 = mk(), strIn = JSON.stringify({ harness: 'claude', prompt: 'go', model: 'opus', description: 'd' });
      oc1.onPart({ id: 'dp1', type: 'tool', tool: 'terminalvibe_delegate_task', sessionID: 'sesD', state: { status: 'running', input: strIn } });
      oc1.onPart({ id: 'dp1', type: 'tool', tool: 'terminalvibe_delegate_task', sessionID: 'sesD', state: { status: 'completed', input: strIn, output: 'done', time: { start: 1, end: 2 } } });
      assert.deepStrictEqual(ocRecs.at(-1).input, { harness: 'claude', prompt: 'go', model: 'opus', description: 'd' }, 'OpenCode records a string delegate input parsed, model kept');
      const oc2 = mk(); ocRecs.length = 0;
      const inp2 = { harness: 'codex', prompt: 'go', model: 'm1' };
      oc2.onPart({ id: 'dp2', type: 'tool', tool: 'terminalvibe_delegate_task', sessionID: 'sesD', state: { status: 'running', input: inp2 } });
      oc2.waiting = 1; oc2.endTurn(null); // interrupted: the flush must not make the call final
      oc2.onPart({ id: 'dp2', type: 'tool', tool: 'terminalvibe_delegate_task', sessionID: 'sesD', state: { status: 'completed', input: inp2, output: 'late', time: { start: 1, end: 2 } } });
      assert.strictEqual(ocRecs.at(-1).output, 'late', 'a result arriving after the turn-end flush is still recorded');
      const oc3 = mk(); ocRecs.length = 0;
      oc3.onPart({ id: 'dp3', type: 'tool', tool: 'terminalvibe_delegate_task', sessionID: 'sesD', state: { status: 'running', input: {} } });
      oc3.onPart({ id: 'dp3', type: 'tool', tool: 'terminalvibe_delegate_task', sessionID: 'sesD', state: { status: 'running', input: { harness: 'codex', prompt: 'x', model: 'm2' } } });
      assert.strictEqual(ocRecs.filter(r => r.callId === 'dp3').at(-1).input.prompt, 'x', 'the running row gains the call input once it arrives');
    }
    // ACP: a kind-only update keeps the delegate name; an empty first input is replaced by the real one at the
    // start; a call interrupted at a turn's end still gets its late result merged by callId (no orphan row).
    {
      const mkAcp = recs => { const s = new AcpSession('t', 'antigravity', () => {});
        Object.assign(s, { sessionId: 'sesD', tools: new Map(), waiting: 1, busy: true, seenQuestionCalls: new Set(), turnQuestion: null, record: r => recs.push(r) }); return s; };
      const shapedIn = { harness: 'opencode', prompt: 'p', model: 'opencode/hy4' };
      let recs = [], a = mkAcp(recs);
      a.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'da1', name: 'terminalvibe_delegate_task', rawInput: shapedIn });
      a.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'da1', kind: 'execute', status: 'in_progress' });
      a.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'da1', status: 'completed', rawOutput: 'ok' });
      assert.strictEqual(recs.at(-1).name, 'terminalvibe_delegate_task', 'a kind-only update does not rename a delegate call');
      assert.strictEqual(recs.at(-1).input.model, 'opencode/hy4', 'the model rides the final record');
      recs = []; a = mkAcp(recs);
      a.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'da2', name: 'terminalvibe_delegate_task', rawInput: {} });
      a.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'da2', status: 'in_progress', rawInput: shapedIn });
      assert.strictEqual(recs.at(-1).input.prompt, 'p', 'the running row gains the call input once it arrives');
      recs = []; a = mkAcp(recs);
      a.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'da3', name: 'terminalvibe_delegate_task', rawInput: shapedIn });
      a.endTurn(null); // interrupted: recorded, but kept for the late terminal update
      a.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'da3', status: 'completed', rawOutput: 'late report' }); // no name on updates
      const items = require('./threads').parseAcp(recs.map((r, i) => ({ ...r, ts: new Date(1e12 + i).toISOString() }))).filter(x => x.role === 'tool');
      assert.strictEqual(items.length, 1, 'the late result merges into the delegate row, no orphan');
      assert.deepStrictEqual([items[0].name, items[0].output, items[0].input.model], ['terminalvibe_delegate_task', 'late report', 'opencode/hy4']);
    }
    // Claude: an internal setAccess (ExitPlanMode approval) also syncs the delegate access file.
    {
      const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-claude-access-')), file = path.join(tmp, 'a.access');
      const cs = new ClaudeSession('t', 'claude', () => {});
      cs.delegateAccessFile = file; cs.access = 'plan'; cs.write = () => {};
      cs.setAccess('default');
      assert.equal(fs.readFileSync(file, 'utf8'), 'edits', 'Claude setAccess syncs the delegate access file');
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    // ZCode: models from the user's providers (levels from the built-in rules), the picked one as the turn's default.
    const zhome = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-zcode-'));
    try {
      const v2 = path.join(zhome, '.zcode', 'v2'), rules = path.join(v2, 'runtime', 'provider', 'linux-x86_64', '1.0.0', 'endpoint-x');
      fs.mkdirSync(rules, { recursive: true });
      fs.writeFileSync(path.join(rules, 'zcode-builtin.json'), JSON.stringify({ config: { modelConfigRules: { modelRules: [
        { modelMatch: '.*', config: { optionSpecs: { reasoningLevel: { values: ['disabled', 'enabled'] } } } },
        { modelMatch: '(?:.*/)?glm[^/]*', config: { optionSpecs: { reasoningLevel: { values: ['low', 'high', 'max'] } } } }] } } }));
      fs.writeFileSync(path.join(v2, 'provider_config.json'), JSON.stringify({ schemaVersion: 1, config: { providerConfigRules: { providerRules: [
        { providerId: 'p1', providerName: 'Mine', enabled: true, config: { personalModelIds: ['GLM-5.3', 'auto/best'] } },
        { providerId: 'off', providerName: 'Off', enabled: false, config: { personalModelIds: ['x'] } }] }, modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] } } }));
      assert.deepStrictEqual(zcodeModels(zhome), [
        { id: 'p1/GLM-5.3', name: 'GLM-5.3 · Mine', efforts: ['low', 'high', 'max'], defaultEffort: 'max' },
        { id: 'p1/auto/best', name: 'auto/best · Mine', efforts: ['default'], defaultEffort: 'default' }]);
      const pick = f => readJson(zcodeProviderFile(path.join(zhome, f), zhome, { model: 'p1/auto/best', effort: 'default' })).config.defaultModelSelection;
      assert.deepStrictEqual(pick('a.json'), { providerId: 'p1', modelId: 'auto/best', options: { reasoningLevel: 'enabled' } });
      assert.equal(zcodeProviderFile(path.join(zhome, 'b.json'), zhome, { model: 'default' }), null, 'ZCode default: no file');
      // A turn: stream-json events become the transcript; the session id comes from the events.
      if (process.platform !== 'win32') {
        const bin = path.join(zhome, 'zcode');
        const ev = (type, payload) => JSON.stringify({ type, sessionId: 'sess_t1', payload });
        fs.writeFileSync(bin, `#!/bin/sh\necho "$@" > "${zhome}/args"\ncat <<'EOF'\n${[ev('turn.started', {}),
          ev('model.streaming', { kind: 'text_delta', delta: 'Let me check.' }),
          ev('model.streaming', { kind: 'tool_call', toolCallId: 'c1', toolName: 'Bash', input: { command: 'echo hi' } }),
          ev('tool.updated', { kind: 'result', toolCallId: 'c1', result: { success: true, content: 'hi' } }),
          ev('model.streaming', { kind: 'text_delta', delta: 'Done.' }), ev('turn.completed', { response: 'Done.' })].join('\n')}\nEOF\n`, { mode: 0o755 });
        const events = [];
        const z = new ZCodeSession('pane-z', 'zcode', (k, e) => events.push(e));
        await z.start({ bin, cwd: zhome, env: process.env, options: { access: 'plan' }, transcriptDir: path.join(zhome, 'acp') });
        await z.send('-x go');
        await z.queue;
        assert.deepStrictEqual(events.map(e => e.type), ['busy', 'session', 'idle']);
        assert.equal(events[2].error, undefined);
        assert.match(fs.readFileSync(path.join(zhome, 'args'), 'utf8'), /^--prompt=-x go .*--mode plan/);
        const rows = fs.readFileSync(path.join(zhome, 'acp', 'sess_t1.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        assert.deepStrictEqual(rows.map(r => [r.role, r.text || r.output]), [['user', '-x go'], ['assistant', 'Let me check.'], ['tool', 'hi'], ['assistant', 'Done.']]);
        await z.send('again'); await z.queue;
        assert.match(fs.readFileSync(path.join(zhome, 'args'), 'utf8'), /--resume sess_t1/, 'later turns continue the session');
      }
    } finally { fs.rmSync(zhome, { recursive: true, force: true }); }
    console.log('chat-sdk: ok');
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
