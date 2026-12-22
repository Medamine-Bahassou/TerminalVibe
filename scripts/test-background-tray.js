// The composer's Background tray in the real app: delegate_task runs (any harness) and a server the agent left running show
// in one place with their live step, open their thread and stop. No agent runs: run files and processes stand in for them.
// node scripts/test-background-tray.js [out.png]
const path = require('path'), fs = require('fs'), cp = require('child_process'), os = require('os');
if (!process.versions.electron) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-bgtray-')), port = String(17000 + process.pid % 2000);
  const env = { ...process.env, HOME: home, USERPROFILE: home, APP_PORT: port, TV_DEV_PORT: port }; delete env.ELECTRON_RUN_AS_NODE; delete env.TERMINALVIBE_DATA_DIR;
  const server = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'dev-server.js')], { stdio: 'ignore', env });
  const r = cp.spawnSync(require('electron'), [__filename, '--no-sandbox', '--ozone-platform=headless', ...process.argv.slice(2)], { stdio: 'inherit', env, timeout: 50000 });
  server.kill(); fs.rmSync(home, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}
const { app, BrowserWindow } = require('electron'), assert = require('assert/strict');
const png = process.argv.find(a => a.endsWith('.png')), kids = [];
require('../electron/main.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const spawnFor = (pane, args) => { const c = cp.spawn('node', args, { detached: true, stdio: 'ignore', env: { ...process.env, TERMINALVIBE_PANE_ID: pane } }); kids.push(c); return c; };
app.whenReady().then(async () => {
  await sleep(4000);
  const win = BrowserWindow.getAllWindows().find(w => /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(w.webContents.getURL()));
  const js = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const until = async (code, what) => { for (let i = 0; i < 80; i++) { const v = await js(`return ${code}`); if (v) return v; await sleep(100); } throw Error('never: ' + what); };
  win.setSize(1200, 800);
  const pane = await js(`const key = await window.__tvMobile.create(); return (document.querySelector('.tg-chat-view [id^="slot-"], .tg-chat-view')?.closest('[data-term-id]')?.dataset.termId) || key;`);
  const dir = path.join(os.homedir(), '.terminalvibe', 'subagents'); fs.mkdirSync(dir, { recursive: true });
  const run = (id, harness, description, last, ago) => {
    const child = spawnFor('', ['-e', 'setInterval(()=>{},1e3)']), s = { id, harness, sessionId: 'sess-' + id, status: 'running', pid: child.pid, startedAt: Date.now() - ago, pane, background: true, description, last };
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(s)); return s;
  };
  const a = run('aaaa.1', 'codex', 'Review the storage layer', 'Read electron/threads.js', 134000);
  run('bbbb.2', 'claude', 'Find every caller of saveState', 'Grep saveState( in app.js and the electron folder, then read each one of the files that came back', 61000);
  run('cccc.3', 'opencode', 'Update the docs', null, 5000);
  spawnFor(pane, ['-e', "require('http').createServer(()=>{}).listen(0,'127.0.0.1')"]);
  const q = s => `document.querySelector('#sbr-thread ${s}')`;
  await until(`${q('.thr-bg-bubble')}?.getAttribute('aria-label') === 'Show background: 3 subagents, 1 server'`, 'the bubble with every kind').catch(async e => { throw Error(e.message + ' got ' + await js(`return ${q('.thr-bg-bubble')}?.getAttribute('aria-label')`) + ' pane ' + pane); });
  const shot = async n => png && fs.writeFileSync(png.replace('.png', n + '.png'), (await win.webContents.capturePage()).toPNG());
  await shot('-closed');
  await js(`${q('.thr-bg-bubble')}.click()`); await sleep(500);
  await shot('-open');
  const rows = await js(`return [...document.querySelectorAll('#sbr-thread .thr-bg-row')].map(r => [r.querySelector('.thr-bg-desc').textContent, r.querySelector('.thr-bg-now-text').textContent, !!r.querySelector('.thr-bg-stop'), r.scrollWidth <= r.clientWidth])`);
  assert.deepEqual(rows.slice(0, 3).map(r => r[1].slice(0, 12)), ['Read electro', 'Grep saveSta', 'Starting']);
  assert.match(rows[3][1], /^http:\/\/.*:\d+/); assert.ok(rows.every(r => r[2] && r[3]), 'each row fits and can be stopped');
  // A new step changes the text in place: the row (its hover, its buttons) stays.
  await js(`${q('.thr-bg-row')}._same = true`);
  fs.writeFileSync(path.join(dir, 'aaaa.1.json'), JSON.stringify({ ...a, last: 'Bash npm test' }));
  await until(`${q('.thr-bg-row')}?.querySelector('.thr-bg-now-text').textContent === 'Bash npm test'`, 'the live step');
  assert.ok(await js(`return ${q('.thr-bg-row')}._same`), 'updated in place');
  await js(`${q('.thr-bg-stop[data-task="aaaa.1"]')}.click()`);
  await until(`document.querySelectorAll('#sbr-thread .thr-bg-row').length === 3`, 'the stopped subagent leaving');
  assert.throws(() => process.kill(kids[0].pid, 0), 'its process is gone');
  assert.ok(fs.existsSync(path.join(dir, 'aaaa.1.stop')), 'its server is told the user stopped it');
  await js(`${q('.thr-bg-stop[data-pid]')}.click()`);
  await until(`document.querySelectorAll('#sbr-thread .thr-bg-row').length === 2`, 'the stopped server leaving');
  await js(`${q('.thr-bg-open')}.click()`);
  await until(`[...document.querySelectorAll('.thr-parent-kind')].some(e => e.textContent === 'Subagent of' && e.getClientRects().length)`, "the subagent's own thread");
  console.log('PASS: every background subagent and server shows in one tray, live, opens and stops');
  return 0;
}).catch(e => { console.error('FAIL:', e.message); return 1; }).then(code => { for (const c of kids) try { process.kill(-c.pid, 'SIGKILL'); } catch {} app.exit(code); });
