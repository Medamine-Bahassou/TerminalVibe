// Settings > Threads position "Left sidebar (workspaces on the right)": boots the real app (like test-boot.js), swaps the
// sidebars, and checks their order, the edges, both resize drags and the titlebar toggles; then swaps back.
// Run: node scripts/test-sidebars-swap.js [screenshot folder]. Uses its own config folder, never your ~/.terminalvibe.
if (!process.versions.electron) {
  const path = require('path'), cp = require('child_process'), fs = require('fs');
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-swap-'));
  const server = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'dev-server.js')], { stdio: 'ignore' });
  const r = cp.spawnSync(require('electron'), [__filename, '--no-sandbox', ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, HOME: home, USERPROFILE: home, ELECTRON_ENABLE_LOGGING: '0' } });
  server.kill();
  fs.rmSync(home, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.js'));
const errors = [];
app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', (e, level, message) => {
    const lvl = e?.level ?? level, msg = e?.message ?? message;
    if ((lvl === 'error' || lvl === 3) && !/GPU|gpu_|Autofill|dbus|net::ERR|DevTools/i.test(String(msg))) errors.push(String(msg));
  });
});
require('../electron/main.js');
const finish = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); app.exit(ok ? 0 : 1); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
setTimeout(async () => {
  const win = BrowserWindow.getAllWindows().find(w => /index\.html|^http:\/\/127\.0\.0\.1:\d+\/?$/.test(w.webContents.getURL()) && !/[?&](mode|detached)=/.test(w.webContents.getURL()));
  if (!win) return finish(false, 'no main window');
  win.setSize(1400, 820);
  await sleep(300);
  const js = code => win.webContents.executeJavaScript(code);
  const place = v => js(`(() => { const s = document.getElementById('set-threads-place'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
  const rects = () => js(`(() => {
    const r = sel => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width) }; };
    return { vw: innerWidth, threads: r('#app > #threads-sidebar'), main: r('#main'), sidebar: r('#sidebar'), gutter: r('#app > .gutter'),
      sash: r('#app > #threads-sidebar .ts-sash'), btnThreads: r('#btn-threads'), btnSidebar: r('#btn-sidebar-toggle'),
      swapped: document.body.classList.contains('sidebars-swapped'), saved: localStorage.getItem('tv-threads-place'),
      sbEdge: getComputedStyle(document.getElementById('sidebar-inner')).borderLeftWidth,
      tsEdge: getComputedStyle(document.getElementById('threads-sidebar')).borderRightWidth };
  })()`);
  const drag = async (x, y, dx) => {
    win.focus();
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 6; i++) { win.webContents.sendInputEvent({ type: 'mouseMove', x: x + Math.round(dx * i / 6), y, button: 'left', modifiers: ['leftButtonDown'] }); await sleep(30); }
    win.webContents.sendInputEvent({ type: 'mouseUp', x: x + dx, y, button: 'left', clickCount: 1 });
    await sleep(400);
  };
  const shot = async name => { if (shots) fs.writeFileSync(path.join(shots, name), (await win.webContents.capturePage()).toPNG()); };

  // Open the threads sidebar, then swap.
  await js(`document.getElementById('threads-sidebar').classList.contains('collapsed') && document.getElementById('btn-threads').click()`);
  await sleep(500);
  await place('swap');
  await sleep(700);
  let s = await rects();
  if (!s.swapped || s.saved !== 'swap') return finish(false, `not swapped: ${JSON.stringify(s)}`);
  if (!(s.threads.l <= 1 && s.threads.r <= s.main.l + 1 && s.main.r <= s.sidebar.l + 1 && Math.abs(s.sidebar.r - s.vw) <= 1)) return finish(false, `order is not threads | main | workspaces: ${JSON.stringify(s)}`);
  if (!s.gutter || !(s.gutter.l >= s.main.r - 1 && s.gutter.r <= s.sidebar.l + 1)) return finish(false, `the resize gutter isn't between main and the workspaces: ${JSON.stringify(s)}`);
  if (Math.abs(s.sash.r - s.threads.r) > 1) return finish(false, `the threads resize edge isn't on its right: ${JSON.stringify(s)}`);
  if (!(s.btnThreads.l < s.btnSidebar.l)) return finish(false, 'the titlebar toggles did not swap');
  if (s.sbEdge !== '1px' || s.tsEdge !== '1px') return finish(false, `edges: workspaces left ${s.sbEdge}, threads right ${s.tsEdge}`);
  await shot('swap.png');

  // Drag the workspaces gutter left: the workspaces sidebar grows. Drag the threads edge right: the threads grow.
  const sbW = s.sidebar.w, tsW = s.threads.w;
  await drag(Math.round((s.gutter.l + s.gutter.r) / 2), 400, -60);
  s = await rects();
  if (!(s.sidebar.w > sbW + 30)) return finish(false, `dragging the gutter left didn't widen the workspaces (${sbW} → ${s.sidebar.w})`);
  await drag(s.threads.r - 2, 400, 50);
  s = await rects();
  if (!(s.threads.w > tsW + 30)) return finish(false, `dragging the threads edge right didn't widen them (${tsW} → ${s.threads.w})`);
  await shot('swap-resized.png');

  // Back to the default: workspaces left, threads right, the workspaces keep their width.
  const keptW = s.sidebar.w;
  await place('right');
  await sleep(700);
  s = await rects();
  if (s.swapped || !(s.sidebar.l <= 1 && s.main.r <= s.threads.l + 1 && Math.abs(s.threads.r - s.vw) <= 1)) return finish(false, `not restored: ${JSON.stringify(s)}`);
  if (Math.abs(s.sidebar.w - keptW) > 6) return finish(false, `the workspaces width changed on swap back (${keptW} → ${s.sidebar.w})`);
  if (!(s.btnSidebar.l < s.btnThreads.l)) return finish(false, 'the titlebar toggles did not swap back');
  await drag(Math.round((s.gutter.l + s.gutter.r) / 2), 400, 40);
  const back = await rects();
  if (!(back.sidebar.w > s.sidebar.w + 20)) return finish(false, `the workspaces gutter doesn't drag after swapping back (${s.sidebar.w} → ${back.sidebar.w})`);
  await shot('default.png');
  if (errors.length) return finish(false, `renderer errors:\n  ${errors.join('\n  ')}`);
  finish(true, 'threads left / workspaces right: order, edges, both resize drags, titlebar toggles, and back');
}, 12000);
