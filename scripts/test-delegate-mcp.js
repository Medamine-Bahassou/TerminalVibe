// delegate-mcp.js: childArgs model flags, model validation/normalization, and the list_models
// tool over JSON-RPC (fake harnesses, so no real agent runs).
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const { childArgs, browserChild, normalizeModel, listModels, compactResult, lean } = require('../electron/delegate-mcp');

// Browser results an agent reads: one line per link/control, repeats dropped, nothing lost that it acts on.
{
  const snap = { url: 'http://a.b/x', title: 'T', readyState: 'complete', text: 'hi', offset: 0, truncated: true, focused: null, linksTruncated: false, controlsTruncated: true, limitations: 'x',
    links: [{ ref: 'l0', text: 'Next\n page', url: 'http://a.b/n?q=1', rect: [1, 2, 3, 4] }, { ref: 'l1', text: 'Out', url: 'https://c.d/' }],
    controls: [{ ref: 'c0', tag: 'input', type: 'checkbox', name: 'ok', label: 'OK', value: 'on', checked: true, rect: [1, 2, 3, 4] }, { ref: 'c1', tag: 'select', type: 'select-one', name: '', label: 'Size', value: 's', disabled: true, options: [{ value: 's', label: 'Small' }, { value: 'XL', label: 'XL' }] }] };
  const read = compactResult('read', snap);
  assert.deepEqual(read.links, ['l0 [1,2,3,4] Next page → /n?q=1', 'l1 Out → https://c.d/']);
  assert.deepEqual(read.controls, ['c0 checkbox [1,2,3,4] "OK" name=ok checked', 'c1 select "Size" value="s" options=["s: Small","XL"] disabled']);
  assert(read.truncated && read.controlsTruncated && !('limitations' in read) && !('linksTruncated' in read));
  const step = { action: 'click', acted: true, trusted: true, dispatched: true, hit: { tag: 'button', label: 'Go', rect: [1] }, viewport: { w: 1 }, zoom: 1 };
  const missed = { action: 'click', acted: false, dispatched: true, reason: 'No element at the target point', viewport: { w: 2 } };
  const act = { ok: false, results: [step, step, missed], snapshot: snap };
  const out = compactResult('act', act);
  assert.deepEqual(out.results[1], { action: 'click', acted: true, hit: { tag: 'button', label: 'Go' } });
  assert.deepEqual(out.results[2], missed, 'a changed viewport and the failure details stay');
  assert(out.snapshot.onlyChanges && !out.snapshot.links && !out.snapshot.new.length, 'nothing changed since the read, so nothing is repeated');
  assert.equal(compactResult('act', act, true), act, 'verbose:true returns everything');
  // After a step only the news comes back; refs that merely moved say so.
  const row = (ref, y, label, extra) => ({ ref, tag: 'button', type: '', name: '', label, value: '', rect: [0, y, 90, 20], ...extra });
  const pageOf = (controls, text, extra) => ({ paneId: 'p', tabId: 'wt1', url: 'https://a.test/x', title: 'T', readyState: 'complete', focused: null, text, offset: 0, truncated: false, links: [], controls, linksTruncated: false, controlsTruncated: false, ...extra });
  const seen = (controls, text, opts, extra) => compactResult('act', { paneId: 'p', tabId: 'wt1', ok: true, results: [], snapshot: pageOf(controls, text, extra) }, false, opts).snapshot;
  compactResult('read', pageOf([row('c0', 0, 'Save'), row('c1', 30, 'Old'), row('c2', 60, 'More')], 'Title\nOld row'));
  const next = seen([row('c0', 0, 'Save'), row('c2', 90, 'More'), row('c3', 60, 'Link')], 'Title\nNew row');
  assert.deepEqual([next.new, next.moved, next.gone, next.newText, next.goneText], [['c3 button [0,60,90,20] "Link"'], ['c2 [0,90,90,20]'], 'c1', 'New row', 'Old row']);
  assert.equal(seen([row('c3', 60, 'Link')], 'x', { selector: '#a' }).controls.length, 1, 'a read of one part is not compared with the whole');
  assert.equal(seen([row('c0', 0, 'Save'), row('c2', 90, 'More'), row('c3', 60, 'Link')], 'Title\nNew row').gone, undefined, 'and does not replace what was seen');
  assert(!('gone' in seen([row('c0', 0, 'Save')], 'Title', undefined, { controlsTruncated: true })), 'a list cut at its limit proves nothing gone');
  assert(seen([row('c0', 0, 'Save')], 'Title', undefined, { url: 'https://a.test/y' }).controls, 'another page comes in full');
  // lean: a step that worked is one line, trouble keeps its details, positions only where they are needed.
  const page = { paneId: 'p', type: 'browser', accessible: true, url: 'u', title: 'T', revision: 4, viewport: { w: 800, h: 600, dpr: 1 }, scroll: { x: 0, y: 0, w: 800, h: 600 }, text: 'Hi', totalChars: 2, links: [], focused: { tag: 'input', ref: 'c0' },
    controls: ['c0 text [1,2,3,4] "Name" value="O\'Hara"', 'c1 canvas [0,9,300,200]'] };
  // The page as one text: whole the first time, then only what changed; a look in the middle of a batch does not move the mark.
  const look = (outline, extra) => ({ paneId: 'q', url: 'https://a.test/x', title: 'T', readyState: 'complete', links: [], controls: [], text: '', outline, ...extra });
  assert.equal(compactResult('read', look('# Lamps\nOslo [c1 Add]\nBergen [c2 "Add"]\nTurku [c3 Add]\nCart: 0')).page, "# Lamps\nOslo [c1 Add]\nBergen [c2 'Add']\nTurku [c3 Add]\nCart: 0");
  const acted = compactResult('act', { paneId: 'q', ok: true, results: [{ ...step, checkpoint: { snapshot: look('# Lamps\nOslo [c1 Add]\nBergen [c2 "Add"]\nTurku [c3 Add]\nCart: 1') } }], snapshot: look('# Lamps\nOslo [c1 Add]\nBergen [c2 "Add"]\nTurku [c3 Add]\nCart: 2') });
  assert.match(acted.results[0].checkpoint.snapshot.changes, /\+ Cart: 1\n?/); assert.match(acted.snapshot.changes, /\+ Cart: 2/); assert.match(acted.snapshot.changes, /- Cart: 0/);
  assert(acted.snapshot.page === undefined && !('links' in acted.snapshot));
  assert.equal(compactResult('read', look('Bergen [c2 Add]', { found: 1 }), false, { find: 'bergen' }).page, 'Bergen [c2 Add]');
  assert.equal(compactResult('act', { paneId: 'q', ok: true, results: [], snapshot: look('# Lamps\nOslo [c1 Add]\nBergen [c2 "Add"]\nTurku [c3 Add]\nCart: 2') }).snapshot.changes, 'none');
  const ok = lean('act', {}, { paneId: 'p', ok: true, count: 3, total: 3, revision: 3, url: 'u', title: '', timings: {}, results: [step, { action: 'select', acted: true, selected: [{ label: 'Rabat' }] }, { action: 'drag', acted: true, stroke: { count: 9 } }], snapshot: page });
  assert.deepEqual(ok, { ok: true, done: "click button 'Go'; select → Rabat; drag", snapshot: { url: 'u', title: 'T', revision: 4, text: 'Hi', viewport: '800x600', focused: 'c0', controls: ["c0 text 'Name' value=\"O'Hara\"", 'c1 canvas [0,9,300,200]'] } });
  const bad = lean('act', {}, { ok: false, count: 2, total: 5, failedIndex: 1, reason: 'r', results: [step, { ...missed, coveredBy: { tag: 'div' } }] });
  assert.equal(bad.stopped, 'after 2 of 5'); assert.equal(bad.done[0], "click button 'Go'"); assert.deepEqual([bad.done[1].reason, bad.done[1].coveredBy], [missed.reason, { tag: 'div' }]);
  assert.equal(lean('act', {}, { results: [{ action: 'waitFor', acted: true, value: 7 }] }).done[0].value, 7, 'a value the agent asked for');
  assert(lean('read', {}, page).controls[0].includes('[1,2,3,4]'), 'a read has the positions');
  assert.equal(lean('act', { verbose: true }, page), page);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-delegate-mcp-'));
const fake = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, `#!/usr/bin/env node\n${body}`); fs.chmodSync(f, 0o755); return f; };
const argvOf = name => { const f = path.join(tmp, name); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []; };
const record = name => `require('fs').appendFileSync(${JSON.stringify(path.join(tmp, name))}, JSON.stringify(process.argv.slice(2)) + '\\n');`;

