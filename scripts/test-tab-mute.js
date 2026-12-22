// The speaker on a browser tab mutes and unmutes its page, without switching to the tab. Boots the real app on a
// throwaway config folder, like test-boot.js (run node scripts/build-dist.js first).
if (!process.versions.electron) {
  const path = require('path'), cp = require('child_process'), fs = require('fs');
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-mute-'));
  const server = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'dev-server.js')], { stdio: 'ignore' });
  const r = cp.spawnSync(require('electron'), [__filename, '--no-sandbox'],
    { stdio: 'inherit', env: { ...process.env, HOME: home, USERPROFILE: home, ELECTRON_ENABLE_LOGGING: '0' } });
  server.kill();
  fs.rmSync(home, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}
const assert = require('assert');
const { app, BrowserWindow, webContents } = require('electron');
require('../electron/main.js');
const until = async (what, fn) => {
  for (let i = 0; i < 100; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`timed out: ${what}`);
};
(async () => {
  await app.whenReady();
  const win = await until('main window', () => BrowserWindow.getAllWindows().find(w => /index\.html|^http:\/\/127\.0\.0\.1:\d+\/?$/.test(w.webContents.getURL())));
  const js = code => win.webContents.executeJavaScript(code);
  await until('a terminal', () => js("!!document.querySelector('.term-slot .xterm') && !!document.querySelector('.tg-btn[title*=\"rowser\"], .tg-btn[data-tip*=\"rowser\"]')"));
  await js("document.querySelector('.tg-btn[title*=\"rowser\"], .tg-btn[data-tip*=\"rowser\"]').click()");
  // A new tab has no page until it gets an address.
  const site = require('http').createServer((_q, r) => r.end('<title>tone</title>')).listen(0, '127.0.0.1');
  await until('the server', () => site.address());
  await until('the address bar', () => js("!!document.querySelector('.browser-url')"));
  await js(`{ const i = document.querySelector('.browser-url'); i.value = 'http://127.0.0.1:${site.address().port}/'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }`);
  const page = await until('the page', () => webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getTitle() === 'tone' && !w.isLoading()));
  await new Promise(r => setTimeout(r, 1000));
  const width = () => js("document.querySelector('.tg-tab-icon').parentElement.getBoundingClientRect().width");
  const quiet = await width();
  await page.executeJavaScript('{ const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); g.gain.value = .02; o.connect(g).connect(c.destination); o.start(); c.resume(); }', true);
  const label = () => js("document.querySelector('.tg-tab .tab-audio')?.getAttribute('aria-label') || ''");
  await until('the speaker', async () => await label() === 'Mute tab');
  assert.strictEqual(await width(), quiet, 'the speaker changed the tab\'s width');
  await js("[...document.querySelectorAll('.tg-tab')].find(t => !t.querySelector('.tab-audio')).click()"); // the terminal's tab
  const active = () => js("document.querySelector('.tg-tab.active').dataset.termid");
  const before = await active();
  const press = async () => { // a real mouse click on the button
    const p = await js("(() => { const r = document.querySelector('.tg-tab .tab-audio').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()");
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
  };
  await press();
  await until('muted', () => page.isAudioMuted());
  await new Promise(r => setTimeout(r, 3000)); // a muted page may report silence: the button must stay
  assert.strictEqual(await label(), 'Unmute tab');
  if (process.env.SHOT) require('fs').writeFileSync(process.env.SHOT, (await win.webContents.capturePage({ x: 0, y: 0, width: 900, height: 110 })).toPNG());
  await press();
  await until('unmuted', () => !page.isAudioMuted());
  await until('the speaker again', async () => await label() === 'Mute tab');
  assert.strictEqual(await active(), before, 'the press switched tabs');
  console.log('PASS: tab mute');
  app.exit(0);
})().catch(e => { console.log(`FAIL: ${e.message}`); app.exit(1); });
