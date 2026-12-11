// Isolated renderer checks for Close tab? inline process chips (collectTabProcesses, formatCloseConfirmMessage, showCloseConfirm).
// Pass a .png path to save a screenshot of the rendered 1-process and 3-process modals.
const fs = require('fs'), path = require('path');
if (!process.versions.electron) {
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } });
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow } = require('electron');
const shot = process.argv.find(a => a.endsWith('.png'));
const timer = setTimeout(() => app.exit(1), 20000);

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..');
  const win = new BrowserWindow({ show: false, width: 920, height: 340, webPreferences: { offscreen: true, backgroundThrottling: false } });
  await win.loadFile(path.join(root, 'dist/index.html'));
  const appSrc = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const modalHtml = htmlSrc.slice(htmlSrc.indexOf('<dialog id="close-confirm-overlay"'), htmlSrc.indexOf('</dialog>', htmlSrc.indexOf('<dialog id="close-confirm-overlay"')) + 9);

  const sliceBetween = (startNeedle, endNeedle) => {
    const a = appSrc.indexOf(startNeedle);
    const b = appSrc.indexOf(endNeedle, a);
    if (a < 0 || b < 0) throw new Error(`Slice not found: ${startNeedle} .. ${endNeedle}`);
    return appSrc.slice(a, b);
  };
  const collectSrc = sliceBetween('  // Extract a short process name from a command string', '  async function closeTabs(');
  const procIconSrc = sliceBetween('  function procIconHtml(', '  function renderWsProcs(');
  const confirmSrc = sliceBetween('  function renderCloseProcChips(', '  function showDangerConfirm(');

  const out = await win.webContents.executeJavaScript(`(async () => {
    const check = (ok, msg) => { if (!ok) throw new Error(msg); };
    document.documentElement.style.cssText = '--bg:#141414;--fg:#e6e6e6;--accent:#5b9cf5;--border:#2b2b2b';
    document.body.className = 'roundless';
    document.body.innerHTML = ${JSON.stringify(modalHtml)};
    const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    const THREAD_HARNESSES = [
      { id: 'claude', name: 'Claude Code', bin: 'claude', color: '#D97757' },
      { id: 'codex', name: 'Codex', bin: 'codex' },
      { id: 'opencode', name: 'OpenCode', bin: 'opencode' },
    ];
    const harnessOf = id => THREAD_HARNESSES.find(h => h.id === id || h.bin === id) || null;
    const _chatStarting = new Set();
    const _tabAgent = new Map();
    const _chatProcs = new Map();
    const isLiveTerminal = t => !!t && t.type !== 'browser' && !t.dead;
    const runningMap = new Map();
    const checkTerminalRunningInfo = async id => runningMap.get(id) || null;
    let lastDanger = null;
    const showDangerConfirm = (title, messageHTML, okLabel, cb, onCancel) => {
      lastDanger = { title, messageHTML, okLabel };
      document.getElementById('cc-title').textContent = title;
      document.getElementById('cc-message').innerHTML = messageHTML;
      document.getElementById('cc-close').textContent = okLabel;
    };
    ${procIconSrc}
    ${collectSrc}
    ${confirmSrc}

    // 1. Single SDK agent tab
    const chat1 = { id: 'c1', label: 'create a PR and merge it', threadHistory: true, _chatShellUnused: true, _sdk: { alive: true, harness: 'claude', busy: true }, _chatCfg: { model: 'Opus 4.6' } };
    const p1 = await collectTabProcesses(chat1);
    check(p1.length === 1 && p1[0].name === 'Claude Code' && p1[0].tooltip === 'Claude Code · Working · Opus 4.6', 'Single SDK agent');
    showCloseConfirm(chat1.label, false, () => {}, () => {}, p1);
    check(document.querySelectorAll('#cc-message .cc-proc').length === 1, 'Renders 1 chip');
    check(document.querySelector('#cc-message').textContent.includes('Closing it will terminate the process.'), 'Singular tail');

    // 2. Multi-process chat tab: SDK agent + bg server + bottom terminal + PID dedupe
    _chatProcs.set('c2', { procs: [
      { pid: 15104, command: 'node /app/node_modules/.bin/vite --port 5173', urls: ['http://localhost:5173'] },
    ] });
    runningMap.set('bt1', { name: 'vitest', pid: 15312, command: 'vitest --watch' });
    runningMap.set('bt2', { name: 'vite', pid: 15104, command: 'vite' }); // duplicate PID should dedupe
    const chat2 = {
      id: 'c2', label: 'create a PR and merge it', threadHistory: true, _chatShellUnused: true,
      _sdk: { alive: true, harness: 'claude', busy: true },
      _bottomTerms: [{ id: 'bt1', dead: false }, { id: 'bt2', dead: false }],
    };
    const p2 = await collectTabProcesses(chat2);
    check(p2.length === 3, '3 unique processes (got ' + p2.length + ')');
    check(p2[1].name === 'vite' && p2[1].meta === ':5173', 'Background server name + port');
    check(p2[2].name === 'vitest' && p2[2].tooltip.includes('Bottom terminal') && p2[2].tooltip.includes('PID 15312'), 'Bottom terminal process');
    showCloseConfirm(chat2.label, false, () => {}, () => {}, p2);
    check(document.querySelectorAll('#cc-message .cc-proc').length === 3, 'Renders 3 chips');
    check(document.querySelector('#cc-message').textContent.includes('is running 3 processes:'), 'Plural lead');
    check(document.querySelector('#cc-message').textContent.includes('Closing it will terminate them.'), 'Plural tail');

    // 3. Regular terminal foreground process + monochrome agent harness (codex)
    runningMap.set('t1', { name: 'codex', pid: 8810, command: 'codex --model gpt-5' });
    const p3 = await collectTabProcesses({ id: 't1', label: 'shell' });
    check(p3.length === 1 && p3[0].name === 'Codex' && p3[0].agent === true && p3[0].tooltip === 'codex --model gpt-5 · PID 8810', 'Terminal agent process');

    // 4. Unknown process falls back cleanly (no chip row)
    runningMap.set('t2', { name: 'unknown', pid: null, command: null });
    const p4 = await collectTabProcesses({ id: 't2', label: 'mystery' });
    showCloseConfirm('mystery', true, () => {}, () => {}, p4);
    check(document.querySelectorAll('#cc-message .cc-proc').length === 0, 'No chip for unknown process');
    check(document.querySelector('#cc-message').textContent.includes('is running a process.') && document.querySelector('#cc-message').textContent.includes('remove the workspace.'), 'Unknown fallback copy');

    // 5. XSS escaping + overflow cap (+N)
    const many = Array.from({ length: 8 }, (_, i) => ({ name: '<b>p' + i + '</b>', tooltip: 'cmd ' + i }));
    showCloseConfirm('<img src=x>', false, () => {}, () => {}, many);
    check(!document.querySelector('#cc-message b') && !document.querySelector('#cc-message img[src="x"]'), 'Escapes HTML');
    check(document.querySelectorAll('#cc-message .cc-proc').length === 7 && document.querySelector('#cc-message .cc-proc-more').textContent === '+2', 'Caps at 6 + overflow chip');

    // Render side-by-side 1-process and 3-process modals for visual verification
    const m1 = formatCloseConfirmMessage(chat1.label, false, p1);
    const m2 = formatCloseConfirmMessage(chat2.label, false, p2);
    const card = msg => '<div id="close-confirm-modal" style="position:static;display:block;flex:none"><div class="cc-body"><div class="cc-head"><div class="cc-icon"><i class="ph ph-warning-circle"></i></div><div id="cc-title">Close tab?</div></div><div id="cc-message">' + msg + '</div></div><div class="prompt-actions"><button id="cc-cancel">Cancel</button><button id="cc-close">Close tab</button></div></div>';
    document.body.innerHTML = '<div style="display:flex;gap:24px;align-items:flex-start;padding:24px;background:#0c0c0c;min-height:100vh">' + card(m1) + card(m2) + '</div>';
    await document.fonts.ready;
    return 'ok';
  })()`);
  console.log('close-confirm-procs:', out);

  if (shot) {
    await new Promise(r => setTimeout(r, 150));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(shot, img.toPNG());
    console.log('saved:', shot);
  }
  clearTimeout(timer);
  app.exit(0);
}).catch(err => {
  console.error(err);
  clearTimeout(timer);
  app.exit(1);
});
