// Exercise the actual IPC handler with a child process that waits for stdin EOF, like the CLIs.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { execFile } = require('child_process');
const source = fs.readFileSync(path.join(__dirname, '..', 'electron/main.js'), 'utf8');
const start = source.indexOf("const TITLE_BIN =");
const end = source.indexOf("ipcMain.handle('terminal:session-context'", start);
let handler, launched = [], zcodeConfigWrites = [], unlinked = [];
const context = vm.createContext({
  ipcMain: { handle: (_channel, fn) => { handler = fn; } },
  terminalEnv: () => process.env,
  providers: {
    envFor: (_id, env) => env,
    detect: names => Object.fromEntries(names.map(name => [name, `/bin/${name}`])),
  },
  fs: {
    readFileSync: () => { throw Error('No model cache'); },
    unlinkSync: f => { unlinked.push(f); },
  },
  path, process,
  require: name => {
    if (name === 'os') return os;
    if (name === './chat-sdk') return {
      resolveLaunch: (file, args) => ({ file, args }),
      zcodeProviderFile: (file, _home, opts) => { zcodeConfigWrites.push({ file, opts }); return file; },
    };
    if (name === 'child_process') return { execFile: (bin, args, options, callback) => {
      launched.push({ bin, args, env: options.env });
      const script = bin.endsWith('/opencode')
        ? "process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'text', part: { text: 'OpenCode Generated Title' } })));"
        : bin.endsWith('/zcode')
          ? "process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'model.streaming', payload: { kind: 'text_delta', delta: 'ZCode Stream Title' } })));"
          : "process.stdin.resume(); process.stdin.on('end', () => console.log('Fix Thread Title Generation'));";
      // Return a real piped child: it cannot print its title until the parent ends stdin.
      return execFile(process.execPath, ['-e', script], { ...options, timeout: 2000 }, callback);
    } };
    throw Error('Unexpected require: ' + name);
  },
});
vm.runInContext(source.slice(start, end), context);
(async () => {
  for (const [harness, expectedBin, model, expectedTitle] of [
    ['claude', '/bin/claude', 'haiku', 'Fix Thread Title Generation'],
    ['codex', '/bin/codex', undefined, 'Fix Thread Title Generation'],
    ['antigravity', '/bin/agy', 'gemini-4-carbon', 'Fix Thread Title Generation'],
    ['opencode', '/bin/opencode', 'openrouter/google/gemini-2.5-flash', 'OpenCode Generated Title'],
    ['zcode', '/bin/zcode', 'p1/fast-model', 'ZCode Stream Title'],
    ['cursor-agent', '/bin/cursor-agent', undefined, 'Fix Thread Title Generation'],
    ['qwen', '/bin/qwen', undefined, 'Fix Thread Title Generation'],
  ]) {
    assert.equal(await handler(null, harness, 'Fix title regeneration in chat', model), expectedTitle, harness + ' generates title');
    const launch = launched.at(-1);
    assert.equal(launch.bin, expectedBin, harness + ' resolved binary');
    if (harness === 'claude') assert.equal(launch.args[launch.args.indexOf('--output-format') + 1], 'text');
    if (harness === 'antigravity') assert.equal(launch.args[launch.args.indexOf('--model') + 1], 'gemini-4-carbon');
    if (harness === 'opencode') assert.equal(launch.args[launch.args.indexOf('-m') + 1], 'openrouter/google/gemini-2.5-flash');
    if (harness === 'zcode') {
      assert.equal(zcodeConfigWrites.length, 1, 'zcode wrote temp provider config');
      assert.equal(unlinked.length, 1, 'zcode cleaned up temp provider config');
    }
  }
  const beforeEmpty = launched.length;
  assert.equal(await handler(null, 'codex', ''), null);
  assert.equal(launched.length, beforeEmpty, 'Empty input must not launch CLI');

  const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const titleStart = appSource.indexOf('  function autoTitleChat(');
  const titleEnd = appSource.indexOf("  // ── A turn's changed files", titleStart);
  const tab = { chat: { title: 'Old title' } }, calls = [];
  let saved = 0;
  const harnesses = [
    { id: 'claude', name: 'Claude Code', bin: 'claude' },
    { id: 'codex', name: 'Codex', bin: 'codex' },
    { id: 'antigravity', name: 'Antigravity CLI', bin: 'agy' },
    { id: 'opencode', name: 'OpenCode', bin: 'opencode' },
  ];
  const renderer = vm.createContext({
    window: { electronAPI: {
      threadHistory: async () => [{ items: [{ role: 'assistant', text: 'Reply' }, { role: 'user', text: 'Original prompt' }] }],
      chatTitle: async (harness, text, model) => { calls.push({ harness, text, model }); return 'Generated Title'; },
    } },
    CHAT_AGENTS: { claude: {}, codex: {}, antigravity: {}, opencode: {} },
    harnessOf: id => harnesses.find(h => h.id === id),
    threadSettings: { titles: 'off' }, chatOpts: () => ({ harness: 'codex' }),
    threadMeta: () => ({}), renderThreadsSidebar: () => {},
    setChatTabLabel: t => { t.label = t.chat.title; }, saveState: () => { saved++; },
    zoomBadge: message => { throw Error(message); },
  });
  vm.runInContext(appSource.slice(titleStart, titleEnd), renderer);
  await renderer.regenerateChatTitle(tab);
  assert.equal(tab.chat.title, 'Generated Title', 'Regenerated title did not reach the thread');
  assert.equal(tab.label, 'Generated Title', 'Tab label did not refresh');
  assert.equal(calls[0].text, 'Original prompt', 'Regenerate did not read the original prompt');
  assert.equal(calls[0].harness, 'codex');
  assert.equal(tab._titling, false, 'Loading state remained active');
  assert.equal(saved, 1, 'Regenerated title was not persisted');

  // Dynamic non-Claude/Codex harness selection in Settings > Threads > Title generator
  renderer.threadSettings.titles = 'antigravity|gemini-4-carbon';
  const tab2 = { chat: { title: 'Initial' } };
  await renderer.autoTitleChat(tab2, 'Build dynamic picker');
  assert.equal(calls[1].harness, 'antigravity', 'Antigravity harness must be forwarded');
  assert.equal(calls[1].model, 'gemini-4-carbon', 'Antigravity model must be forwarded');

  renderer.threadSettings.titles = 'opencode|openrouter/google/gemini-2.5-flash';
  const tab3 = { chat: { title: 'Initial' } };
  await renderer.autoTitleChat(tab3, 'Build dynamic picker');
  assert.equal(calls[2].harness, 'opencode', 'OpenCode harness must be forwarded');
  assert.equal(calls[2].model, 'openrouter/google/gemini-2.5-flash', 'OpenCode model must be forwarded');

  console.log('PASS: dynamic harness title CLI stdin EOF, JSON/text parsing, zcode cleanup, and autoTitleChat forwarding');
})().catch(error => { console.error(error); process.exit(1); });
