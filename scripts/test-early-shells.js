// The shells of a saved layout start before the page is up, and each visible pane gets exactly that one: right folder,
// prompt shown, typing works, none started twice. Boots the real app with its own HOME, never your ~/.terminalvibe.
const fs = require('fs'), path = require('path'), os = require('os');
if (!process.versions.electron) {
  const cp = require('child_process');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-early-'))), conf = path.join(home, '.terminalvibe');
  for (const d of [conf, path.join(home, 'one'), path.join(home, 'two')]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(home, '.bashrc'), `PS1='READY$ '\n`);
  const group = (id, ...tabs) => ({ type: 'group', id, activeTermId: tabs[0].id, history: [], terminals: tabs });
  const tab = (id, dir) => ({ id, label: id, cwd: path.join(home, dir) });
  fs.writeFileSync(path.join(conf, 'state.json'), JSON.stringify({ activeWsId: 'w1', folders: [], sideOrder: [{ type: 'ws', id: 'w1' }],
    workspaces: [{ id: 'w1', label: 'Main', activeTermId: 'a', layout: { type: 'split', id: 's1', direction: 'horizontal', sizes: [50, 50],
      children: [group('g1', tab('a', 'one'), tab('hidden', 'one')), group('g2', tab('b', 'two'))] } }] }));
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const server = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'dev-server.js')], { stdio: 'ignore', env: { ...process.env, APP_PORT: port } });
  const r = cp.spawnSync(require('electron'), [__filename, '--no-sandbox'],
    { stdio: 'inherit', timeout: 60000, env: { ...process.env, HOME: home, USERPROFILE: home, SHELL: '/bin/bash', TV_DEV_PORT: port, ELECTRON_ENABLE_LOGGING: '0' } });
  server.kill();
  fs.rmSync(home, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('assert/strict'), home = os.homedir();
const spawns = []; // every shell started, and whether the page had asked for a terminal by then
let asked = false;
const pty = require('node-pty'), spawn = pty.spawn;
pty.spawn = (file, args, options) => { const t = spawn(file, args, options); spawns.push({ cwd: options.cwd, asked, t }); return t; };
const handle = ipcMain.handle;
ipcMain.handle = function (channel, fn) { return handle.call(this, channel, channel === 'terminal:create' ? (...a) => { asked = true; return fn(...a); } : fn); };
require('../electron/main.js');
ipcMain.handle = handle;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const seen = {}; // terminal id → everything the page was sent
app.on('web-contents-created', (_e, wc) => { const send = wc.send; wc.send = function (c, p) { if (c === 'terminal:data') seen[p.id] = (seen[p.id] || '') + p.data; return send.apply(this, arguments); }; });
(async () => {
  const until = async (what, test) => { for (let i = 0; i < 300; i++) { if (test()) return; await sleep(50); } throw new Error(`${what}: ${JSON.stringify(seen)}`); };
  await until('prompts', () => /READY/.test(seen.a) && /READY/.test(seen.b));
  const page = BrowserWindow.getAllWindows()[0].webContents;
  await page.executeJavaScript(`for (const id of ['a', 'b']) window.electronAPI.terminalWrite({ id, data: 'echo "in:$PWD size:$(stty size)"\\r' }); 1`);
  await until('answers', () => /in:\//.test(seen.a) && /in:\//.test(seen.b));
  await sleep(1000);
  assert.match(seen.a, new RegExp(`in:${home}/one size:`)); assert.match(seen.b, new RegExp(`in:${home}/two size:`));
  // One startup each: a pane handed a second shell would announce its folder once more.
  for (const id of ['a', 'b']) assert.equal(seen[id].split('\x1b]133;A').length - 1, 2, `${id}: one prompt at start, one after the command: ${JSON.stringify(seen[id])}`);
  await until('the hidden tab', () => seen.hidden); // not started early: the page does that when idle
  assert.deepEqual(spawns.map(s => [path.basename(s.cwd), s.asked]), [['one', false], ['two', false], ['one', true]], 'visible panes: once each, before the page asked');
  for (const { t } of spawns) process.kill(t.pid, 0); // alive
  console.log('early shells: ok');
  app.exit(0);
})().catch(err => { console.error('FAIL', err); app.exit(1); });
