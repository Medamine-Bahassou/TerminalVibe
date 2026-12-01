// Orchestrator: the worker tools of the MCP server (electron/delegate-mcp.js) against a fake control channel, and the
// renderer's worker logic (app.js handleWorkerRequest and friends) sliced out with its dependencies stubbed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const plain = v => JSON.parse(JSON.stringify(v)); // values built in the vm realm

// ── MCP server ⇄ control channel ──
function mcp(env) {
  const child = spawn(process.execPath, [path.join(root, 'electron', 'delegate-mcp.js')], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '', next = 1;
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
      waiting.get(msg.id)?.(msg); waiting.delete(msg.id);
    }
  });
  const call = (method, params = {}) => new Promise(resolve => { const id = next++; waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { call, tool: async (name, args = {}) => { const r = await call('tools/call', { name, arguments: args }); return { ...r.result, json: (() => { try { return JSON.parse(r.result.content[0].text); } catch { return null; } })() }; }, stop: () => child.kill() };
}

async function mcpTests() {
  const token = 'secret-token', seen = [];
  let lists = 0, mode = 'finish';
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const ok = req.headers.authorization === `Bearer ${token}` && !req.headers.origin;
    const { method, params } = JSON.parse(body);
    seen.push({ ok, method, params });
    const reply = result => res.end(JSON.stringify({ result }));
    if (params.op === 'start') return reply({ id: 'w1', title: params.title, status: 'working' });
    if (params.op === 'stop') return res.end(JSON.stringify({ error: 'No worker nope; call list_workers.' }));
    if (params.op === 'list') {
      lists++;
      const status = mode === 'ask' ? 'waiting' : lists < 2 ? 'working' : 'done';
      return reply({ workers: [{ id: 'w1', status }, { id: 'w2', status: 'working' }] });
    }
    reply({});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-orch-'));
  const control = path.join(dir, 'instance.json');
  fs.writeFileSync(control, JSON.stringify({ version: 1, url: `http://127.0.0.1:${server.address().port}/rpc`, token }));
  try {
    const off = mcp({ TERMINALVIBE_CONTROL_FILE: control, TERMINALVIBE_PANE_ID: 'pane-7', TERMINALVIBE_WORKER_TOOLS: '' });
    await off.call('initialize', {});
    const offTools = (await off.call('tools/list')).result.tools.map(t => t.name);
    assert(!offTools.includes('start_worker'), 'worker tools are hidden unless the chat asked for them');
    off.stop();

    const on = mcp({ TERMINALVIBE_CONTROL_FILE: control, TERMINALVIBE_PANE_ID: 'pane-7', TERMINALVIBE_WORKER_TOOLS: '1' });
    await on.call('initialize', {});
    const tools = (await on.call('tools/list')).result.tools.map(t => t.name);
    for (const t of ['start_worker', 'list_workers', 'wait_for_workers', 'message_worker', 'stop_worker']) assert(tools.includes(t), t);
    assert(tools.includes('delegate_task'), 'delegate_task stays');

    const started = await on.tool('start_worker', { title: 'Pricing toggle', task: 'Add a yearly toggle' });
    assert.equal(started.isError, undefined);
    assert.deepEqual(started.json, { id: 'w1', title: 'Pricing toggle', status: 'working' });
    assert.deepEqual(seen.at(-1), { ok: true, method: 'workers', params: { title: 'Pricing toggle', task: 'Add a yearly toggle', op: 'start', parent: 'pane-7' } },
      'one authenticated control call, as this chat');

    const failed = await on.tool('stop_worker', { id: 'nope' });
    assert.equal(failed.isError, true, 'an app error comes back as a tool error');
    assert.match(failed.content[0].text, /No worker nope/);

    // wait_for_workers polls until the named workers stop working (w2 keeps working: not waited for).
    const t0 = Date.now();
    const waited = await on.tool('wait_for_workers', { ids: ['w1'], timeout_seconds: 30 });
    assert.deepEqual(waited.json, { workers: [{ id: 'w1', status: 'done' }] });
    assert(Date.now() - t0 >= 2500, 'it polled again after the first "working" answer');
    // …and returns at once when one needs the user.
    mode = 'ask'; lists = 0;
    const asked = await on.tool('wait_for_workers', {});
    assert.equal(asked.json.workers.find(w => w.id === 'w1').status, 'waiting');
    assert.equal(lists, 1);
    on.stop();
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── Renderer: handleWorkerRequest and friends ──
function renderer() {
  const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const from = src.indexOf("  // ── Orchestrator (T3 Code's orchestrator"), to = src.indexOf("  // A side chat or a worker rides in its thread's right panel");
  assert(from > 0 && to > from, 'orchestrator block found');
  const calls = [];
  const tabs = [];
  const group = { id: 'g1', activeTermId: 'boss', _history: [] };
  const ws = { id: 'ws1', activeTermId: 'boss' };
  const boss = { id: 'boss', chat: { createdAt: 1, opts: { harness: 'claude', model: 'opus', access: 'acceptEdits' } } };
  const ctx = vm.createContext({
    console,
    threadSettings: { orchTools: true, orchMax: 2, orchAgentsOff: [], orchWorker: '', orchIsolation: 'worktree', orchAccess: '' },
    threadKey: t => t.chat?.storeId || t.id,
    allChatTabs: () => [boss, ...tabs],
    chatWorking: t => t._work || null,
    _chatSending: new Set(), _chatStarting: new Map(), _turns: new Map(),
    threadMeta: t => ({ id: t.id }),
    window: { electronAPI: { gitWorktreeAdd: () => {}, threadHistory: async () => [{ items: [{ role: 'assistant', text: 'Done: added the toggle.' }] }], chatSdkRespond: async (...a) => calls.push(['respond', ...a]) } },
    chatOpts: t => t.chat.opts || {},
    chatCwd: () => '/p',
    _gitBranch: new Map([['/p', 'main']]),
    CHAT_AGENTS: {
      claude: { access: [['default', 'Ask first'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan only'], ['bypassPermissions', 'Full access']] },
      codex: { access: [['default', 'Ask first'], ['read-only', 'Read only'], ['workspace-write', 'Workspace write'], ['full', 'Full access']] },
    },
    harnessOf: id => ({ claude: { id, name: 'Claude Code', bin: 'claude' }, codex: { id, name: 'Codex', bin: 'codex' } })[id],
    loadChatAgents: async () => ({ found: { claude: '/bin/claude', codex: '/bin/codex' } }),
    wsOf: () => ws, findGroupContainingTerm: () => group, activeWsId: 'ws1',
    addTerminal: (wsId, groupId, opts) => { const t = { id: 'w' + (tabs.length + 1), label: opts.label, cwd: opts.cwd }; tabs.push(t); group.activeTermId = t.id; group._history.push('boss'); calls.push(['add', groupId]); return t; },
    activateTerminal: (wsId, id) => { group.activeTermId = id; calls.push(['activate', id]); },
    setChatOpts: (t, o) => { t.chat.opts = { ...t.chat.opts, ...o }; },
    setChatTabLabel() {}, syncChatPanels() {}, saveState() {}, renderThreadsSidebar() {}, syncThreadComposer() {},
    curChat: () => boss,
    deliverChatMessage: (t, m) => { calls.push(['deliver', t.id, m.text]); return Promise.resolve(true); },
    uuid: () => 'u', findTermById: id => ({ term: [boss, ...tabs].find(t => t.id === id) }),
    stopChatTurn: t => calls.push(['stop', t.id]),
    liveThreadAgent: t => t,
    escHtml: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    procIconHtml: bin => `<i data-bin="${bin}"></i>`, ago: () => '2m',
  });
  vm.runInContext(src.slice(from, to), ctx);
  return { ctx, calls, tabs, group, boss };
}

async function rendererTests() {
  const { ctx, calls, tabs, group, boss } = renderer();
  const req = p => ctx.handleWorkerRequest({ parent: 'boss', ...p });

  // start: a chat thread of its own, hidden beside its orchestrator, view unchanged, task + worker note sent.
  const w1 = await req({ op: 'start', title: 'Pricing toggle', task: 'Add a yearly toggle', harness: 'codex' });
  assert.equal(w1.harness, 'codex');
  assert.equal(w1.model, 'default', 'another agent than the orchestrator: its default model');
  const t1 = tabs[0];
  assert.equal(t1.chat.worker.parentId, 'boss');
  assert.equal(t1.chat.worktree, true, 'a git project: its own worktree');
  assert.equal(t1.chat.title, 'Pricing toggle');
  assert.equal(t1.chat.opts.access, undefined, "Accept edits has no Codex twin: the agent's own default");
  assert.equal(group.activeTermId, 'boss', "the user's view stays on the orchestrator");
  const sent = calls.find(c => c[0] === 'deliver');
  assert(sent[2].startsWith('Add a yearly toggle <terminalvibe_context worker="true">'), 'the task, then the hidden worker note');

  // Same agent as the orchestrator: its model and permissions.
  await req({ op: 'start', title: 'Stripe ids', task: 'Wire Stripe price ids' });
  assert.deepEqual({ ...tabs[1].chat.opts }, { harness: 'claude', model: 'opus', access: 'acceptEdits' });

  // Workers at once: both still working (sending), the third waits.
  ctx._chatSending.add('w1'); ctx._chatSending.add('w2');
  await assert.rejects(req({ op: 'start', title: 'x', task: 'y' }), /2 workers are running/);
  ctx._chatSending.clear();

  // States.
  assert.equal(ctx.workerState(t1).status, 'done');
  t1._work = { wait: true, ask: { question: 'Allow Bash?' }, label: 'Waiting' };
  assert.deepEqual({ ...ctx.workerState(t1) }, { status: 'waiting', step: 'Allow Bash?' });
  t1._work = { label: 'Thinking' };
  assert.equal(ctx.workerState(t1).status, 'working');
  t1._work = null;
  t1.chat.errors = [{ at: Date.now() + 1, message: 'Quota reached' }];
  assert.deepEqual({ ...ctx.workerState(t1) }, { status: 'failed', step: 'Quota reached' });
  t1.chat.errors = []; t1.chat.interruptions = [{ at: Date.now() + 1, why: 'user' }];
  assert.equal(ctx.workerState(t1).status, 'stopped');
  t1.chat.interruptions = [];
  assert.equal(ctx.workerState({ ...t1, _closed: true }).status, 'closed');

  // list: the last reply of a worker that isn't working.
  const list = await req({ op: 'list' });
  assert.equal(list.workers.length, 2);
  assert.equal(list.workers[0].lastReply, 'Done: added the toggle.');

  // send / stop.
  tabs[1]._work = { label: 'Thinking' };
  await assert.rejects(req({ op: 'send', id: tabs[1].id, text: 'more' }), /working; use wait_for_workers/);
  await req({ op: 'stop', id: tabs[1].id });
  assert.deepEqual(calls.at(-1), ['stop', 'w2']);
  tabs[1]._work = null;
  await req({ op: 'send', id: 'w1', text: 'Also add a test' });
  assert.deepEqual(calls.at(-1), ['deliver', 'w1', 'Also add a test']);
  await assert.rejects(req({ op: 'send', id: 'nope', text: 'x' }), /No worker nope/);

  // Settings: allowed agents, default worker, permissions, the master switch; workers can't start workers.
  ctx.threadSettings.orchAgentsOff = ['codex'];
  await assert.rejects(req({ op: 'start', title: 'x', task: 'y', harness: 'codex' }), /doesn't allow Codex workers/);
  ctx.threadSettings.orchAgentsOff = [];
  ctx.threadSettings.orchWorker = 'codex|gpt-x'; ctx.threadSettings.orchAccess = 'read'; ctx.threadSettings.orchIsolation = 'shared';
  await req({ op: 'start', title: 'Docs', task: 'Write docs' });
  assert.deepEqual({ ...tabs[2].chat.opts }, { harness: 'codex', model: 'gpt-x', access: 'read-only' });
  assert.equal(tabs[2].chat.worktree, undefined, "shared: the orchestrator's folder");
  assert.equal(ctx.workerAccess('claude', boss), 'plan', 'read only in Claude Code terms');
  ctx.threadSettings.orchAccess = 'full';
  assert.equal(ctx.workerAccess('codex', boss), 'full');
  ctx.threadSettings.orchTools = false;
  await assert.rejects(req({ op: 'list' }), /Orchestrator tools are off/);
  ctx.threadSettings.orchTools = true;
  await assert.rejects(ctx.handleWorkerRequest({ parent: 'w1', op: 'list' }), /A worker cannot start or manage workers/);

  // The tray: a permission answered inline (its refusal, then its approval), questions answered in the worker.
  t1._sdk = { alive: true, ask: { id: 'q1', question: 'Allow Bash?', options: [{ label: 'Yes' }, { label: "Yes, and don't ask again" }, { label: 'No' }] } };
  t1._work = { wait: true, ask: t1._sdk.ask, label: 'Waiting' };
  assert.deepEqual(plain(ctx.workerQuickAnswers(t1)), [[2, 'No'], [0, 'Yes']]);
  const tray = ctx.workersTrayHtml([t1, tabs[1]]);
  assert.match(tray, /1 needs you/);
  assert.match(tray, /data-worker="w1" data-worker-ans="2">No</);
  assert.match(tray, /class="wk-answer primary" data-worker="w1" data-worker-ans="0">Yes</);
  assert.match(ctx.workersBubbleHtml([t1]), /wk-needs-icon/);
  await ctx.answerWorker(t1, 0);
  assert.deepEqual(plain(calls.at(-1)), ['respond', 'w1', 'q1', { index: 0 }]);
  assert.equal(t1._sdk.ask, null);
  const question = { alive: true, ask: { id: 'q2', question: 'Which plan?', options: [{ label: 'Monthly' }, { label: 'Yearly' }] } };
  assert.equal(ctx.workerQuickAnswers({ ...t1, _sdk: question }), null, 'a question opens the worker instead');
  tabs[1].chat.title = '<b>x</b>';
  assert(!ctx.workerRowsHtml(ctx.workersOf(boss)).includes('<b>'), 'titles are escaped');
  // A side chat row (inside its thread's card): the side chat icon at rest, the spinner while it works.
  const side = { id: 's1', chat: { title: 'Why?', side: { parentId: 'boss' }, errors: [{ at: 5, message: 'x' }], opts: { harness: 'claude' } } };
  assert.match(ctx.workerRowsHtml([side]), /class="ts-worker side"[^>]*aria-label="Why\?, side chat"[\s\S]*ph-chat-circle-dots/, 'no failed state for a side chat');
  side._work = { label: 'Thinking' };
  assert.match(ctx.workerRowsHtml([side]), /class="ts-worker working"[\s\S]*wk-spin/);
}

(async () => {
  await rendererTests();
  await mcpTests();
  console.log('Orchestrator: worker tools, control channel, worker lifecycle, settings and tray passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
