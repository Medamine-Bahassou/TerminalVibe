#!/usr/bin/env node
// browser-harness bridge (electron/browser-harness.js): a fake browser-harness-mcp upstream
// records every tool call; the bridge must switch to the pane's target first, drive page
// actions through the harness tools, and refuse unsupported actions before dispatching.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const fake = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fake-')), 'fake-mcp.js');
  const callLog = path.join(path.dirname(fake), 'calls.jsonl');
  fs.writeFileSync(fake, `
const fs = require('fs');
const log = m => fs.appendFileSync(process.env.FAKE_BH_LOG, JSON.stringify(m) + '\\n');
let buf = '';
process.stdin.setEncoding('utf8').on('data', d => {
  buf += d; let nl;
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
    if (msg.method === 'initialize') { reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '0' } }); continue; }
    if (msg.method === 'tools/call') {
      const { name, arguments: args } = msg.params;
      log({ name, args });
      const text = v => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });
      const expr = String(args?.expression || '');
      if (name === 'browser_js') {
        if (expr.includes('__tvHarnessSnap')) reply(text({ url: 'https://x.test/', title: 'T', viewport: { w: 800, h: 600, dpr: 1 }, text: 'hi', links: [], controls: [], revision: 3 }));
        else if (expr.includes('__tvHarnessAct') && expr.includes('"hitTest"')) reply(text({ revision: 3, viewport: { w: 800, h: 600 } }));
        else if (expr.includes('__tvHarnessAct')) reply(text({ found: true, x: 10, y: 20, tag: 'BUTTON', label: 'Go', url: 'https://x.test/', title: 'T', viewport: { w: 800, h: 600 }, revision: 3, editable: true }));
        else if (expr === '1+1') reply(text(2));
        else reply(text(null));
      }
      else if (name === 'browser_page_info') reply(text({ url: 'https://x.test/', title: 'T', w: 800, h: 600 }));
      else if (name === 'browser_cdp') reply(text(args.method === 'Page.captureScreenshot'
        ? { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=' } : {}));
      else if (name === 'browser_wait_for_load') reply(text(true));
      else reply(text({ ok: true }));
      continue;
    }
    reply({});
  }
});
`);
  const readCalls = () => fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];

  const { createBrowserHarnessBridge, HarnessUnsupported, parseKeyChord, normalizePressKey, modifierBitfield, keyEventParams, fnvHash } =
    require('../electron/browser-harness');

  // pure helpers
  assert.deepEqual(parseKeyChord('Ctrl+Shift+z'), { modifiers: ['Ctrl', 'Shift'], keys: ['z'] });
  assert.deepEqual(parseKeyChord('w+d'), { modifiers: [], keys: ['w', 'd'] });
  assert.equal(normalizePressKey('return'), 'Enter');
  assert.equal(normalizePressKey('Space'), ' ');
  assert.equal(modifierBitfield(['ctrl', 'shift']), 10);
  assert.equal(keyEventParams('a', 'keyDown', 0).code, 'KeyA');
  assert.equal(fnvHash(Buffer.alloc(0)), '811c9dc501000193');
  console.log(' - pure key/modifier/hash helpers ok');

  const legacyCalls = [];
  const legacyCall = async (method, args) => {
    legacyCalls.push({ method, args });
    if (method === 'browserTarget') return { paneId: 'p1', type: 'chat', via: 'chat-panel', tabId: 'wt1', targetId: 'TARGET1', url: 'https://x.test/', title: 'T' };
    if (method === 'navigate') return { paneId: 'p1', tabId: 'wt9', url: args.url, navigated: true };
    throw new Error('unexpected legacy call ' + method);
  };
  const env = { ...process.env, FAKE_BH_LOG: callLog,
    TERMINALVIBE_BROWSER_HARNESS: 'on', TERMINALVIBE_BROWSER_HARNESS_CMD: JSON.stringify({ file: process.execPath, args: [fake] }) };
  const bridge = createBrowserHarnessBridge({ legacyCall, getCdpPort: () => 9237, getInstancePid: () => 4242,
    getDataDir: () => path.dirname(fake), env });
  assert.equal(bridge.available(), true);

  const read = await bridge.call('read', { paneId: 'p1', maxChars: 4000 });
  assert.equal(read.accessible, true);
  assert.equal(read.driver, 'browser-harness');
  assert.equal(read.tabId, 'wt1');
  let calls = readCalls();
  assert.equal(calls[0].name, 'browser_switch_tab');
  assert.equal(calls[0].args.target, 'TARGET1');
  assert.ok(calls.some(c => c.name === 'browser_js' && String(c.args.expression).includes('__tvHarnessSnap')), 'snapshot via harness js');
  console.log(' - read: switch_tab then guest snapshot over harness js');

  const ev = await bridge.call('evaluate', { paneId: 'p1', expression: '1+1' });
  assert.equal(ev.value, 2);
  assert.equal(ev.driver, 'browser-harness');

  const click = await bridge.call('act', { paneId: 'p1', action: 'click', target: { selector: '#go' } });
  assert.equal(click.acted, true, JSON.stringify(click));
  assert.ok(readCalls().some(c => c.name === 'browser_click' && c.args.x === 10 && c.args.y === 20), 'click dispatched via harness at prep point');
  console.log(' - evaluate + click act ok');

  const batch = await bridge.call('act', { paneId: 'p1', steps: [
    { action: 'press', key: 'Ctrl+Shift+z' }, { action: 'wait', ms: 1 }] });
  assert.equal(batch.ok, true, JSON.stringify(batch));
  assert.ok(readCalls().some(c => c.name === 'browser_press' && c.args.key === 'z' && c.args.modifiers === 10), 'chord mapped to press+bitfield');
  console.log(' - press chord mapping ok');

  const before = readCalls().length;
  await assert.rejects(bridge.call('act', { paneId: 'p1', steps: [{ action: 'comment', target: { selector: '#x' }, text: 'hi' }] }),
    e => e instanceof HarnessUnsupported && e.preDispatch === true);
  assert.equal(readCalls().length, before, 'unsupported action dispatched nothing');
  console.log(' - unsupported action refuses pre-dispatch (legacy fallback)');

  const nav = await bridge.call('navigate', { paneId: 'p1', newTab: true, url: 'https://x.test/new' });
  assert.equal(nav.navigated, true);
  assert.equal(nav.driver, 'browser-harness');
  assert.ok(legacyCalls.some(c => c.method === 'navigate' && c.args.newTab === true), 'app creates the embedded tab');
  assert.ok(readCalls().some(c => c.name === 'browser_switch_tab'), 'harness switched to the new guest');
  console.log(' - navigate(newTab): app opens tab, harness drives it');

  const shot = await bridge.call('screenshot', { paneId: 'p1', format: 'png' });
  assert.ok(shot.data && shot.mimeType === 'image/png' && shot.hash && shot.coords, JSON.stringify(shot).slice(0, 300));
  const shot2 = await bridge.call('screenshot', { paneId: 'p1', format: 'png', sinceHash: shot.hash });
  assert.equal(shot2.unchanged, true);
  assert.equal(shot2.data, undefined);
  console.log(' - screenshot + sinceHash ok');

  const off = createBrowserHarnessBridge({ legacyCall, getCdpPort: () => 9237, getInstancePid: () => 1,
    getDataDir: () => path.dirname(fake), env: { ...env, TERMINALVIBE_BROWSER_HARNESS: undefined } });
  assert.equal(off.available(), false);

  bridge.stop(); off.stop();
  console.log('PASS: browser-harness bridge drives the pane page and refuses unsupported actions pre-dispatch');
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
