const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
const makeSelect = () => ({ options: [], value: '', replaceChildren(...options) { this.options = options; }, add(option) { this.options.push(option); } });
const selects = {
  'set-thread-harness': makeSelect(),
  'set-thread-side-model': makeSelect(),
  'set-thread-titles': makeSelect(),
};
let resolve;
const harnesses = [
  { id: 'claude', name: 'Claude Code', bin: 'claude' },
  { id: 'codex', name: 'Codex', bin: 'codex' },
  { id: 'antigravity', name: 'Antigravity CLI', bin: 'agy' },
  { id: 'opencode', name: 'OpenCode', bin: 'opencode' },
];
const agents = {
  claude: { models: [{ id: 'haiku', name: 'Claude Haiku' }] },
  codex: { models: [{ id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna' }] },
  antigravity: { models: [{ id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
  opencode: { models: [] },
};
const ctx = vm.createContext({
  document: { getElementById: id => selects[id] || null, querySelector: () => null },
  Option: function(text, value) { Object.assign(this, { text, value, dataset: {} }); },
  THREAD_HARNESSES: harnesses,
  harnessOf: id => harnesses.find(h => h.id === id),
  CHAT_AGENTS: agents,
  openCodeCatalogs: new Map([['/proj', [{ id: 'openrouter/gemini-flash', name: 'Gemini Flash · OpenRouter' }]]]),
  chatModels: id => agents[id]?.models?.length ? agents[id].models : [{ id: 'default', name: harnesses.find(h => h.id === id).name }],
  _chatAgentsFound: null,
  threadSettings: { harness: 'codex', sideModel: '', titles: 'antigravity|gemini-4-carbon' },
  loadChatAgents: () => new Promise(r => { resolve = r; }),
});
const helperStart = source.indexOf('  function settingsModelHarnessOf(');
const helperEnd = source.indexOf('  function requestSettingsModels(', helperStart);
vm.runInContext(source.slice(helperStart, helperEnd), ctx);
vm.runInContext(source.slice(source.indexOf('  function refreshThreadHarnessSetting('), source.indexOf('  function openSettings(cat)')), ctx);
(async () => {
  ctx.refreshThreadHarnessSetting();
  assert.equal(selects['set-thread-harness'].options.length, 1, 'no unverified agents while detection is pending');
  resolve({ found: { claude: null, codex: '/usr/bin/codex', agy: '/usr/bin/agy', opencode: '/usr/bin/opencode' } });
  await Promise.resolve();
  assert.deepEqual(selects['set-thread-harness'].options.map(o => o.value), ['', 'codex', 'antigravity', 'opencode']);
  assert.equal(selects['set-thread-harness'].options[1].dataset.agent, 'codex', 'installed option carries its brand identity');
  assert.equal(selects['set-thread-harness'].value, 'codex', 'saved installed agent stays selected');
  const titleVals = selects['set-thread-titles'].options.map(o => o.value);
  assert(titleVals.includes('antigravity|gemini-4-carbon'), 'Title generator dynamically includes Antigravity models');
  assert(titleVals.includes('opencode|openrouter/gemini-flash'), 'Title generator dynamically includes OpenCode models');
  assert(!titleVals.some(v => v.startsWith('claude|')), 'Uninstalled Claude is omitted from Title generator');
  assert.equal(selects['set-thread-titles'].value, 'antigravity|gemini-4-carbon', 'saved dynamic harness model stays selected');
  ctx.threadSettings.harness = 'claude';
  ctx._chatAgentsFound = { codex: '/usr/bin/codex' };
  ctx.refreshThreadHarnessSetting();
  assert.equal(selects['set-thread-harness'].value, '', 'uninstalled saved agent falls back to Last used');
  assert.equal(ctx.threadSettings.harness, 'claude', 'rendering does not overwrite saved preferences');
  console.log('Installed thread agent and dynamic title generator setting checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
