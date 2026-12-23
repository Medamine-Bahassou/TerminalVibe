// The browser pilot (electron/browser-pilot.js) and its command bar, in the real app but without a model: a stand-in for
// Claude Code speaks its stream-json protocol, and the goal itself carries the answers it gives, one per turn.
// How well a real model does is measured by eval-browser-agent.js. TV_TEST_ONLY=<regex> runs only matching checks.
'use strict';
const path = require('path'), cp = require('child_process'), fs = require('fs'), http = require('http');
const has = bin => cp.spawnSync('which', [bin]).status === 0;
if (!process.versions.electron) {
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-pilot-')), bin = path.join(home, '.local', 'bin');
  const probe = http.createServer().listen(0, '127.0.0.1', () => {
    const port = String(probe.address().port);
    probe.close(() => {
      fs.mkdirSync(bin, { recursive: true });
      // [answers] after "Goal: " or "The person says: " are given in order; "~300 " before a line makes it think that long first.
      fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('fs'), log = o => fs.appendFileSync(${JSON.stringify(path.join(home, 'claude.log'))}, JSON.stringify(o) + '\\n'), out = o => process.stdout.write(JSON.stringify(o) + '\\n');
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit(); }
let plan = [], job = 0, buf = '', busy = false; const wait = ms => new Promise(r => setTimeout(r, ms));
const end = () => { if (busy) { busy = false; out({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 9 } }); } };
log({ start: process.pid });
process.stdin.on('data', d => { buf += d; let nl; while ((nl = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); on(m); } }).on('end', () => process.exit());
async function on(m) {
  if (m.type === 'control_request') { job++; log({ interrupt: true }); return end(); }
  const c = m.message.content, text = typeof c === 'string' ? c : c.at(-1).text, me = ++job, p = /^(?:Goal|The person says): (\\[".*"\\])$/m.exec(text);
  log({ got: text }); busy = true;
  if (p) plan = JSON.parse(p[1]);
  for (const line of (plan.shift() || 'done nothing left to do').split('\\n')) {
    const w = /^~(\\d+) (.*)$/.exec(line); if (w) await wait(+w[1]);
    if (me !== job) return;
    out({ type: 'stream_event', event: { delta: { type: 'text_delta', text: (w ? w[2] : line) + '\\n' } } });
  }
  end();
}
`, { mode: 0o755 });
      const env = { ...process.env, HOME: home, USERPROFILE: home, APP_PORT: port, TV_DEV_PORT: port, PATH: bin + path.delimiter + process.env.PATH, TV_PILOT_LOG: path.join(home, 'claude.log') };
      fs.mkdirSync(path.join(home, '.terminalvibe')); fs.writeFileSync(path.join(home, '.terminalvibe', 'mobile.json'), '{"enabled":false}');
      for (const k of Object.keys(env)) if (/^TERMINALVIBE_|^(ELECTRON_RUN_AS_NODE|CLAUDE_CONFIG_DIR)$/.test(k)) delete env[k]; // run from inside TerminalVibe, it must not touch that one
      env.TV_FAKE_CLAUDE = path.join(bin, 'claude');
      const server = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'dev-server.js')], { stdio: ['ignore', 'pipe', 'inherit'], env });
      server.stdout.once('data', () => {
        const args = [require('electron'), __filename, '--no-sandbox'];
        if (process.platform === 'linux' && has('xvfb-run')) { delete env.WAYLAND_DISPLAY; args.unshift('xvfb-run', '-a', '-s', '-screen 0 1600x1000x24'); args.push('--ozone-platform=x11'); }
        const r = cp.spawnSync(args[0], args.slice(1), { stdio: 'inherit', env });
        server.kill();
        try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
        process.exit(r.status ?? 1);
      });
    });
  });
  return;
}
const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain, webContents } = require('electron');
const { parseLine, diffLines } = require('../electron/browser-pilot');
require('../electron/main.js');
setTimeout(() => { console.error('FAIL: timed out'); app.exit(1); }, 120000);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms = 15000) {
  for (const end = Date.now() + ms; ;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('Never happened: ' + what);
    await sleep(15);
  }
}
const results = [];
async function check(name, fn) {
  if (process.env.TV_TEST_ONLY && !new RegExp(process.env.TV_TEST_ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log('  ok   ' + name); }
  catch (e) { results.push(false); console.log('  FAIL ' + name + ': ' + String(e.message).split('\n').slice(0, 12).join(' ')); }
}
// A shop that draws its whole list again after every click, a dropdown made by hand, and links of both kinds.
const SHOP = `<title>Shop</title><style>body{font:14px sans-serif}.row{cursor:pointer}</style><input placeholder="Search"><div id="l"></div><p id="n">0 in cart</p>
<div id="dd" role="combobox" aria-label="City" tabindex="0">Choose</div><div id="opts" role="listbox"></div><a href="/other" target="_blank">Terms</a> <a href="/other">Imprint</a><button onclick="this.after(' More text')">More</button>
<script>let cart = []; const draw = () => { l.innerHTML = ['Oslo', 'Bergen', 'Turku'].map(x => '<div class="row"><b>Lamp ' + x + '</b> <button aria-label="Add ' + x + '">+</button></div>').join('');
l.querySelectorAll('button').forEach((b, i) => b.onclick = () => { cart.push(i); n.textContent = cart.length + ' in cart'; draw(); }); }; draw();
dd.onclick = () => setTimeout(() => { opts.innerHTML = ['Rabat', 'Agadir', 'Tanger', 'Oujda', 'Fes'].map(x => (location.search.endsWith('0') ? '<div>' : '<div role="option">') + x + '</div>').join(''); opts.onclick = e => { dd.textContent = e.target.textContent; opts.innerHTML = ''; }; }, 150);</script>`;

app.whenReady().then(async () => {
  await check('action lines', () => {
    assert.deepEqual(parseLine('click c5'), { step: { action: 'click', target: { ref: 'c5' } } });
    assert.deepEqual(parseLine('- click "Save"'), { step: { action: 'click', target: { text: 'Save' } } });
    assert.deepEqual(parseLine('type c1 "a \\"b\\"\\nc" enter'), { step: { action: 'type', text: 'a "b"\nc', target: { ref: 'c1' }, submit: true } });
    assert.deepEqual(parseLine('type "Name" "Ada"'), { step: { action: 'type', text: 'Ada', target: { label: 'Name' } } });
    assert.deepEqual(parseLine('type "Ada"'), { step: { action: 'type', text: 'Ada' } });
    assert.deepEqual(parseLine('press Tab x3'), { step: { action: 'press', key: 'Tab', repeat: 3 } });
    assert.deepEqual(parseLine('select c2 "Fes"'), { step: { action: 'select', target: { ref: 'c2' }, label: 'Fes' } });
    assert.deepEqual(parseLine('uncheck [c2]'), { step: { action: 'check', target: { ref: 'c2' }, checked: false } });
    assert.deepEqual(parseLine('scroll until "Idrissi hiking"'), { until: 'Idrissi hiking' });
    assert.deepEqual(parseLine('drag c1 to "Done"'), { step: { action: 'drag', target: { ref: 'c1' }, to: { text: 'Done' } } });
    assert.deepEqual(parseLine('click 420,310', { scale: 0.5 }), { step: { action: 'click', target: { x: 840, y: 620 } } });
    assert.deepEqual(parseLine('go example.com'), { go: 'https://example.com/' });
    assert.deepEqual(parseLine('go localhost:3000/a'), { go: 'http://localhost:3000/a' });
    assert.deepEqual(parseLine('done "Fix login" is done'), { done: '"Fix login" is done' });
    assert.ok(parseLine('I will click the button').error); assert.ok(parseLine('click the button').error); assert.equal(parseLine('  '), null);
  });
  await check('what changed', () => {
    assert.equal(diffLines('a\nb', 'a\nb').changed, 0);
    const one = diffLines('a\nb\nc', 'a\nx\nc').text.split('\n');
    assert.ok(one[0] === '  after: a' && one.includes('+ x') && one.includes('- b') && one.length === 3, one.join('|'));
    const moved = diffLines('To do\ncard\nDone', 'To do\nDone\ncard'); // the same lines in another order are a change
    assert.ok(moved.changed >= 2 && /\+ card/.test(moved.text) && /- card/.test(moved.text), moved.text);
  });
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url.startsWith('/shop') ? SHOP : '<title>Other</title><h1>Other page</h1>'); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const base = `http://localhost:${site.address().port}`;
  const win = await until('main window', () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes(':' + process.env.TV_DEV_PORT)));
  const ev = code => win.webContents.executeJavaScript(code);
  await until('boot', () => ev(`!!document.querySelector('.term-slot .xterm') && /hide|gone/.test(document.getElementById('splash')?.className || 'gone')`));
  let seq = 0;
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = 'pilot-test-' + ++seq;
    const on = (_e, msg) => { if (msg.id !== id) return; ipcMain.off('agent:result', on); msg.error ? reject(new Error(msg.error)) : resolve(msg.result); };
    ipcMain.on('agent:result', on);
    win.webContents.send('agent:request', { id, method, params });
  });
  const before = await request('list', {});
  const pane = (await request('launch', { workspaceId: before.activeWorkspaceId, placement: { mode: 'split', split: 'row' }, layout: { type: 'browser', name: 'Page', url: base + '/shop' } })).launches[0].id;
  const guest = await until('guest page', () => webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL().startsWith(base) && !w.isLoading()));
  const page = code => guest.executeJavaScript(code), J = JSON.stringify;
  const log = () => { try { return fs.readFileSync(process.env.TV_PILOT_LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  const got = () => log().filter(l => l.got).map(l => l.got);
  const fresh = async () => { await guest.loadURL(base + '/shop?' + ++seq); };
  const pilot = (op, answers) => ev(`electronAPI.browserPilot(${J(op)}, { paneId: ${J(pane)} }, ${J(Array.isArray(answers) ? J(answers) : answers || '')})`);
  // id(name): the ref the page was shown with, taken from what the "model" got.
  const outline = () => request('read', { paneId: pane, browser: true, outline: true, noText: true, maxChars: 9000 }).then(r => r.outline);
  const id = async name => { const o = await outline(), m = new RegExp(`\\[([cl]\\d+)[^\\]]*${name}`).exec(o); assert.ok(m, `${name} is not in:\n${o}`); return m[1]; };

  await check('a whole plan in one answer, on a list that is drawn again each time', async () => {
    await fresh(); const [a, b, s] = [await id('Add Oslo'), await id('Add Turku'), await id('Search')];
    const r = await pilot('say', [`type ${s} "lamp"\nclick ${a}\nclick ${b}\nclick ${a}`, 'done Added three\n- Oslo\n- Turku']);
    assert.deepEqual([r.ok, r.report], [true, 'Added three\n- Oslo\n- Turku']);
    assert.deepEqual(await page('[cart.join(), document.querySelector("input").value]'), ['0,2,0', 'lamp']);
    assert.match(got().at(-1), /3 in cart/);
  });
  await check('it acts while the model is still writing', async () => {
    await fresh(); const a = await id('Add Oslo');
    const run = pilot('say', [`click ${a}\n~900 click ${a}`, 'done ok']);
    await until('the first click', () => page('cart.length === 1'), 700);
    assert.equal((await run).ok, true); assert.equal(await page('cart.length'), 2);
  });
  await check('a line that fails stops the rest, and the model hears why', async () => {
    await fresh(); const a = await id('Add Oslo');
    await pilot('say', [`click ${a}\nclick c999\nclick ${a}`, 'done ok']);
    assert.equal(await page('cart.length'), 1); assert.match(got().at(-1), /^FAILED click c999: .*\nThe lines after it did not run\./);
  });
  await check('a dropdown the site made itself', async () => {
    for (const options of [1, 0]) { // with and without a role: never the middle of the list box
      await guest.loadURL(base + '/shop?' + options);
      const r = await pilot('say', [`select ${await id('City')} "Fes"`, 'done ok']);
      assert.equal(r.ok, true); assert.equal(await page('dd.textContent'), 'Fes'); assert.doesNotMatch(got().at(-1), /FAILED/);
      await pilot('say', [`click ${await id('City')}\nclick "gad"`, 'done ok']); assert.equal(await page('dd.textContent'), 'Agadir');
    }
  });
  await check('a link to a new window stays in sight', async () => {
    await fresh(); const windows = BrowserWindow.getAllWindows().length;
    await pilot('say', [`click ${await id('Terms')}`, 'back', 'done ok']);
    assert.match(got().at(-2), /Other page/); assert.match(got().at(-1), /Lamp Oslo/);
    assert.equal(BrowserWindow.getAllWindows().length, windows);
  });
  await check('back does not leave a page that changed in place', async () => {
    await fresh(); await pilot('say', [`click ${await id('More')}\nback`, 'done ok']);
    assert.match(got().at(-1), /back was left out/); assert.match(guest.getURL(), /\/shop/);
  });
  await check('told something else while it works, it changes course', async () => {
    await fresh(); const [a, b] = [await id('Add Oslo'), await id('Add Turku')], n = got().length;
    const run = pilot('say', [`click ${a}\n~4000 click ${a}`, 'done wrong']);
    await until('the first click', () => page('cart.length === 1'));
    const t0 = Date.now(); assert.equal((await pilot('say', [`click ${b}`, 'done steered'])).steered, true);
    assert.equal((await run).report, 'steered'); assert.ok(Date.now() - t0 < 2500, 'slow to change course');
    assert.equal(await page('cart.join()'), '0,2'); assert.match(got()[n + 1], /^The person says: /);
  });
  await check('stop stops it at once, and it stays warm for the next one', async () => {
    await fresh(); const a = await id('Add Oslo'), run = pilot('say', [`click ${a}\n~4000 click ${a}`, 'done wrong']);
    await until('the first click', () => page('cart.length === 1'));
    const t0 = Date.now(); await pilot('stop');
    assert.equal((await run).stopped, true); assert.ok(Date.now() - t0 < 1000, 'slow to stop');
    assert.equal((await pilot('say', ['done still here'])).report, 'still here');
    assert.equal(log().filter(l => l.start).length, 1, 'the process was started again');
  });
  await check('a session that was closed remembers what was said', async () => {
    const starts = log().filter(l => l.start).length;
    await pilot('close'); // and starts over
    await pilot('say', ['done first']); assert.equal(log().filter(l => l.start).length, starts + 1); assert.doesNotMatch(got().at(-1), /Earlier in this session/);
  });

  // ── The command bar ──
  const bar = '.pilot-bar:not([hidden])', key = (code, modifiers = []) => { for (const type of code === 'Return' ? ['keyDown', 'char', 'keyUp'] : ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: code, modifiers }); };
  const says = () => ev(`document.querySelector('${bar} .pilot-says')?.textContent`);
  await check('Ctrl+Space opens the bar on a browser tab, and Enter sends', async () => {
    await fresh(); const a = await id('Add Oslo');
    await ev(`{ const t = document.querySelector('.browser-toolbar'), r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.x + 3, clientY: r.y + 3 })); }`);
    await until('the page is the active tab', async () => (await request('list', {})).activePaneId === pane, 3000);
    await sleep(300); // keys right behind the agent's own are taken for its own
    win.focus(); guest.focus(); guest.sendInputEvent({ type: 'keyDown', keyCode: 'Space', modifiers: ['control'] }); // the focus is in the page
    await until('the bar', () => ev(`document.activeElement?.matches('${bar} input')`), 3000);
    await win.webContents.insertText(J([`click ${a}\n~1500 done Added one`])); key('Return');
    await until('what it is doing', async () => /Clicking Add Oslo/.test(await says()), 3000);
    assert.equal(await ev(`document.querySelector('${bar} .pilot-send').getAttribute('aria-label')`), 'Stop');
    await until('the answer', async () => await says() === 'Added one', 5000);
    assert.deepEqual(await ev(`[document.querySelector('${bar} .pilot-says').dataset.kind, document.querySelector('${bar}').classList.contains('working'), document.querySelector('${bar} input').value]`), ['ok', false, '']);
  });
  await check('Escape stops it, and closes the bar when nothing runs', async () => {
    await ev(`document.querySelector('${bar} input').focus()`); const a = await id('Add Oslo');
    await win.webContents.insertText(J([`click ${a}\n~5000 done wrong`])); key('Return');
    await until('work', () => ev(`document.querySelector('.pilot-bar').classList.contains('working')`));
    key('Escape'); await until('stopped', async () => await says() === 'Stopped', 2000);
    key('Escape'); await until('closed', () => ev(`!document.querySelector('${bar}')`), 1000);
  });
  await check('after Take control, asking hands the page back', async () => {
    await fresh(); const a = await id('Add Oslo');
    const run = pilot('say', [`click ${a}\n~600 click ${a}`, 'done wrong']);
    await until('the first click', () => page('cart.length === 1'));
    await ev(`document.querySelector('.tv-take-btn').click()`);
    const r = await run; assert.deepEqual([r.ok, r.takeover], [false, true]); assert.equal(await page('cart.length'), 1);
    await ev(`document.querySelector('.browser-ask').click()`);
    await win.webContents.insertText(J([`click ${a}`, 'done again'])); key('Return');
    await until('the answer', async () => await says() === 'again', 5000); assert.equal(await page('cart.length'), 2);
  });
  await check('beside a chat: the bar drives the panel page, and delegate_task browser:true does too', async () => {
    const chats = async () => (await request('list', {})).workspaces.flatMap(w => w.panes).filter(p => p.name === 'Chat');
    await ev(`[...document.querySelectorAll('.tg-dropdown-item')].find(x => x.textContent.trim() === 'New chat').click()`);
    const chat = (await until('a chat', async () => (await chats())[0])).id;
    await request('navigate', { paneId: chat, url: base + '/shop?chat', wait: 'load' });
    const panel = await until('the panel page', () => webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL().endsWith('/shop?chat')));
    const o = (await request('read', { paneId: chat, browser: true, outline: true, noText: true, maxChars: 9000 })).outline, a = /\[(c\d+)[^\]]*Add Oslo/.exec(o)[1];
    await until('its spark button', () => ev(`{ const b = [...document.querySelectorAll('[data-web="ask"]')].find(b => b.offsetWidth); b?.click(); !!b; }`), 3000);
    await until('the bar', () => ev(`document.activeElement?.matches('.cfp-page ${bar} input')`), 2000);
    await win.webContents.insertText(J([`click ${a}`, 'done panel'])); key('Return');
    await until('the answer', async () => await ev(`document.querySelector('.cfp-page ${bar} .pilot-says')?.textContent`) === 'panel', 5000);
    assert.equal(await panel.executeJavaScript('cart.length'), 1);
    // The agent of this chat hands a browser job over, through the app's MCP server.
    const control = path.join(process.env.HOME, '.terminalvibe', 'control');
    const mcp = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'delegate-mcp.js')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TERMINALVIBE_PANE_ID: chat, TERMINALVIBE_DELEGATE_LAUNCH: J({ claude: { file: process.env.TV_FAKE_CLAUDE } }), TERMINALVIBE_CONTROL_FILE: path.join(control, fs.readdirSync(control).find(f => /^instance-\d+\.json$/.test(f))) }, stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      const reply = new Promise(res => { let b = ''; mcp.stdout.on('data', d => { b += d; const l = b.split('\n').find(x => /"id":7/.test(x) && b.includes(x + '\n')); if (l) res(JSON.parse(l)); }); });
      mcp.stdin.write(J({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'delegate_task', arguments: { harness: 'claude', browser: true, description: 'Buy a lamp', prompt: J([`click ${a}\nclick ${a}`, 'done bought two']) } } }) + '\n');
      const r = await Promise.race([reply, sleep(15000).then(() => { throw new Error('delegate_task gave no answer'); })]);
      assert.match(J(r), /bought two/); assert.equal(await panel.executeJavaScript('cart.length'), 3);
    } finally { mcp.kill(); }
  });
  if (process.env.TV_SHOTS) { // pictures of the bar: open, working, answered, narrow
    const shot = async n => { await sleep(400); fs.writeFileSync(path.join(process.env.TV_SHOTS, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
    await fresh(); await ev(`document.querySelector('.browser-ask').click()`); await shot('open');
    const a = await id('Add Oslo'); await ev(`document.querySelector('${bar} input').focus()`);
    await win.webContents.insertText(J([`click ${a}\n~2500 done Bergen is the cheapest lamp at $31. It is in your cart.`])); key('Return');
    await sleep(700); await ev(`document.querySelector('${bar} .pilot-asked').textContent = 'Add the cheapest lamp to my cart'`); await shot('working');
    await until('answered', async () => /Bergen/.test(await says())); await shot('answered');
    win.setSize(620, 700); await sleep(500); await shot('narrow'); win.setSize(1400, 900);
    key('M', ['control', 'shift']); await sleep(400); await shot('wide');
    await ev(`for (const [k, v] of Object.entries({ bg: '#fff', fg: '#1c1f26', border: '#d5d8de', 'ui-line': '#e6e8ec', 'ui-hover': '#eef0f3', 'dim-text': '#7b818c', 'muted-text': '#5c626d', 'ui-sidebar': '#f6f7f9' })) { document.documentElement.style.setProperty('--' + k, v); document.body.style.setProperty('--' + k, v); }`); await shot('light');
  }
  site.close(); site.closeAllConnections();
  const bad = results.filter(r => !r).length;
  console.log(bad ? `FAIL ${bad} of ${results.length}` : `ok ${results.length} checks`);
  app.exit(bad ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
