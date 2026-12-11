// electron/mobile-server.js: token auth, ETag 304s, JSON-only renderer calls, image path guard.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-mobile-'));
const port = 17690 + Math.floor(Math.random() * 1000);
fs.writeFileSync(path.join(dir, 'mobile.json'), JSON.stringify({ port, token: 'abcdefabcdefabcdef' }));
fs.writeFileSync(path.join(dir, 'a.png'), 'PNG');
const calls = [];
const win = { isDestroyed: () => false, webContents: { executeJavaScript: async code => { calls.push(code); return code.includes('.threads(') ? [{ id: 't1' }] : code.includes('.termOptions(') ? { theme: { background: '#141414', foreground: '</script><b>' } } : true; } } };
const log = console.log; console.log = () => {};
const srv = require('../electron/mobile-server').start({ getWindow: () => win, configDir: dir });
const base = `http://127.0.0.1:${port}/api`, H = { Authorization: 'Bearer abcdefabcdefabcdef', 'Content-Type': 'application/json' };
srv.on('listening', async () => {
  try {
    assert.equal((await fetch(base + '/threads')).status, 401);
    let r = await fetch(base + '/threads', { method: 'OPTIONS' });
    assert.equal(r.status, 204); assert.match(r.headers.get('access-control-allow-headers'), /Authorization/);
    assert.equal((await fetch(base + '/threads', { headers: { Authorization: 'Bearer abcdefabcdefabcdeX' } })).status, 401);
    r = await fetch(base + '/threads', { headers: H });
    assert.deepEqual(await r.json(), [{ id: 't1' }]);
    assert.equal((await fetch(base + '/threads', { headers: { ...H, 'If-None-Match': r.headers.get('etag') } })).status, 304);
    r = await fetch(base + '/threads/a%22b/send', { method: 'POST', headers: H, body: JSON.stringify({ text: 'hi"); alert(1); ("' }) });
    assert.equal(r.status, 200);
    assert.equal(calls.at(-1), 'window.__tvMobile.send(...["a\\"b","hi\\"); alert(1); (\\"",[],"send",0,"countdown"])');
    assert.equal((await fetch(base + '/threads/x/send', { method: 'POST', headers: H, body: '{"text":"  "}' })).status, 400);
    r = await fetch(base + '/terminals/t1/act', { method: 'POST', headers: H, body: JSON.stringify({ act: 'lock', value: true }) });
    assert.equal(calls.at(-1), 'window.__tvMobile.termAct(...["t1","lock",true])');
    await fetch(base + '/threads/x/act', { method: 'POST', headers: H, body: JSON.stringify({ act: 'rename', value: { a: 1 } }) });
    assert.equal(calls.at(-1), 'window.__tvMobile.threadAct(...["x","rename",null])');
    assert.equal((await fetch(base + '/image?path=/etc/passwd.png', { headers: H })).status, 403);
    assert.equal((await fetch(base + `/image?path=${encodeURIComponent(dir + '/../' + path.basename(dir) + '/a.png')}`, { headers: H })).status, 200);
    r = await fetch(`http://127.0.0.1:${port}/term/`); assert.equal(r.status, 200);
    const term = await r.text();
    assert.match(term, /window\.TV_OPTS = \{"theme":\{"background":"#141414"/); // the desktop's settings, filled in
    assert.ok(!term.includes('</script><b>'), 'a setting cannot close the script tag');
    // Settings' "New key": the old key stops working at once, the new one works and is saved with the other settings.
    const fresh = srv.newToken();
    assert.equal((await fetch(base + '/ping', { headers: H })).status, 401);
    assert.equal((await fetch(base + '/ping', { headers: { Authorization: `Bearer ${fresh.token}` } })).status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'mobile.json'), 'utf8')), { port, token: fresh.token });
    r = await fetch(`http://127.0.0.1:${port}/openui/`); assert.equal(r.status, 200); assert.match(await r.text(), /tvMount/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/openui/openui.js`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/openui/app.js`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/openui/..%2Fpackage.json`)).status, 404);
    log('mobile-server: ok');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
