// Isolated renderer checks for the task manager modal (setupTaskManager in app.js).
// Pass a path as the last argument to also save a screenshot of the open modal.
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
  const win = new BrowserWindow({ show: false, width: 1100, height: 720, webPreferences: { offscreen: true, backgroundThrottling: false } });
  await win.loadFile(path.join(root, 'vendor/lucide/icons.css')); // file:// page so the icon font loads
  for (const file of ['vendor/lucide/icons.css', 'style.css', 'workspace.css']) await win.webContents.insertCSS(fs.readFileSync(path.join(root, file), 'utf8').replace(/url\((['"]?)(?!data:)/g, `url($1file://${root}/vendor/lucide/`));
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const setup = source.slice(source.indexOf('  function setupTaskManager('), source.indexOf('  setupTaskManager();'));
  console.log(await win.webContents.executeJavaScript(`(async () => {
    const check = (ok, text) => { if (!ok) throw new Error(text); };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    document.documentElement.style.cssText = '--bg:#141414;--fg:#e6e6e6;--accent:#5b9cf5;--border:#2b2b2b';
    document.body.className = 'roundless';
    document.body.innerHTML = '<button id="btn-servers"></button><div id="prompt-overlay"></div>';
    const workspaces = [{ id: 'w1', label: 'web' }, { id: 'w2', label: 'api' }];
    const terms = { w1: [{ id: 't1', label: 'dev server' }, { id: 't2', label: 'agent' }], w2: [{ id: 't3', label: 'backend' }] };
    const getWorkspaceTerminals = w => terms[w.id];
    let data = [
      { termId: 't1', pid: 11, name: 'vite', command: 'node vite.js', cpu: 2.1, mem: 184e6, children: 3, ports: [{ port: 5173, url: 'http://localhost:5173' }] },
      { termId: 't2', pid: 12, name: 'claude', command: 'claude', cpu: 6.4, mem: 412e6, children: 2, ports: [] },
      { termId: 't3', pid: 13, name: '<b>x</b>', command: 'python server.py', cpu: 0.4, mem: 62e6, children: 0, ports: [{ port: 8000, url: 'http://localhost:8000' }] },
      { termId: 'closed', pid: 14, name: 'orphan', command: '', cpu: 0, mem: 1, children: 0, ports: [] },
    ];
    let ended = null, opened = null, activated = null, confirmed = null;
    window.electronAPI = { listTasks: async () => data, endTask: async pid => { ended = pid; } };
    const showConfirm = (msg, ok, cancel, opts) => { confirmed = { msg, opts }; ok(); };
    const escHtml = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
    const procIconHtml = () => '<i class="ph ph-terminal-window"></i>';
    const wsIconMini = () => '';
    const activeWs = () => workspaces[0], addBrowserTab = (ws, g, url) => { opened = url; }, openExternalUrl = () => {};
    let ctx = null; const showCtxMenu = (e, type, d) => { ctx = { type, ...d }; };
    const activateWorkspace = id => { activated = [id]; }, activateTerminal = (w, t) => activated.push(t);
    ${setup}
    setupTaskManager();
    const button = document.getElementById('btn-servers'), overlay = document.getElementById('task-manager');
    const input = overlay.querySelector('.tm-search input');
    check(overlay.style.display === 'none', 'Starts closed');
    button.click(); await wait(20);
    const rows = () => [...overlay.querySelectorAll('.tm-row')];
    check(overlay.style.display === '' && document.activeElement === input, 'Opens with the filter focused');
    check(rows().length === 3 && !overlay.textContent.includes('orphan'), 'Rows only for live terminals');
    check([...overlay.querySelectorAll('.tm-group-name')].map(g => g.textContent).join() === 'web,api', 'Grouped by workspace');
    check(rows()[0].dataset.pid === '12', 'Sorted by memory');
    check(!overlay.querySelector('.tm-list b'), 'Names are escaped');
    check(overlay.querySelector('[data-total="mem"]').textContent === '628 MB', 'Memory total');
    const endBtn = overlay.querySelector('.tm-row[data-pid="11"] .tm-end');
    data = data.map(t => ({ ...t, cpu: t.cpu + 1, mem: t.mem + 1e6 })); await wait(1600);
    check(endBtn.isConnected && overlay.querySelector('.tm-row[data-pid="11"] .tm-cpu').textContent === '3.1%', 'Polls update values without rebuilding rows (hover/tooltips stay)');
    overlay.querySelector('.tm-row[data-pid="13"] .tm-name').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    check(ctx?.type === 'task' && ctx.task.pid === 13 && overlay.querySelector('.tm-row.sel').dataset.pid === '13', 'Right-click opens the task menu on that row');
    overlay.querySelector('[data-kind="servers"]').click();
    check(rows().length === 2, 'Servers filter');
    overlay.querySelector('[data-kind="agents"]').click();
    check(rows().length === 1 && rows()[0].dataset.pid === '12', 'Agents filter');
    overlay.querySelector('[data-kind="all"]').click();
    input.value = '8000'; input.dispatchEvent(new Event('input'));
    check(rows().length === 1 && rows()[0].dataset.pid === '13', 'Filter by port');
    input.value = ''; input.dispatchEvent(new Event('input'));
    overlay.querySelector('.tm-group').click();
    check(rows().length === 1, 'Group folds');
    overlay.querySelector('.tm-group').click();
    check(overlay.querySelector('.tm-row.sel').dataset.pid === '13', 'Selection survives folding');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    check(overlay.querySelector('.tm-row.sel').dataset.pid === '11', 'Arrow moves selection');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); await wait(10);
    check(ended === 11 && confirmed.opts.danger && confirmed.msg.includes('3 child'), 'Delete ends the selected task after a red confirm');
    // Graph view: treemap + CPU history + legend, unique colors (vite's brand clashes with claude's here).
    window.PROC_ICON_COLORS = { claude: '#D97757', vite: '#D97A5A' }; window.PROC_ICON_ALIAS = {};
    overlay.querySelector('[data-view="graph"]').click(); await wait(20);
    const boxes = [...overlay.querySelectorAll('.tm-box')];
    check(overlay.querySelector('.tm-dlg.graph') && boxes.length === 3, 'Graph view shows one box per process');
    const cols = boxes.map(b => b.style.getPropertyValue('--c'));
    check(new Set(cols).size === 3 && overlay.querySelector('.tm-box[data-pid="12"]').style.getPropertyValue('--c') === '#D97757', 'Brand color used, never shared');
    check(overlay.querySelector('.tm-box[data-pid="12"]').offsetWidth * overlay.querySelector('.tm-box[data-pid="12"]').offsetHeight > overlay.querySelector('.tm-box[data-pid="13"]').offsetWidth * overlay.querySelector('.tm-box[data-pid="13"]').offsetHeight * 4, 'Box area follows memory');
    check(overlay.querySelectorAll('.tm-chart polygon').length === 3, 'Stacked CPU history');
    const box13 = overlay.querySelector('.tm-box[data-pid="13"]');
    await wait(1600);
    check(box13.isConnected && overlay.querySelectorAll('.tm-legend .tm-row').length === 3, 'Polls keep boxes in place');
    box13.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    check(box13.classList.contains('sel') && overlay.querySelector('.tm-legend .tm-row.sel').dataset.pid === '13', 'Box hover selects its legend row');
    ${shot ? `window.__shot = true; return 'shot';` : ''}
    overlay.querySelector('[data-view="list"]').click();
    select11: { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); }
    while (overlay.querySelector('.tm-row.sel').dataset.pid !== '11') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    check(opened === 'http://localhost:5173' && overlay.style.display === 'none', 'Enter opens the port in a browser tab and closes');
    button.click(); await wait(20);
    overlay.querySelector('.tm-row[data-pid="12"] [data-act="tab"]').click();
    check(activated.join() === 'w1,t2' && overlay.style.display === 'none', 'Go to tab');
    button.click(); await wait(20);
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check(overlay.style.display === 'none' && document.activeElement === button, 'Escape closes and restores focus');
    data = { tasks: [], system: { cpu: 14.2, memUsed: 10.8 * 1024 ** 3, memTotal: 32 * 1024 ** 3, cores: 12 } }; button.click(); await wait(20);
    check(overlay.textContent.includes('Nothing is running'), 'Empty state');
    check(overlay.querySelector('[data-sys="cpu"]').textContent === '14%' && overlay.querySelector('[data-sys="mem"]').textContent === '10.8 GB' && overlay.querySelector('[data-sys="procs"]').textContent === '0', 'Live ribbon measures system telemetry when idle');
    check(overlay.querySelectorAll('.tm-ribbon svg path, .tm-ribbon svg .tm-spark-idle').length >= 3, 'Live sparklines render in empty state');
    return 'PASS: task manager grouping, sorting, filters, folding, keyboard, end/open/go-to-tab, escape, live ribbon and empty state';
  })()`));
  if (shot) {
    await new Promise(r => setTimeout(r, 300));
    fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
    console.log('screenshot:', shot);
  }
  clearTimeout(timer); app.exit(0);
}).catch(error => { console.error(error); clearTimeout(timer); app.exit(1); });