// Fake OpenCode models probe for the unit checks.
const ocModels = { file: process.execPath, args: [fake('fake-oc-models.js',
  record('oc-models.argv') + `if (process.argv[2] === 'models') console.log('opencode/hy4-flash-free\\nacme/hy4-extra\\nanthropic/claude-sonnet-4-5\\nopencode/big-pickle');`)] };
// Fake Codex model cache.
const codexHome = path.join(tmp, 'codex-home');
fs.mkdirSync(codexHome);
fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models: [
  { slug: 'gpt-test-1', visibility: 'list', display_name: 'GPT Test' },
  { slug: 'gpt-secret', visibility: 'hidden' }] }));
const codexCtx = home => ({ codexHome: home, env: { ...process.env, CODEX_HOME: home } });

(async () => {
  // childArgs: the model flag each harness expects, prompts kept off the flag parser.
  // A browser worker has the browser tools and nothing else, whichever harness runs it.
  const ocw = browserChild('opencode', { prompt: 'go', model: 'a/b#low' }), occ = JSON.parse(ocw.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(occ.permission, { '*': 'ask', 'terminalvibe_*': 'allow' }); assert(ocw.args.includes('--standalone') && ocw.args.includes('a/b#low'));
  assert.equal(occ.mcp.terminalvibe.environment.TERMINALVIBE_BROWSER_ONLY, '1');
  const clw = browserChild('claude', { prompt: 'go' }).args;
  assert.equal(clw[clw.indexOf('--tools') + 1], ''); assert(clw.includes('--strict-mcp-config') && !clw.includes('bypassPermissions'));
  assert(browserChild('codex', { prompt: 'go' }).args.includes('read-only'));
  const cx = childArgs('codex', { prompt: null, model: 'gpt-x' }, 'edits');
  assert.deepEqual(cx.slice(-3), ['-m', 'gpt-x', '-'], 'codex reads the prompt from stdin');
  assert(childArgs('codex', { prompt: null }, 'full').includes('--dangerously-bypass-approvals-and-sandbox'));
  const cl = childArgs('claude', { prompt: null, model: 'opus' }, 'full');
  assert(cl.includes('--model') && cl.includes('opus') && !cl.includes('--'), 'claude reads the prompt from stdin');
  assert.equal(childArgs('claude', { prompt: null }, 'edits').includes('--model'), false, 'no model flag when omitted');
  const oc = childArgs('opencode', { prompt: '-x go', model: 'opencode/hy4-flash-free' }, 'read-only');
  assert(oc.includes('-m') && oc.includes('opencode/hy4-flash-free') && oc.includes('--agent') && oc.includes('plan'), 'opencode plan agent');
  assert.equal(oc.at(-1), ' -x go', 'a prompt starting with - is never read as a flag');
  assert(childArgs('opencode', { prompt: 'go' }, 'full').includes('--auto'));

  // Claude Code: aliases normalize case, full ids pass, anything else names the choices.
  assert.deepEqual(await normalizeModel('claude', 'Opus'), { model: 'opus' });
  assert.deepEqual(await normalizeModel('claude', 'default'), { model: null });
  assert.deepEqual(await normalizeModel('claude', null), { model: null });
  assert.deepEqual(await normalizeModel('claude', 'Claude-Opus-4-5-20250929'), { model: 'claude-opus-4-5-20250929' });
  const badClaude = await normalizeModel('claude', 'gpt-5');
  assert.match(badClaude.error, /opus, sonnet, haiku, fable/);

  // Codex: only visible slugs from models_cache.json; an unreadable cache passes the model through.
  const cxList = await listModels('codex', codexCtx(codexHome));
  assert.deepEqual(cxList.models.map(m => m.id), ['gpt-test-1'], 'hidden models are not listed');
  assert.deepEqual(await normalizeModel('codex', 'GPT-TEST-1', codexCtx(codexHome)), { model: 'gpt-test-1' });
  assert.match((await normalizeModel('codex', 'gpt-secret', codexCtx(codexHome))).error, /gpt-test-1/);
  assert.deepEqual(await normalizeModel('codex', 'anything-1', codexCtx(path.join(codexHome, 'nope'))), { model: 'anything-1' });

  // OpenCode: provider/model ids, with bare names expanded when unambiguous.
  const ocCtx = { launch: ocModels, env: process.env, cwd: tmp };
  assert.deepEqual((await listModels('opencode', ocCtx)).models.map(m => m.id),
    ['opencode/hy4-flash-free', 'acme/hy4-extra', 'anthropic/claude-sonnet-4-5', 'opencode/big-pickle']);
  assert.deepEqual(await normalizeModel('opencode', 'hy4-flash-free', ocCtx), { model: 'opencode/hy4-flash-free' });
  assert.match((await normalizeModel('opencode', 'hy4', ocCtx)).error, /hy4-flash-free.*hy4-extra/);
  assert.deepEqual(await normalizeModel('opencode', 'ANTHROPIC/CLAUDE-SONNET-4-5', ocCtx), { model: 'anthropic/claude-sonnet-4-5' });
  assert.deepEqual(await normalizeModel('opencode', 'opencode/big-pickle#high', ocCtx), { model: 'opencode/big-pickle#high' });
  assert.match((await normalizeModel('opencode', 'bogus/nope', ocCtx)).error, /opencode\/hy4-flash-free/);
  const ocDown = { launch: { file: path.join(tmp, 'no-such-opencode'), args: [] }, env: process.env, cwd: tmp };
  assert.deepEqual(await normalizeModel('opencode', 'some/model-x', ocDown), { model: 'some/model-x' }, 'no list: pass through');
  assert.match((await normalizeModel('opencode', 'bare', ocDown)).error, /provider\/model/, 'a bare OpenCode model always needs a provider');

  // JSON-RPC over stdio with fake harnesses (HOME isolated so providers.json cannot leak in).
  const home = path.join(tmp, 'home'); fs.mkdirSync(home);
  const work = path.join(tmp, 'work'); fs.mkdirSync(work);
  const claudeFake = fake('fake-claude.js', record('claude.argv') + `
    const prompt = require('fs').readFileSync(0, 'utf8');
    if (prompt.includes('FAILQUIET')) process.exit(3);
    require('fs').writeSync(1, JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-claude-1' }) + '\\n');
    if (prompt.includes('STEPS')) { require('fs').writeSync(1, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'app.js' } }] } }) + '\\n'); setInterval(() => {}, 1000); }
    else if (prompt.includes('SLOW')) setTimeout(() => require('fs').writeSync(1, JSON.stringify({ type: 'result', result: 'slow done' })), 2500);
    else require('fs').writeSync(1, JSON.stringify({ type: 'result', result: 'claude done' }));`);
  const codexFake = fake('fake-codex.js', record('codex.argv') + `
    const prompt = require('fs').readFileSync(0, 'utf8');
    if (prompt.includes('KILLME')) process.kill(process.pid, 'SIGKILL');
    if (prompt.includes('FAILQUIET')) process.exit(3);
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr-1' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'codex done' } }));`);
  const ocFake = fake('fake-opencode.js', record('opencode.argv') + `
    if (process.argv[2] === 'models') { console.log('opencode/hy4-flash-free\\nacme/hy4-extra'); process.exit(0); }
    setTimeout(() => console.log(JSON.stringify({ type: 'text', sessionID: 'ses_fake1234', part: { text: 'opencode done' } })), 300);`);
  // Run the fakes through node: Windows can't execute a .js file (no shebangs).
  const viaNode = f => ({ file: process.execPath, args: [f] });
  const launch = { claude: viaNode(claudeFake), codex: viaNode(codexFake), opencode: viaNode(ocFake) };
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'delegate-mcp.js')], {
    env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome, TERMINALVIBE_DATA_DIR: path.join(tmp, 'data'),
      TERMINALVIBE_DELEGATE_LAUNCH: JSON.stringify(launch), TERMINALVIBE_DELEGATE_ACCESS: 'edits', TERMINALVIBE_DELEGATE_CWD: work, TERMINALVIBE_PANE_ID: 'pane-1', TERMINALVIBE_DELEGATE_HARNESS: 'claude' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const pending = new Map();
  let buf = '';
  server.stdout.setEncoding('utf8').on('data', c => {
    buf += c; let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const call = (id, method, params) => new Promise((resolve, reject) => {
    pending.set(id, resolve);
    setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 20000).unref();
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const textOf = r => r.result.content[0].text;
  try {
    const init = await call(1, 'initialize', {});
    assert((init.result.instructions || '').length <= 4096, `instructions too long: ${(init.result.instructions || '').length}`);
    const listed = await call(2, 'tools/list', {});
    const names = listed.result.tools.map(t => t.name);
    assert(names.includes('delegate_task') && names.includes('list_models') && names.includes('browser_act') && names.includes('browser_read') && names.includes('browser_navigate') && names.includes('browser_screenshot') && names.includes('browser_evaluate'), `tools: ${names}`);
    assert(names.includes('list_subagents') && names.includes('subagent_status') && names.includes('get_subagent_result') && names.includes('cancel_subagent'), `subagent tools: ${names}`);
    const task = listed.result.tools.find(t => t.name === 'delegate_task').description;
    assert.match(task, /instead of a built-in agent tool/); assert.match(task, /Your own harness is "claude"/, 'each agent is told which harness is itself');
    // The chat's Background tray (main.js, another process): background runs of this chat, their live step, and Stop.
    process.env.TERMINALVIBE_DATA_DIR = path.join(tmp, 'data');
    const { chatRuns, stopRun } = require('../electron/delegate-mcp');
    await call(900, 'tools/call', { name: 'delegate_task', arguments: { harness: 'claude', description: 'Read it', prompt: 'STEPS', background: true } });
    let shown; for (let i = 0; i < 40 && !shown?.last; i++) { await new Promise(r => setTimeout(r, 100)); [shown] = await chatRuns('pane-1'); }
    assert.deepEqual([shown.harness, shown.description, shown.last, shown.sessionId], ['claude', 'Read it', 'Read app.js', 'sess-claude-1']);
    assert.deepEqual(await chatRuns('pane-2'), [], 'only in the chat that started it');
    assert.equal(await stopRun('pane-2', shown.id), false); assert.equal(await stopRun('pane-1', shown.id), true);
    const stopped = await call(901, 'tools/call', { name: 'get_subagent_result', arguments: { id: shown.id, wait: true } });
    assert.match(stopped.result.content[0].text, /Stopped/, 'the agent learns it was stopped, not that it crashed');
    assert.deepEqual(await chatRuns('pane-1'), []);
    const actTool = listed.result.tools.find(t => t.name === 'browser_act');
    assert.equal(actTool.inputSchema.properties.steps.maxItems, 100);
    assert.equal(actTool.inputSchema.properties.steps.items.properties.action.enum.length, 34);
    assert(actTool.inputSchema.properties.steps.items.properties.action.enum.includes('inspect'), 'inspect action missing from schema');
    assert(actTool.inputSchema.properties.dryRun && actTool.inputSchema.properties.baseRevision, 'dryRun/baseRevision schema props missing');
    assert(actTool.inputSchema.properties.steps.items.properties.action.enum.includes('left_click') && actTool.inputSchema.properties.steps.items.properties.keys, 'Skydive-style primitive aliases missing from schema');
    assert(actTool.inputSchema.properties.actions, 'browser_act actions[] alias prop missing');
    assert(actTool.inputSchema.properties.screenshot && actTool.inputSchema.properties.verbose && actTool.inputSchema.properties.ticks, 'browser_act speed/feedback schema props');
    assert.match(actTool.description, /blank working space/, 'browser_act must require a blank area before canvas drawing');
    assert.match(actTool.description, /never paint over existing content/, 'browser_act must forbid painting over existing canvas content');
    assert.match(actTool.inputSchema.properties.steps.items.properties.points.description, /target area is blank/, 'points[] must require verifying the target area is blank');
    assert.match(init.result.instructions, /blank area \(new\/clear\/pan/, 'server instructions must carry the blank-space rule');
    assert.match(actTool.description, /never report success while problems is non-empty/, 'browser_act must carry the diagram rules');
    assert(actTool.inputSchema.properties.allowOverlap, 'browser_act allowOverlap prop missing');
    assert(actTool.inputSchema.properties.tabId, 'browser_act tabId prop missing');
    // Turbo mode + in-guest waitFor.until schema surface (top-level via STEP_SCHEMA spread, and per-step).
    for (const scope of ['top', 'step']) {
      const props = scope === 'top' ? actTool.inputSchema.properties : actTool.inputSchema.properties.steps.items.properties;
      assert.equal(props.fast?.type, 'boolean', `${scope} fast prop missing`);
      assert.equal(props.turbo?.type, 'boolean', `${scope} turbo prop missing`);
      assert.equal(props.until?.type, 'string', `${scope} until prop missing`);
    }
    const stepProps = actTool.inputSchema.properties.steps.items.properties; // documented once, under steps[]
    assert.match(stepProps.until.description, /~8ms.*result\.value/); assert.match(stepProps.fast.description, /hit-test/);
    // The tool list is in every model call: about 4,500 tokens for the browser tools, was 7,800.
    assert(JSON.stringify(listed.result.tools.filter(t => /^browser_/.test(t.name))).length < 19000, 'the browser tool descriptions have grown');
    assert.match(actTool.description, /TURBO/, 'browser_act description must carry the turbo recipe');
    assert.match(actTool.description, /until:/, 'browser_act description must document waitFor until');
    const navTool2 = listed.result.tools.find(t => t.name === 'browser_navigate');
    assert(navTool2.inputSchema.properties.tabId && navTool2.inputSchema.properties.newTab, 'browser_navigate tabId/newTab props missing');
    assert(listed.result.tools.find(t => t.name === 'browser_read').inputSchema.properties.tabId, 'browser_read tabId prop missing');
    assert(listed.result.tools.find(t => t.name === 'browser_evaluate').inputSchema.properties.tabId, 'browser_evaluate tabId prop missing');
    assert(listed.result.tools.find(t => t.name === 'browser_screenshot').inputSchema.properties.tabId, 'browser_screenshot tabId prop missing');
    const navTool = listed.result.tools.find(t => t.name === 'browser_navigate');
    assert(!navTool.inputSchema.required, 'browser_navigate url must be optional when action is set');
    assert(navTool.inputSchema.properties.screenshot, 'browser_navigate inline screenshot prop');
    assert(listed.result.tools.find(t => t.name === 'browser_read').inputSchema.properties.selector, 'browser_read selector prop');
    assert(listed.result.tools.find(t => t.name === 'browser_read').inputSchema.properties.logs, 'browser_read logs prop');
    assert(listed.result.tools.find(t => t.name === 'browser_screenshot').inputSchema.properties.rect, 'browser_screenshot rect prop');
    assert.match(listed.result.tools.find(t => t.name === 'delegate_task').inputSchema.properties.model.description, /list_models/);

    assert.match(textOf(await call(3, 'tools/call', { name: 'list_models', arguments: { harness: 'opencode' } })), /opencode\/hy4-flash-free/);
    assert.match(textOf(await call(4, 'tools/call', { name: 'list_models', arguments: { harness: 'codex' } })), /gpt-test-1/);
    assert.match(textOf(await call(5, 'tools/call', { name: 'list_models', arguments: { harness: 'claude' } })), /opus/);
    assert.equal((await call(6, 'tools/call', { name: 'list_models', arguments: { harness: 'nope' } })).result.isError, true);

    // A valid Claude run: alias normalized, and the report survives with no trailing newline on stdout.
    const okClaude = await call(7, 'tools/call', { name: 'delegate_task', arguments: { harness: 'claude', description: 't', prompt: 'hi', model: 'Opus' } });
    assert.equal(okClaude.result.isError, false);
    assert.match(textOf(okClaude), /claude done/);
    assert(argvOf('claude.argv').at(-1).includes('opus') && argvOf('claude.argv').at(-1).includes('--model'), 'normalized alias reaches the child');

    // A bad model is rejected before anything spawns.
    const before = argvOf('claude.argv').length;
    const bad = await call(8, 'tools/call', { name: 'delegate_task', arguments: { harness: 'claude', description: 't', prompt: 'hi', model: 'gpt-5' } });
    assert.equal(bad.result.isError, true);
    assert.match(textOf(bad), /opus, sonnet, haiku, fable/);
    assert.equal(argvOf('claude.argv').length, before, 'no child spawned for a bad model');

    // OpenCode: a bare unique model name expands to provider/model in the child's argv.
    const okOc = await call(9, 'tools/call', { name: 'delegate_task', arguments: { harness: 'opencode', description: 't', prompt: 'hi', model: 'hy4-flash-free' } });
    assert.match(textOf(okOc), /opencode done/);
    assert(argvOf('opencode.argv').at(-1).includes('opencode/hy4-flash-free'), 'expanded provider/model reaches the child');
    // The recorded prompt is stamped with the run's start, before OpenCode's first event (else threads.js doubles it).
    const [u, a] = fs.readFileSync(path.join(tmp, 'data', 'acp', 'ses_fake1234.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(u.role, 'user');
    assert(Date.parse(a.ts) - Date.parse(u.ts) >= 250, 'prompt stamped at run start, not at the delayed first event');

    // Codex: an unknown model lists the valid slugs without spawning.
    const badCx = await call(10, 'tools/call', { name: 'delegate_task', arguments: { harness: 'codex', description: 't', prompt: 'hi', model: 'gpt-nope' } });
    assert.equal(badCx.result.isError, true);
    assert.match(textOf(badCx), /gpt-test-1/);
    assert.equal(argvOf('codex.argv').length, 0, 'no child spawned for a bad codex model');

    // A child killed by a signal (code null) is a failure, not a completed empty reply.
    const killed = await call(11, 'tools/call', { name: 'delegate_task', arguments: { harness: 'codex', description: 't', prompt: 'KILLME please' } });
    assert.equal(killed.result.isError, true);
    // Windows has no signals: a self-kill is TerminateProcess, seen as exit code 1.
    assert.match(textOf(killed), process.platform === 'win32' ? /exited with code 1/ : /terminated by SIGKILL/);

    // Non-zero exit with no stderr still reports the exit code.
    const quiet = await call(12, 'tools/call', { name: 'delegate_task', arguments: { harness: 'claude', description: 't', prompt: 'FAILQUIET' } });
    assert.equal(quiet.result.isError, true);
    assert.match(textOf(quiet), /exited with code 3/);

    // Background run: returns at once with a run id; status/list/result/cancel then follow it by that id.
    const bgT0 = Date.now();
    const bgStart = await call(13, 'tools/call', { name: 'delegate_task', arguments: { harness: 'claude', description: 'Slow task', prompt: 'SLOW please', background: true } });
    assert.equal(bgStart.result.isError, false);
    assert.match(textOf(bgStart), /\[terminalvibe subagent [\w.]+ started\]/);
    assert(Date.now() - bgT0 < 2000, 'a background delegate_task returns before the child finishes');
    const shortId = /subagent ([\w.]+) started/.exec(textOf(bgStart))?.[1];
    assert(shortId, 'the started marker carries the run id');
    assert.match(textOf(await call(14, 'tools/call', { name: 'subagent_status', arguments: { id: shortId } })), /Status: running/);
    const runningListed = textOf(await call(15, 'tools/call', { name: 'list_subagents', arguments: { status: 'running' } }));
    assert(runningListed.includes(shortId) && /running/.test(runningListed), 'list_subagents shows the running background run');
    assert.match(textOf(await call(16, 'tools/call', { name: 'get_subagent_result', arguments: { id: shortId } })), /still running/);
    assert.match(textOf(await call(17, 'tools/call', { name: 'cancel_subagent', arguments: { id: shortId } })), /Stopped subagent/);
    assert.match(textOf(await call(18, 'tools/call', { name: 'subagent_status', arguments: { id: shortId } })), /Status: stopped/);
    assert.match(textOf(await call(19, 'tools/call', { name: 'get_subagent_result', arguments: { id: shortId } })), /The subagent failed: Stopped/);
    // A finished foreground run is addressable by the run id on its session line; its stored report comes back.
    const fgShort = /· run ([\w.]+)\]/.exec(textOf(okClaude))?.[1];
    assert(fgShort, 'a foreground result carries its run id');
    assert.match(textOf(await call(20, 'tools/call', { name: 'get_subagent_result', arguments: { id: fgShort } })), /claude done/);
    assert.equal((await call(21, 'tools/call', { name: 'subagent_status', arguments: { id: 'no-such-run' } })).result.isError, true);
  } finally {
    server.stdin.end();
    server.kill();
    // Windows keeps the folder busy until the stopped subagents are gone (rmSync's own maxRetries skips EBUSY here).
    for (let i = 0; ; i++) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); break; }
      catch (err) { if (i >= 75) throw err; await new Promise(r => setTimeout(r, 200)); }
    }
  }
  console.log('PASS: delegate-mcp model flags, validation/normalization, list_models, and child exit handling.');
})().catch(error => { console.error(error); process.exitCode = 1; });
