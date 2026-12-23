#!/usr/bin/env node
// browser_read({ logs: true }): console output and failed requests of a real <webview> guest.
const assert = require('node:assert/strict');
if (!process.versions.electron) {
  const { status } = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
  process.exit(status ?? 1);
}
const http = require('http');
const { app, BrowserWindow, session, webContents } = require('electron');
const { watchPage, watchRequests, readLogs, netIdle } = require('../electron/browser-logs');
const timer = setTimeout(() => { console.error('Browser logs test timed out'); app.exit(1); }, 30000);

app.whenReady().then(async () => {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    r.statusCode = q.url.startsWith('/missing') ? 404 : 200;
    if (q.url.startsWith('/slow')) return setTimeout(() => r.end('ok'), 400);
    r.end('<!doctype html><title>t</title>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  watchRequests(session.defaultSession, id => webContents.fromId(id));
  const guest = new Promise(r => app.on('web-contents-created', (_e, wc) => { if (wc.getType() === 'webview') { watchPage(wc); wc.once('did-finish-load', () => r(wc)); } }));
  const win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true } });
  await win.loadURL(base);
  await win.webContents.executeJavaScript(`{ const v = document.createElement('webview'); v.src = '${base}/'; document.body.append(v); 0 }`);
  const wc = await guest;
  const settle = () => new Promise(r => setTimeout(r, 300));
  const run = async code => { await wc.executeJavaScript(`(async () => { ${code} })().then(() => 0)`); await settle(); return readLogs(wc); };

  // netIdle: waits for what the page asked for since a moment, and says what it gave up on.
  await wc.executeJavaScript(`fetch('/slow?old'); 0`); await new Promise(r => setTimeout(r, 60));
  const since = Date.now();
  assert.deepEqual((await netIdle(wc, { since })).pending, [], 'a request from before counts');
  await wc.executeJavaScript(`fetch('/slow-new?token=1'); 0`); await new Promise(r => setTimeout(r, 60));
  assert.deepEqual((await netIdle(wc, { since })).pending, [`GET ${base}/slow-new`], 'the open request, without its query');
  assert.deepEqual(await netIdle(wc, { since, maxMs: 3000 }), { waited: true, pending: [] });
  assert(Date.now() - since >= 350, 'it did not wait for the answer');

  // A click that reaches the page late (a busy machine), with a clock ticking: the read still comes after it.
  await wc.executeJavaScript(`window.clicks = 0; document.body.innerHTML = '<button style="position:fixed;inset:0" onclick="clicks++">Go</button><p id="clock"></p>'; window.tick = setInterval(() => { clock.textContent = Date.now(); }, 20);
    (${require('../browser-act').toString()})(document, { phase: 'hitTest', points: [], watch: 1 }).then(() => 0)`);
  const settled = wc.executeJavaScript('__tvSettle({ quiet: true, ups: 1 }).then(() => clicks)');
  await new Promise(r => setTimeout(r, 150));
  for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 20, y: 20, button: 'left', clickCount: 1 });
  assert.equal(await settled, 1, 'the page was read before it had the click');
  await wc.executeJavaScript('clearInterval(tick); __tvSettle.unwatch(); document.body.innerHTML = ""; 0');

  await win.webContents.executeJavaScript(`fetch('/missing-host').then(() => 0)`);
  assert.deepEqual(await run(''), { logs: [] }, 'a clean page has no logs, and the app\'s own requests stay out');

  const { logs } = await run(`console.error('boom'); console.log('same'); console.log('same');
    setTimeout(() => { throw new Error('uncaught one'); });
    await fetch('/missing?token=SECRET#x'); await fetch('/ok');
    await fetch('http://127.0.0.1:1/x').catch(() => {});
    const c = new AbortController(), f = fetch('/aborted', { signal: c.signal }).catch(() => {}); c.abort(); await f;
    await new Promise(r => { new WebSocket('ws://127.0.0.1:1/hmr').onerror = r; }).catch(() => {});`);
  const has = re => assert(logs.some(l => re.test(l)), `${re} not in ${JSON.stringify(logs, null, 1)}`);
  has(/^error: boom/); has(/^info: same.* ×2$/); has(/^error: Uncaught Error: uncaught one/);
  has(/^request failed: GET http:\/\/127\.0\.0\.1:\d+\/missing 404 \(xhr\)$/);
  has(/^request failed: GET http:\/\/127\.0\.0\.1:1\/x net::ERR_/);
  assert(!/SECRET|\/ok|\/aborted/.test(logs.join('\n')), logs.join('\n'));

  const many = await run(`for (let i = 0; i < 300; i++) console.log(i + ' ' + 'x'.repeat(1000));`);
  assert(many.logs.join('').length <= 9000 && many.olderLogs === 200 - many.logs.length, 'long logs are capped');
  assert.match(many.logs.at(-1), /^info: 299 /, 'the newest entries are the ones kept');

  await wc.executeJavaScript('history.pushState({}, "", "/spa"); 0'); await settle();
  assert(readLogs(wc).logs.length, 'an in-page navigation keeps the log');
  await wc.loadURL(base + '/missing-page'); await settle();
  assert.deepEqual(readLogs(wc).logs, [`request failed: GET ${base}/missing-page 404 (mainFrame)`], 'a new page starts a new log');

  console.log('PASS: browser logs');
  clearTimeout(timer); app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
