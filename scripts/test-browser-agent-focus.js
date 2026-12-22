// An agent's clicks in a browser pane must not disturb the rest of the app: the user keeps typing where they
// are, menus stay open, the active tab doesn't change. Boots the real app (own HOME, port and, on Linux, its own
// display) and sends real `act` requests. With xdotool, the typing is real key presses.
// And switching tabs meanwhile leaves one tab in focus, never two. TV_TEST_ONLY=<regex> runs only matching checks.
'use strict';
const path = require('path'), cp = require('child_process'), fs = require('fs'), http = require('http');
const has = bin => cp.spawnSync('which', [bin]).status === 0;
if (!process.versions.electron) {
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tv-agent-focus-'));
  const probe = http.createServer().listen(0, '127.0.0.1', () => {
    const port = String(probe.address().port);
    probe.close(() => {
      const env = { ...process.env, HOME: home, USERPROFILE: home, APP_PORT: port, TV_DEV_PORT: port };
      fs.mkdirSync(path.join(home, '.terminalvibe')); fs.writeFileSync(path.join(home, '.terminalvibe', 'mobile.json'), '{"enabled":false}');
      delete env.ELECTRON_RUN_AS_NODE;
      const server = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'dev-server.js')], { stdio: ['ignore', 'pipe', 'inherit'], env });
      server.stdout.once('data', () => {
        const args = [require('electron'), __filename, '--no-sandbox'];
        if (process.platform === 'linux' && has('xvfb-run')) { delete env.WAYLAND_DISPLAY; args.unshift('xvfb-run', '-a', '-s', '-screen 0 1600x1000x24'); args.push('--ozone-platform=x11'); }
        const r = cp.spawnSync(args[0], args.slice(1), { stdio: 'inherit', env });
        server.kill();
        // Shells of the closed app may still be writing here; leftovers in /tmp are not a test failure.
        try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
        process.exit(r.status ?? 1);
      });
    });
  });
  return;
}
const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain, webContents } = require('electron');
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
  catch (e) { results.push(false); console.log('  FAIL ' + name + ': ' + String(e.message).split('\n').slice(0, 6).join(' ')); }
}
// A database page that behaves like Notion's: a selected cell has no focus and opens on the first key, the popover and
// the menu come late and slide in, and the menu item is new each time.
const DB = `<title>DB</title><style>body{font:14px sans-serif}td{border:1px solid #999;width:150px;height:28px}.sel{outline:2px solid blue}.pop{position:fixed;left:10px;background:#fff;border:1px solid #333;padding:8px;animation:in .15s}@keyframes in{from{transform:translateY(90px)}}</style>
<h3>Books</h3><button id="view">Add a view</button><table id="tb"></table><button id="add">New page</button><div id="gal"></div><script>
let sel = null, ed = null; const later = (ms, f) => setTimeout(f, ms);
const close = () => { if (ed) { const v = ed.textContent, c = ed.parentNode; ed = null; c.textContent = v; } };
const pick = c => { close(); sel?.classList.remove('sel'); sel = c; c?.classList.add('sel'); };
const edit = first => { const c = sel; later(60, () => { c.innerHTML = '<div contenteditable="true" role="textbox"></div>'; ed = c.firstChild; ed.textContent = first; ed.focus(); getSelection().collapse(ed, ed.childNodes.length); }); };
const pop = html => { document.querySelector('.pop')?.remove(); const p = document.createElement('div'); p.className = 'pop'; p.style.top = '60px'; p.innerHTML = html; document.body.append(p); return p; };
addEventListener('keydown', e => { if (e.key === 'Escape') { document.querySelector('.pop')?.remove(); pick(null); }
  else if (e.key === 'Tab' && sel) { e.preventDefault(); pick(sel.nextElementSibling); }
  else if (sel && !ed && e.key.length === 1) { e.preventDefault(); edit(e.key); } });
add.onclick = () => later(200, () => { const r = tb.insertRow(); for (let i = 0; i < 4; i++) r.insertCell(); pick(r.cells[0]); edit(''); r.cells[3].setAttribute('role', 'button'); r.cells[3].setAttribute('aria-label', 'Cover ' + tb.rows.length);
  r.cells[3].onclick = () => { pick(null); later(250, () => { const p = pop('<button>Upload</button> <button>Link</button>'); p.lastChild.onclick = () => later(150, () => { p.innerHTML = '<input type="url" aria-label="Paste URL"> <button>Create link</button>'; p.lastChild.onclick = () => { r.cells[3].textContent = p.firstChild.value; p.remove(); }; }); }); }; });
view.onclick = () => later(300, () => { pop('<div role="menuitem">Board</div><div role="menuitem">Gallery</div>').onclick = e => later(400, () => { gal.innerHTML = '<h4>' + e.target.textContent + ' view</h4>'; document.querySelector('.pop').remove(); }); });
</script>`;
// A card form in a frame from another site, like every payment page has.
const PAY = port => `<title>Pay</title><h3>Invoice</h3><iframe src="http://127.0.0.1:${port}/card" style="width:180px;height:150px"></iframe>`;
const CARD = '<input aria-label="Card" style="width:120px"><input aria-label="CVC" style="width:120px"><input type="password" aria-label="PIN" style="width:120px"><button onclick="document.title = 1; paid.textContent = document.querySelector(`input`).value + `/` + document.querySelectorAll(`input`)[1].value">Pay</button><p id="paid"></p>';
app.whenReady().then(async () => {
  const page = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url === '/db' ? DB : q.url === '/pay' ? PAY(page.address().port) : q.url === '/card' ? CARD : '<title>Page</title><button onclick="out.textContent = ++n">Press</button><output id="out"></output><input aria-label="Field"><script>n=0</script>'); });
  await new Promise(r => page.listen(0, '127.0.0.1', r));
  const win = await until('main window', () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes(':' + process.env.TV_DEV_PORT)));
  const ev = code => win.webContents.executeJavaScript(code);
  await until('boot', () => ev(`!!document.querySelector('.term-slot .xterm') && /hide|gone/.test(document.getElementById('splash')?.className || 'gone')`));
  let seq = 0;
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = 'focus-test-' + ++seq;
    const on = (_e, msg) => { if (msg.id !== id) return; ipcMain.off('agent:result', on); msg.error ? reject(new Error(msg.error)) : resolve(msg.result); };
    ipcMain.on('agent:result', on);
    win.webContents.send('agent:request', { id, method, params });
  });
  const before = await request('list', {});
  await request('launch', { workspaceId: before.activeWorkspaceId, placement: { mode: 'split', split: 'row' }, layout: { type: 'browser', name: 'Page', url: `http://localhost:${page.address().port}/` } });
  const guest = await until('guest page', () => webContents.getAllWebContents().find(w => w.getType() === 'webview' && /localhost/.test(w.getURL()) && !w.isLoading()));
  const pane = (await request('list', {})).workspaces.flatMap(w => w.panes).find(p => p.type === 'browser').id;
  const act = async p => { const r = await request('act', { paneId: pane, ...p }); assert.notEqual(r.acted ?? r.ok, false, JSON.stringify(r)); return r; };
  const press = extra => act({ action: 'click', target: { text: 'Press' }, ...extra });
  const presses = () => guest.executeJavaScript('n');
  await ev(`document.body.insertAdjacentHTML('beforeend', '<textarea id="fx" style="position:fixed;left:0;bottom:0;z-index:99999"></textarea>'); window.seen = [];
    window.addEventListener('blur', () => seen.push('window blur')); document.addEventListener('mousedown', () => seen.push('mousedown'));
    for (const t of ['blur', 'focus']) fx.addEventListener(t, () => seen.push('field ' + t)); 0`);
  const enter = async () => {
    win.focus(); win.webContents.focus();
    await ev(`document.activeElement?.blur(); fx.focus(); 0`);
    await until('the field has focus', () => ev(`document.hasFocus() && document.activeElement === fx`));
    await ev('seen.length = 0');
  };
  const state = () => ev(`({ focus: document.hasFocus(), at: document.activeElement.id || document.activeElement.tagName, seen: [...seen] })`);
  const openMenu = async () => {
    await ev(`(() => { const t = document.querySelector('.term-slot').closest('[id^=group-]').querySelector('[draggable]'); const r = t.getBoundingClientRect();
      t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5 })); })()`);
    assert(await ev(`document.getElementById('ctx').classList.contains('open')`), 'the menu did not open');
  };
  const menuOpen = () => ev(`document.getElementById('ctx').classList.contains('open')`);
  // Focus events trail the act's reply, so "nothing happened" needs a moment in which it could have.
  const quiet = () => sleep(350);
  await press(); // the workflow starts: the page is locked

  await check('a click leaves the focused field alone', async () => {
    await enter(); const n = await presses();
    await press(); await quiet();
    assert.equal(await presses(), n + 1);
    assert.deepEqual(await state(), { focus: true, at: 'fx', seen: [] });
  });
  await check('the page stays focused for the agent while the user is in the app', async () => {
    const onPage = `document.hasFocus() && document.activeElement.matches('input') && document.querySelector('input').matches(':focus')`;
    for (const reload of [false, true]) { // a navigation must not lose it
      if (reload) await request('navigate', { paneId: pane, url: `http://localhost:${page.address().port}/?again`, wait: 'load' });
      await enter();
      await act({ action: 'click', target: { label: 'Field' } });
      await guest.executeJavaScript(`window.lost = []; addEventListener('blur', () => lost.push('window')); document.querySelector('input').addEventListener('blur', () => lost.push('field')); 0`);
      await act({ action: 'click', target: { label: 'Field' } }); await quiet();
      assert.deepEqual([await guest.executeJavaScript(onPage), await guest.executeJavaScript('lost')], [true, []], 'the page lost focus, reload: ' + reload);
      assert.deepEqual(await state(), { focus: true, at: 'fx', seen: [] });
    }
    await press({ finish: true });
    await until('the page is unfocused once the agent is done', () => guest.executeJavaScript('!document.hasFocus()'), 2000);
    await press();
  });
  await check('a right-click menu stays open', async () => {
    await enter(); await openMenu(); await ev('seen.length = 0');
    await press(); await press(); await quiet();
    assert(await menuOpen(), 'the menu closed');
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  });
  await check('the active tab does not change', async () => {
    const active = async () => (await request('list', {})).activePaneId;
    await ev(`document.querySelector('.term-slot').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    const inTerminal = () => ev(`document.hasFocus() && document.activeElement.matches('.xterm-helper-textarea')`);
    await until('the terminal has focus', inTerminal);
    const was = await active(); assert.notEqual(was, pane);
    await press(); await quiet();
    assert.equal(await active(), was); assert(await inTerminal(), 'the terminal lost focus');
  });
  await check('with nothing focused, the app keeps the keyboard', async () => {
    await enter(); await ev('fx.blur()');
    await until('the app hears about the blur', async () => (await state()).seen.includes('field blur'), 1000); // delayed, never lost
    await press(); await quiet();
    const s = await state(); assert.deepEqual([s.focus, s.at], [true, 'BODY']);
  });
  await check('paste reaches the page and gives focus back', async () => {
    await enter();
    await act({ action: 'click', target: { label: 'Field' } });
    await act({ action: 'paste', target: { label: 'Field' }, text: 'pasted' });
    await until('pasted text', () => guest.executeJavaScript(`document.querySelector('input').value.includes('pasted')`), 2000);
    await quiet();
    assert.deepEqual(await state(), { focus: true, at: 'fx', seen: [] });
  });
  if (process.platform === 'linux' && has('xdotool')) {
    const xdo = (...a) => new Promise((res, rej) => cp.execFile('xdotool', a, (e, out) => e ? rej(e) : res(out.trim())));
    await xdo('windowfocus', '--sync', (await xdo('search', '--onlyvisible', '--pid', String(process.pid))).split('\n').pop());
    const typeWhileClicking = async text => {
      const n = await presses();
      let typed = false, clicks = 0;
      const typing = xdo('type', '--delay', '40', text).then(() => { typed = true; });
      while (!typed) { await press(); clicks++; await sleep(150); } // quicker than any agent keeps up
      await typing; await quiet();
      assert.equal(await presses(), n + clicks);
      assert.equal(await guest.executeJavaScript(`document.querySelector('input').value`), 'pasted', 'keys leaked into the page');
    };
    await check('typing in a field while the agent clicks', async () => {
      await enter();
      const text = 'the quick brown fox jumps over the lazy dog\n'.repeat(4);
      await typeWhileClicking(text);
      assert.equal(await ev('fx.value'), text);
    });
    await check('typing in a terminal while the agent clicks', async () => {
      await ev(`document.querySelector('.term-slot .xterm-helper-textarea').focus()`);
      const text = '# the quick brown fox jumps over the lazy dog, twice: the quick brown fox jumps over the lazy dog';
      await typeWhileClicking(text);
      const term = (await request('list', {})).workspaces.flatMap(w => w.panes).find(p => p.type === 'terminal').id;
      const shown = (await request('read', { paneId: term })).text.replace(/\s/g, ''); // lines wrap
      assert(shown.includes(text.replace(/\s/g, '')), shown.slice(-200));
    });
  }
  await check('leaving the window still closes the menu, and the agent does not pull it back', async () => {
    await enter(); await openMenu();
    const other = new BrowserWindow({ width: 200, height: 200 }); other.focus();
    await until('the other window is focused', () => other.isFocused());
    await until('the menu closes', async () => !(await menuOpen()), 2000);
    const n = await presses(); await press(); await quiet();
    assert.equal(await presses(), n + 1); assert(other.isFocused(), 'the app took the focus from another window');
    other.destroy();
  });
  await check('the last click of a workflow is covered too', async () => {
    await enter(); await press({ finish: true }); await quiet();
    assert.deepEqual(await state(), { focus: true, at: 'fx', seen: [] });
  });
  await check('"Unlock to interact" still lets the page take focus', async () => {
    await press(); await enter();
    await ev(`document.querySelector('.browser-slot .tv-unlock-btn, .tv-agent-host .tv-unlock-btn').click()`);
    await quiet(); assert.equal((await state()).at, 'WEBVIEW');
    await press({ finish: true }); // locked again for the next checks
  });

  win.setSize(1560, 960);
  // ── Tabs ── group 1 holds the terminal and a second agent page as tabs, group 2 the first page.
  const panes = async () => (await request('list', {})).workspaces.flatMap(w => w.panes);
  const term = (await panes()).find(p => p.type === 'terminal').id;
  const openTab = async (name, anchorPaneId = term) => {
    await request('launch', { anchorPaneId, placement: { mode: 'tab' }, layout: { type: 'browser', name, url: `http://localhost:${page.address().port}/?${name}` } });
    const id = (await panes()).find(p => p.name === name).id;
    await pick(id); // a tab loads when it is first shown
    await until(name + ' loaded', () => webContents.getAllWebContents().some(w => w.getURL().endsWith('?' + name) && !w.isLoading()));
    return id;
  };
  const clickAt = async sel => { // a real mouse click, so focus moves as it does for the user
    const p = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect(), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
      const hit = document.elementFromPoint(x, y); return { x, y, blockedBy: el.contains(hit) ? '' : (hit ? hit.tagName + '.' + hit.className : 'nothing there') + ' at ' + [x, y, r.width, innerWidth] + ' maximized: ' + !!document.querySelector('.term-group.maximized') }; })()`);
    assert(!p.blockedBy, sel + ' is covered by ' + p.blockedBy);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await ev('0');
  };
  let picked = { id: '', at: 0 };
  const pick = async id => {
    if (picked.id === id) await sleep(Math.max(0, 500 - (Date.now() - picked.at))); // twice quickly is a double-click: maximize
    await clickAt(`.tg-tab[data-termid="${id}"] .tg-tab-name`);
    picked = { id, at: Date.now() };
  };
  // Everything that can look or act focused has to name the same tab.
  const focusView = () => ev(`(() => {
    const ids = sel => [...document.querySelectorAll(sel)].map(el => (el.dataset.termid || el.id).replace(/^slot-/, ''));
    const at = document.activeElement.closest('.term-slot');
    return { tabs: [...document.querySelectorAll('.term-group')].map(g => ({
        active: [...g.querySelectorAll('.tg-tab.active')].map(t => t.dataset.termid),
        shown: [...g.querySelectorAll('.term-group-body > .term-slot')].filter(el => el.style.display !== 'none').map(el => el.id.replace(/^slot-/, '')) })),
      focused: ids('.term-slot.focused'), rings: document.querySelectorAll('.browser-slot.focused').length, groups: document.querySelectorAll('.focused-group').length,
      groupOf: document.querySelector('.focused-group .tg-tab.active')?.dataset.termid, keyboard: at ? at.id.replace(/^slot-/, '') : null };
  })()`);
  const onlyFocused = async (id, kind) => {
    const v = await focusView(), short = JSON.stringify(v).replace(/([0-9a-f]{4})[0-9a-f]{4}-[0-9a-f-]{27}/g, '$1') + ' wanted ' + id.slice(0, 4);
    for (const g of v.tabs) assert(g.active.length === 1 && g.shown.length === 1 && g.active[0] === g.shown[0], 'a tab bar shows more than one tab: ' + short);
    assert(v.focused.length === 1 && v.focused[0] === id && v.groups === 1 && v.groupOf === id, 'the focused pane is not the picked one: ' + short);
    assert.equal(v.rings, kind === 'browser' ? 1 : 0, 'browser rings: ' + short);
    assert((v.keyboard ?? id) === id && (kind === 'browser' || v.keyboard === id), 'the keyboard is in another pane: ' + short);
    assert.equal((await request('list', {})).activePaneId, id, 'active pane: ' + short);
  };
  const whileClicking = async (paneId, fn) => {
    let on = true;
    const loop = (async () => { while (on) { await act({ paneId, action: 'click', target: { text: 'Press' } }); await sleep(40); } })();
    try { await fn(); } finally { on = false; await loop; }
    await quiet();
  };
  const second = await openTab('Second');

  await check('switching tabs while the agent clicks in one of them', async () => {
    await whileClicking(second, async () => { for (const id of [second, term, second, term, second, term]) { await pick(id); await sleep(130); } });
    await onlyFocused(term);
    await whileClicking(second, async () => { for (const id of [second, term, second]) { await pick(id); await sleep(130); } });
    await onlyFocused(second, 'browser');
  });
  await check('switching panes while the agent clicks', async () => {
    await whileClicking(pane, async () => { for (const id of [term, pane, term, pane, term]) { await pick(id); await sleep(130); } });
    await onlyFocused(term);
    await whileClicking(pane, async () => { await pick(pane); await sleep(300); });
    await onlyFocused(pane, 'browser');
  });
  await check('an unlocked page in the background does not take over', async () => {
    await pick(second); await press({ paneId: second }); await quiet();
    await ev(`[...document.querySelectorAll('.browser-slot')].find(b => b.checkVisibility({ visibilityProperty: true }) && b.classList.contains('focused')).querySelector('.tv-unlock-btn').click()`);
    await pick(term); await quiet(); await onlyFocused(term);
    await whileClicking(second, () => sleep(400));
    await onlyFocused(term);
    await pick(second); await quiet(); await onlyFocused(second, 'browser');
    await pick(term); await quiet(); await onlyFocused(term);
    await press({ paneId: second, finish: true });
  });
  await check('a page that finishes loading after you left its tab stays in the background', async () => {
    await pick(second);
    const nav = request('navigate', { paneId: second, url: `http://localhost:${page.address().port}/?Second` });
    await pick(term); await nav; await quiet(); await onlyFocused(term);
    await request('launch', { anchorPaneId: term, placement: { mode: 'tab' }, layout: { type: 'browser', name: 'Third', url: `http://localhost:${page.address().port}/?Third` } });
    await pick((await panes()).find(p => p.name === 'Third').id); await pick(term); // left before its page is ready
    await until('Third loaded', () => webContents.getAllWebContents().some(w => w.getURL().endsWith('?Third') && !w.isLoading())); await quiet(); await onlyFocused(term);
  });
  await check('closing a tab in another pane leaves one focused pane', async () => {
    const extra = await openTab('Extra', pane);
    await pick(extra); await pick(term); await quiet(); await onlyFocused(term);
    await clickAt(`.tg-tab[data-termid="${extra}"] .tg-tab-close`);
    await until('the dialog opens', () => ev(`document.getElementById('close-confirm-overlay').open`));
    await ev(`document.getElementById('cc-close').click()`); // "Close browser tab?"
    await until('the tab is gone', async () => !(await panes()).some(p => p.id === extra)); await quiet();
    await onlyFocused(term);
  });
  await check('the right-panel tab you pick stays while the agent works in another', async () => {
    await pick(term);
    await ev(`[...document.querySelectorAll('.term-group')].find(g => g.querySelector('.tg-tab[data-termid="${term}"]')).querySelectorAll('.tg-dropdown-item, .tg-dropdown > *').forEach(i => { if (/New chat/.test(i.textContent)) i.click(); })`);
    const before = new Set([pane, term]), chat = (await until('a chat tab', async () => (await panes()).filter(p => p.type === 'terminal' && !before.has(p.id)))).at(-1).id;
    const url = n => `http://localhost:${page.address().port}/?${n}`;
    await request('navigate', { paneId: chat, url: url('PanelA'), wait: 'load' });
    await request('navigate', { paneId: chat, url: url('PanelB'), newTab: true, wait: 'load' });
    const tabs = (await panes()).find(p => p.id === chat).panelBrowser.tabs; assert.equal(tabs.length, 2, JSON.stringify(tabs));
    const shown = () => ev(`[...document.querySelectorAll('.cfp-page')].filter(p => !p.hidden).map(p => p.dataset.webTab)`);
    const clickA = () => act({ paneId: chat, tabId: tabs[0].tabId, action: 'click', target: { text: 'Press' } });
    await clickA(); assert.deepEqual(await shown(), [tabs[0].tabId], 'the agent shows the page it starts on');
    await ev(`[...document.querySelectorAll('.cfp-page')].find(p => p.dataset.webTab === '${tabs[1].tabId}')._tab.click()`);
    assert.deepEqual(await shown(), [tabs[1].tabId]);
    const guestA = webContents.getAllWebContents().find(w => w.getURL().endsWith('?PanelA')), n = await guestA.executeJavaScript('n');
    await clickA(); await clickA(); await quiet();
    assert.equal(await guestA.executeJavaScript('n'), n + 2, 'the clicks did not reach the background page');
    assert.deepEqual(await shown(), [tabs[1].tabId], 'the agent took the panel back');
  });
  // ── The lock: while the agent works, nothing the user does gets to the page ──
  const real = (type, at, extra = {}) => win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1, ...extra });
  const locked = () => ev(`(() => { const r = [...document.querySelectorAll('.browser-container, .browser-slot:not(.agent-ghost)')].filter(b => b.querySelector('.browser-toolbar') && b.checkVisibility({ visibilityProperty: true })).map(b => b.querySelector('.browser-agent-lock.is-blocking')?.getBoundingClientRect()).find(r => r?.width && r.height); return r && { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height * .7) }; })()`);
  const bar = sel => `[...document.querySelectorAll('.browser-toolbar')].find(b => b.checkVisibility({ visibilityProperty: true })).querySelector('${sel}')`;
  await check('a locked page gets no click, wheel, key, back or address from the user', async () => {
    await pick(pane); await press({ paneId: pane });
    await guest.executeJavaScript(`window.got = []; for (const t of ['pointerdown', 'mousedown', 'wheel', 'mousemove', 'keydown', 'contextmenu', 'drop']) addEventListener(t, () => got.push(t), true); 0`);
    const at = await locked(), url = guest.getURL(); assert(at, 'no cover over the page');
    for (const button of ['left', 'right', 'middle']) for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) real(type, at, { button });
    real('mouseWheel', at, { deltaX: 0, deltaY: -200 });
    real('mouseWheel', at, { deltaX: 0, deltaY: -200, modifiers: ['control'] });
    guest.focus(); for (const type of ['keyDown', 'char', 'keyUp']) guest.sendInputEvent({ type, keyCode: 'z' }); // as if the page had the keyboard
    for (const type of ['mouseDown', 'mouseUp']) guest.sendInputEvent({ type, x: 30, y: 90, button: 'left', clickCount: 1 }); // as if nothing covered it (fullscreen)
    await quiet();
    assert.deepEqual((await guest.executeJavaScript('got')).filter(t => t !== 'mousemove'), []);
    assert.equal(guest.getZoomFactor(), 1);
    assert.deepEqual(await ev(`[${bar('.browser-btn')}, ${bar('.browser-btn:nth-child(3)')}, ${bar('.browser-url')}].map(e => e.inert)`), [true, true, true]);
    await ev(`${bar('.browser-url')}.focus()`); assert.equal(await ev(`document.activeElement.className`).then(c => /browser-url/.test(c)), false, 'the address bar took focus');
    assert.equal(guest.getURL(), url); assert(await locked(), 'a stray click ended the lock');
    const n = await presses(); await press({ paneId: pane }); assert.equal(await presses(), n + 1, 'the agent was blocked too');
    await press({ paneId: pane, finish: true });
    assert.deepEqual(await ev(`[${bar('.browser-btn')}, ${bar('.browser-url')}].map(e => e.inert)`), [false, false], 'the toolbar stayed locked');
  });
  await check('locked from the moment the agent opens a page, and still locked on the new page', async () => {
    await request('navigate', { paneId: pane, url: `http://localhost:${page.address().port}/?opened`, wait: 'load' });
    assert(await locked(), 'not locked while the agent looks at the page it opened');
    await guest.executeJavaScript(`window.got = 0; addEventListener('keydown', () => got++, true); 0`);
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'z' }); await quiet();
    assert.equal(await guest.executeJavaScript('got'), 0, 'keys reached the new page');
    await press({ paneId: pane, finish: true }); await until('unlocked', async () => !(await locked()), 3000);
  });
  await check('a page the agent put in fullscreen is locked too, and Escape gets out', async () => {
    await press({ paneId: pane });
    await guest.executeJavaScript('document.documentElement.requestFullscreen().then(() => 1)', true);
    await until('fullscreen', () => ev('!!document.fullscreenElement'));
    const n = await presses();
    const b = await guest.executeJavaScript(`(r => ({ x: Math.round(r.x + 5), y: Math.round(r.y + 5) }))(document.querySelector('button').getBoundingClientRect())`);
    for (const type of ['mouseDown', 'mouseUp']) guest.sendInputEvent({ type, ...b, button: 'left', clickCount: 1 });
    await quiet(); assert.equal(await presses(), n, 'a click got through');
    await press({ paneId: pane }); assert.equal(await presses(), n + 1);
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await until('out of fullscreen', () => ev('!document.fullscreenElement'), 3000);
    await press({ paneId: pane, finish: true });
  });
  await check('"Take control" stops a running stroke, and the page is the user\'s until handed back', async () => {
    await pick(pane); await press({ paneId: pane });
    await guest.executeJavaScript(`window.ups = 0; window.moves = 0; addEventListener('mouseup', () => ups++); addEventListener('mousemove', e => { if (e.buttons) moves++; }); 0`);
    const before = await presses();
    const run = request('act', { paneId: pane, steps: [{ action: 'drag', points: [{ x: 20, y: 80 }, { x: 180, y: 160 }], segments: 100, durationMs: 4000 }, { action: 'click', target: { text: 'Press' } }] });
    await until('the stroke is under way', () => guest.executeJavaScript('moves > 3'), 5000);
    const t0 = Date.now();
    await ev(`[...document.querySelectorAll('.browser-agent-lock.is-blocking')].find(e => e.getBoundingClientRect().width && e.closest('.browser-content')).querySelector('.tv-take-btn').click()`);
    const r = await run, ms = Date.now() - t0;
    assert.equal(r.ok, false, JSON.stringify(r)); assert.match(r.reason, /took control/);
    assert.ok(r.results.every(x => !x.acted), 'a cut-short stroke was reported as done: ' + JSON.stringify(r.results));
    assert.ok(ms < 1000, `the agent went on for ${ms}ms`);
    await until('the button is let go', () => guest.executeJavaScript('ups > 0'), 2000);
    assert.equal(await presses(), before, 'the next step still ran');
    const single = await request('act', { paneId: pane, action: 'click', target: { text: 'Press' } });
    assert.equal(single.acted, false); assert.equal(await presses(), before);
    for (const [m, p] of [['navigate', { url: 'http://localhost:1/' }], ['navigate', { action: 'reload' }], ['evaluate', { expression: 'n = 99' }]]) await assert.rejects(request(m, { paneId: pane, ...p }), /taken control/, m + ' went ahead');
    assert.equal((await request('read', { paneId: pane })).title, 'Page', 'looking stays allowed');
    assert.equal(await ev(`${bar('.browser-url')}.inert`), false, 'the user has control but not the toolbar');
    for (const type of ['mouseDown', 'mouseUp']) guest.sendInputEvent({ type, x: 30, y: 15, button: 'left', clickCount: 1 });
    await until('the user can click', async () => await presses() === before + 1, 2000);
    await ev(`[...document.querySelectorAll('.browser-agent-takeover')].find(e => !e.hidden).querySelector('button').click()`);
    await press({ paneId: pane, finish: true }); assert.equal(await presses(), before + 2, 'handing back did not let the agent go on');
  });
  await check('a page that is floated while the agent works comes back locked', async () => {
    const chat = (await panes()).find(p => p.panelBrowser)?.id; assert(chat, 'needs the chat of the check before');
    await pick(chat); const tab = (await panes()).find(p => p.id === chat).panelBrowser.tabId;
    await act({ paneId: chat, tabId: tab, action: 'click', target: { text: 'Press' } });
    const at = `[...document.querySelectorAll('.cfp-page')].find(p => p.dataset.webTab === '${tab}')`;
    const old = await ev(`${at}.querySelector('webview').getWebContentsId()`);
    assert.equal(await ev(`${at}.querySelector('[data-web=back]').inert`), true, 'the panel\'s bar is not locked');
    await ev(`${at}.querySelector('[data-web=float]').inert = false; ${at}.querySelector('[data-web=float]').click()`);
    const id = await until('the new guest', () => ev(`(() => { const w = ${at}.querySelector('webview'); const id = w.getWebContentsId(); return id !== ${old} && ${at}._webReady && id; })()`));
    const moved = webContents.fromId(id); await until('loaded', () => !moved.isLoading()); await quiet();
    await moved.executeJavaScript(`window.got = 0; addEventListener('keydown', () => got++, true); addEventListener('mousedown', () => got++, true); 0`);
    moved.sendInputEvent({ type: 'keyDown', keyCode: 'z' }); moved.sendInputEvent({ type: 'mouseDown', x: 30, y: 15, button: 'left', clickCount: 1 });
    await quiet(); assert.equal(await moved.executeJavaScript('got'), 0, 'the new guest was not locked');
    await act({ paneId: chat, tabId: tab, action: 'click', target: { text: 'Press' }, finish: true });
  });
  await check('a whole table with covers and a gallery view goes in as one call, without a single wait', async () => {
    await request('navigate', { paneId: pane, url: `http://localhost:${page.address().port}/db`, wait: 'load' });
    const books = [['The Little Prince', 'Essential is invisible', 'Saint-Exupery', 'https://x.test/1.jpg'], ['Atomic Habits', 'You fall to your systems', 'Clear', 'https://x.test/2.jpg'], ['The Alchemist', 'The universe conspires', 'Coelho', 'https://x.test/3.jpg']];
    const steps = books.flatMap(([title, quote, author, cover], i) => [
      { action: 'click', target: { text: 'New page' } }, { action: 'type', target: { selector: '[contenteditable]' }, text: title },
      { action: 'press', key: 'Tab' }, { action: 'type', text: quote }, { action: 'press', key: 'Tab' }, { action: 'type', text: author }, { action: 'press', key: 'Escape' },
      { action: 'click', target: { label: 'Cover ' + (i + 1) } }, { action: 'click', target: { text: 'Link', exact: true } }, { action: 'type', target: { label: 'Paste URL' }, text: cover }, { action: 'click', target: { text: 'Create link' } }]);
    const started = Date.now();
    const r = await act({ steps: [...steps, { action: 'click', target: { text: 'Add a view' } }, { action: 'click', target: { text: 'Gallery' } }], read: true, screenshot: true });
    const db = webContents.getAllWebContents().find(w => w.getURL().endsWith('/db'));
    assert.deepEqual(await db.executeJavaScript('[...tb.rows].map(r => [...r.cells].map(c => c.textContent))'), books);
    assert.match(r.snapshot.text, /Gallery view/, 'the read came before the page had settled'); assert(r.screenshot?.data);
    console.log(`       ${steps.length + 2} steps in ${Date.now() - started} ms`);
  });
  await check('typing right after a click waits for the field the click brings up', async () => {
    const db = webContents.getAllWebContents().find(w => w.getURL().endsWith('/db'));
    await db.executeJavaScript('tb.innerHTML = ""');
    await act({ steps: [{ action: 'click', target: { text: 'New page' } }, { action: 'type', text: 'Dune' }, { action: 'press', key: 'Escape' }] });
    assert.equal(await db.executeJavaScript('tb.rows[0].cells[0].textContent'), 'Dune');
  });
  await check('an item scrolled out of its list is scrolled to and clicked', async () => {
    const db = webContents.getAllWebContents().find(w => w.getURL().endsWith('/db'));
    await db.executeJavaScript(`gal.innerHTML = '<div style="height:60px;overflow:auto">' + ['Peru', 'Chile', 'Spain', 'Japan', 'Kenya', 'Qatar'].map(n => '<div style="height:30px" onclick="got = this.textContent">' + n + '</div>').join('') + '</div>'; 0`);
    await act({ action: 'click', target: { text: 'Kenya' } }); await quiet();
    assert.equal(await db.executeJavaScript('window.got'), 'Kenya');
  });
  await check('typing with nothing selected is still refused', async () => {
    await request('act', { paneId: pane, action: 'press', key: 'Escape' });
    const r = await request('act', { paneId: pane, steps: [{ action: 'press', key: 'Tab' }, { action: 'type', text: 'x' }] });
    assert.equal(r.ok, false); assert.match(r.reason, /No focused text field/);
    await request('act', { paneId: pane, action: 'press', key: 'Escape', finish: true });
  });
  await check('a card form in another site\'s frame is filled while the user is elsewhere in the app', async () => {
    await request('navigate', { paneId: pane, url: `http://localhost:${page.address().port}/pay`, wait: 'load' }); await enter();
    const frame = await until('the frame', async () => (await request('read', { paneId: pane, browser: true })).frames?.[0]);
    const [card, cvc, , pay] = frame.controls.map(c => ({ ref: c.ref }));
    await act({ steps: [{ action: 'type', target: card, text: '4242 4242' }, { action: 'click', target: cvc }, { action: 'type', text: '123' }, { action: 'click', target: pay }] });
    const inFrame = code => webContents.getAllWebContents().find(w => w.getURL().endsWith('/pay')).mainFrame.frames[0].executeJavaScript(code);
    assert.equal(await inFrame('paid.textContent'), '4242 4242/123');
    const [x, y, w, h] = frame.controls[2].rect;
    const secret = await request('act', { paneId: pane, finish: true, steps: [{ action: 'click', target: { x: x + w / 2, y: y + h / 2 } }, { action: 'type', text: 'x' }] });
    assert.equal(await inFrame('document.activeElement.type'), 'password'); assert.equal(secret.ok, false); assert.match(secret.reason, /password/i); assert.equal(await inFrame('document.querySelector("[type=password]").value'), '');
    await quiet(); assert.equal(await ev('document.activeElement === fx'), true, 'the user lost the keyboard');
  });
  const failed = results.filter(ok => !ok).length;
  console.log(failed ? `FAIL: ${failed} of ${results.length}` : 'PASS: agent clicks leave the rest of the app alone.');
  app.exit(failed ? 1 : 0);
}).catch(e => { console.error('FAIL:', e); app.exit(1); });
