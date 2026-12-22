#!/usr/bin/env node
// browser_run and input into frames from other sites, in a real guest: a WebGL canvas (its buffer is cleared once
// painted, so only a screen capture can read it) that moves by itself and takes trusted keys only, and a
// cross-process iframe, which sendInputEvent alone never reaches.
const assert = require('node:assert/strict');
const path = require('path');
if (!process.versions.electron) {
  const { scriptBody, evalExpression } = require('../electron/delegate-mcp');
  const AsyncFunction = (async () => {}).constructor;
  const ev = code => new AsyncFunction(`return ${evalExpression(code)}`)();
  const run = code => new AsyncFunction('tv', scriptBody(code, 'tv'))({ k: 5 });
  (async () => {
    assert.equal(await ev('1+1;'), 2);
    assert.equal(await ev('const a = 2; a * 3'), 6);
    assert.equal(await ev('const a = [1,2];\nfor (const x of a) {}\na.length // two'), 2);
    assert.equal(await ev('return 7'), 7);
    assert.equal(await ev('const f = async () => 4; await f()'), 4);
    assert.equal(await ev('if (true) { 3 }'), undefined);
    assert.throws(() => evalExpression('const = 3'), /does not parse/);
    assert.equal(await run('async tv => { return tv.k }'), 5);
    assert.equal(await run('const z = tv.k;\nwhile (false) {}\nreturn z'), 5);
    console.log(' - code: expressions, statements, returns and functions all give their value');
    const fs = require('fs'), profile = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-run-test-'));
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined, TV_TEST_PROFILE: profile };
    const cp = require('child_process'), args = [require('electron'), __filename, '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...process.argv.slice(2)];
    // Its own display: on the desktop, whatever the user does decides whether the window gets frames.
    if (process.platform === 'linux' && cp.spawnSync('which', ['xvfb-run']).status === 0) { delete env.WAYLAND_DISPLAY; args.unshift('xvfb-run', '-a', '-s', '-screen 0 1440x900x24'); args.push('--ozone-platform=x11'); }
    const status = cp.spawnSync(args[0], args.slice(1), { stdio: 'inherit', env }).status ?? 1;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    process.exit(status);
  })().catch(err => { console.error(err); process.exit(1); });
  return;
}
const http = require('http');
const { app, BrowserWindow, webContents } = require('electron');
const runs = require('../electron/browser-run');
const { runBrowserInput } = require('../electron/browser-input');
// A profile of its own: page zoom is remembered per site, so one run would change the next.
app.setPath('userData', process.env.TV_TEST_PROFILE);
const timer = setTimeout(() => { console.error('browser_run test timed out'); app.exit(1); }, 60000);
const until = async (fn, what) => { for (const end = Date.now() + 10000; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out waiting for ' + what); await new Promise(r => setTimeout(r, 20)); } };

const GAME = port => `<!doctype html><title>game</title><body style="margin:0"><canvas id=c width=200 height=100 style="position:absolute;left:40px;top:30px"></canvas>
<iframe src="http://localhost:${port}/child" style="position:absolute;left:300px;top:40px;width:300px;height:200px;border:0"></iframe><script>
// A row of 10 cells: the red one moves with trusted arrow keys; a blue one walks by itself.
window.blurs=0;addEventListener('blur',()=>blurs++);let me=2,it=0;const g=c.getContext('webgl');window.hasGL=!!g;
addEventListener('keydown',e=>{if(!e.isTrusted)return;if(e.key==='ArrowRight')me++;if(e.key==='ArrowLeft')me--});
setInterval(()=>it=(it+1)%10,500);const R=(x,y,k)=>{g.enable(g.SCISSOR_TEST);g.scissor(x*20,50-y*50,19,49);g.clearColor(...k,1);g.clear(g.COLOR_BUFFER_BIT)};
(function f(){requestAnimationFrame(f);for(let x=0;x<10;x++){R(x,0,x===me?[1,0,0]:[.1,.1,.1]);R(x,1,x===it?[0,0,1]:[.12,.1,.1])}})()</script>`;
const CHILD = `<body style="margin:0"><button id=b onclick="n++" style="position:absolute;left:20px;top:20px;width:100px;height:40px">Consent</button>
<input id=i style="position:absolute;left:20px;top:80px;width:100px;height:20px"><input id=p type=password style="position:absolute;left:20px;top:120px;width:100px;height:20px"><script>let n=0,trusted=true;addEventListener('click',e=>trusted&&=e.isTrusted)</script>`;

app.whenReady().then(async () => {
  // Pure parts: cell averages ignore the edges, and near colours share a character.
  const bmp = Buffer.alloc(8 * 4 * 4);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) { const i = (y * 8 + x) * 4, edge = x % 4 === 0; bmp[i + 2] = edge ? 0 : x < 4 ? 200 : 10; bmp[i + 3] = 255; }
  const cells = runs.sampleGrid(bmp, 8, 4, 2, 1);
  assert.deepEqual([...cells], [200, 0, 0, 10, 0, 0]);
  assert.deepEqual(runs.gridText(Buffer.from([0, 0, 0, 9, 9, 9, 255, 0, 0, 5, 5, 5]), 2, 2), { palette: { '.': '#000000', A: '#ff0000' }, rows: ['..', 'A.'] });
  assert.throws(() => runs.gridSpec({ cols: 0, rows: 3 }, 'grid'), /whole numbers/);
  assert.throws(() => runs.checkCode('const = 1'), /does not parse/);

  let port;
  const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url === '/child' ? CHILD : q.url === '/host' ? `<body style="margin:0"><webview id=w src="http://127.0.0.1:${port}/" style="width:800px;height:500px" webpreferences="backgroundThrottling=no"></webview>` : GAME(port)); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  const win = new BrowserWindow({ width: 900, height: 600, webPreferences: { webviewTag: true } });
  await win.loadURL(`http://127.0.0.1:${port}/host`);
  const wc = await until(() => webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.mainFrame.frames[0]), 'the guest');
  const child = wc.mainFrame.frames[0], inChild = code => child.executeJavaScript(code);
  await until(() => inChild('typeof n === "number" && document.readyState === "complete"').catch(() => false), 'the frame');
  assert.notEqual(child.processId, wc.mainFrame.processId, 'the frame must live in another process for this test to mean anything');

  await inChild('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'); // on screen, not just loaded
  // ── Foreign frame: click, type and keys arrive, trusted, at any zoom ──
  await runBrowserInput(wc, { op: 'click', x: 370, y: 80 });
  assert.equal(await inChild('n'), 1, 'a click did not reach the cross-site frame');
  await runBrowserInput(wc, { op: 'click', x: 370, y: 130 });
  await runBrowserInput(wc, { op: 'type', text: 'card 42', preChecked: true });
  await runBrowserInput(wc, { op: 'press', key: 'Backspace' });
  await runBrowserInput(wc, { op: 'press', key: 'Shift+a' });
  assert.equal(await inChild('i.value'), 'card 4A');
  await runBrowserInput(wc, { op: 'type', text: 'new', clear: true });
  assert.equal(await inChild('i.value'), 'new');
  await runBrowserInput(wc, { op: 'click', x: 370, y: 170 });
  await assert.rejects(runBrowserInput(wc, { op: 'type', text: 'secret', preChecked: true }), /password/, 'typed into a password field of a frame');
  const width = await wc.executeJavaScript('innerWidth');
  wc.setZoomFactor(1.25);
  await until(async () => await wc.executeJavaScript('innerWidth') !== width, 'the zoom');
  await wc.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))'); // the frame's new place is known once painted
  await runBrowserInput(wc, { op: 'click', x: 370, y: 80 });
  assert.equal(await inChild('n'), 2, 'a click missed the frame on a zoomed page');
  assert.equal(await inChild('trusted'), true);
  wc.setZoomFactor(1);
  await until(async () => await wc.executeJavaScript('innerWidth') === width, 'the zoom');
  // Off screen, the app keeps a pane an agent uses transparent and out of the mouse's way (.agent-ghost).
  const look = css => win.webContents.executeJavaScript(`document.querySelector('webview').style.cssText = 'width:800px;height:500px;${css}'`);
  await look('opacity:0;pointer-events:none');
  await runBrowserInput(wc, { op: 'click', x: 370, y: 80 });
  assert.equal(await inChild('n'), 3, 'a click missed the frame of a page off screen');
  await runBrowserInput(wc, { op: 'click', x: 370, y: 130 });
  await runBrowserInput(wc, { op: 'type', text: 'unseen', clear: true });
  assert.equal(await inChild('i.value'), 'unseen');
  await look('');
  await runBrowserInput(wc, { op: 'click', x: 100, y: 300 }); // keyboard back to the page itself
  console.log(' - cross-site frame: click, type, keys and clear arrive (zoomed and off screen too); password fields are refused');

  // ── browser_run ──
  assert.equal(await wc.executeJavaScript('hasGL'), true, 'no WebGL here');
  const rect = '{x:40,y:30,width:200,height:100}';
  const play = async (code, opts = {}) => runs.report(runs.start(wc, { code, ...opts }), opts.waitMs ?? 20000);
  const row = `const row = async y => (await tv.frame({rect:${rect},cols:10,rows:2})).map(p=>p)[y];const red = async () => (await row(0)).findIndex(p=>p[0]>200);const blue = async () => (await row(1)).findIndex(p=>p[2]>200);`;
  let r = await play(`${row} const a = await red(); await tv.press(['ArrowRight','ArrowRight','ArrowRight']); const b = await red(); await tv.press('ArrowLeft'); const c = await red(); tv.log('moved', {a,b,c}); return [a,b,c]`);
  assert.deepEqual([r.status, r.value, r.error], ['done', [2, 5, 4], undefined], JSON.stringify(r));
  assert.deepEqual(r.logs, ['moved {"a":2,"b":5,"c":4}']);
  // Looking and reacting keeps up with something that moves every 500 ms (a frame alone takes 80-180 ms on software GL).
  r = await play(`${row} let hits=0, last=-1; const t=performance.now(); while(performance.now()-t<5000){ const f=(await tv.frame({rect:${rect},cols:10,rows:2})).map(p=>p), b=f[1].findIndex(p=>p[2]>200); if(b!==last){hits++; last=b} let m=f[0].findIndex(p=>p[0]>200); while(m<b){await tv.press('ArrowRight');m++} while(m>b){await tv.press('ArrowLeft');m--} } return hits`);
  assert.ok(r.value >= 8 && r.value <= 12, `saw ${r.value} of about 10 moves`);
  // It runs past waitMs, reports as it goes, believes it has the focus, and can be stopped.
  r = await play('for(let i=0;;i++){ tv.log(i, document.hasFocus()); await tv.sleep(20) }', { waitMs: 1000 });
  assert.equal(r.status, 'running'); assert.match(r.logs[0], /^0 true$/);
  assert.throws(() => runs.start(wc, { code: '1' }), /still going/);
  runs.stop(wc, 'enough');
  r = await runs.report(runs.get(wc, r.runId), 3000);
  assert.deepEqual([r.status, r.reason], ['stopped', 'enough']);
  r = await play('await tv.sleep(60000)', { maxMs: 200 });
  assert.match(r.reason, /maxMs/);
  const t0 = Date.now();
  r = await play('await tv.press(Array(50).fill("ArrowLeft"), { holdMs: 400 })', { waitMs: 100 });
  runs.stop(wc, 'hands off');
  r = await runs.report(runs.get(wc, r.runId), 5000);
  assert.deepEqual([r.status, r.reason], ['stopped', 'hands off']);
  assert.ok(Date.now() - t0 < 3000, 'a list of held keys was not cut short');
  r = await play('tv.down("ArrowRight"); await tv.sleep(1); null.x');
  assert.equal(r.status, 'failed'); assert.match(r.error, /TypeError/);
  r = await play('await tv.press("NoSuchKey-")');
  assert.equal(r.status, 'failed', 'an unknown key must fail');
  r = await play('location.reload(); await tv.sleep(5000)');
  assert.deepEqual([r.status, r.reason], ['stopped', 'The page navigated away']);
  assert.equal(await wc.executeJavaScript('Object.getOwnPropertyNames(window).filter(k=>k.startsWith("__tvRun")).length'), 0);
  // Pixel frames, and finding a board by its edges.
  await wc.executeJavaScript(`document.body.style.background='#fff';document.body.insertAdjacentHTML('beforeend', '<div id=board style="position:absolute;left:613px;top:262px;width:100px;height:200px;background:#222"></div>');new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
  r = await play(`const f = await tv.frame({rect:{x:600,y:250,width:30,height:30}}); let none; try { (await tv.frame()).text } catch (e) { none = e.message } return [f.cols, f.rows, f.hex(12,20), f.hex(13,20), none, await tv.findGrid({cols:10,rows:20}), await tv.findGrid({cols:10,rows:20,rect:{x:560,y:250,width:200,height:230}}), await tv.findGrid({cols:3,rows:20})]`);
  assert.deepEqual(r.value?.slice(0, 4), [30, 30, '#ffffff', '#222222'], JSON.stringify(r));
  assert.match(r.value[4], /16384/);
  for (const b of r.value.slice(5, 7)) assert.deepEqual([b?.x, b?.y, b?.width, b?.height], [613, 262, 100, 200], JSON.stringify(r.value));
  assert.equal(r.value[7], null, 'found a board that is not there');
  // A loop that never awaits freezes the page: the script is killed, told why, and the page lives on.
  r = await play('await tv.press("ArrowLeft"); for (;;) {}');
  assert.equal(r.status, 'failed'); assert.match(r.error, /froze the page.*tv\.press/);
  r = await play('for (;;) {}', { waitMs: 100 });
  runs.stop(wc, 'enough');
  r = await runs.report(runs.get(wc, r.runId), 6000);
  assert.deepEqual([r.status, r.reason], ['stopped', 'enough']); assert.match(r.frozen, /never awaits/);
  assert.equal(await wc.executeJavaScript('1+1'), 2, 'the page is still frozen');
  console.log(' - browser_run: reads WebGL, plays trusted keys, keeps up, streams logs, stops on time, on demand, on error and on navigation');
  console.log('PASS: browser_run and cross-site frames');
  clearTimeout(timer); app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
