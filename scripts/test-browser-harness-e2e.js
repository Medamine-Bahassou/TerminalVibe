#!/usr/bin/env node
// E2E: the real app + real browser-harness (uvx) driving an embedded browser pane through
// delegate-mcp's browser_* tools. Asserts driver:"browser-harness" and real page effects.
// Run manually (needs network on first uvx download + Xvfb on Linux): node scripts/test-browser-harness-e2e.js
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');

const PAGE = n => `<!doctype html><title>Bench ${n}</title><button id="go" onclick="window.__go=(window.__go||0)+1">Count</button>
<form><input id="first" aria-label="First name"><a id="next" href="/page${n === 1 ? 2 : 1}">Next</a></form><output id="out"></output>`;
const freePort = () => new Promise((res, rej) => { const s = net.createServer().once('error', rej).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('Timed out waiting for ' + what); await new Promise(r => setTimeout(r, 100)); }
}
function mcpClient(env) {
  const child = spawn(process.execPath, [path.join(__dirname, '../electron/delegate-mcp.js')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map(); let buf = '', seq = 0;
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); waiting.get(m.id)?.(m); waiting.delete(m.id); }
  });
  const call = (method, params, timeoutMs = 180000) => new Promise((res, rej) => {
    const id = ++seq; waiting.set(id, res);
    setTimeout(() => { if (waiting.delete(id)) rej(new Error(`MCP ${method} timed out`)); }, timeoutMs).unref();
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { child, call, async tool(name, args) {
    const r = await call('tools/call', { name, arguments: args });
    if (r.error || r.result?.isError) throw new Error(`${name}: ${r.error?.message || r.result?.content?.[0]?.text}`);
    return r.result;
  } };
}

(async () => {
  const root = path.join(__dirname, '..');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-bh-e2e-'));
  const devPort = await freePort();
  const kids = [];
  const site = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(PAGE(req.url.startsWith('/page2') ? 2 : 1)); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`;
  let log = '';
  const stop = () => {
    for (const k of kids) { try { process.kill(-k.pid, 'SIGTERM'); } catch {} }
    try { site.close(); site.closeAllConnections(); } catch {}
  };
  try {
    const env = { ...process.env, TERMINALVIBE_BROWSER_HARNESS: 'on', HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), TV_DEV_PORT: String(devPort), APP_PORT: String(devPort) };
    for (const k of ['ELECTRON_RUN_AS_NODE', 'TERMINALVIBE_PANE_ID', 'TERMINALVIBE_CONTROL_FILE']) delete env[k];
    const start = (cmd, args, e = env) => { const c = spawn(cmd, args, { cwd: root, env: e, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [c.stdout, c.stderr]) s.on('data', d => { log = (log + d).slice(-12000); }); kids.push(c); return c; };
    start(process.execPath, ['electron/dev-server.js']);
    await until(() => fetch(`http://127.0.0.1:${devPort}/index.html`).then(r => r.ok), 15000, 'dev server');
    const bin = require('electron');
    const xvfb = process.platform === 'linux' && spawnSync('which', ['xvfb-run']).status === 0;
    if (xvfb) start('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', bin, '.', '--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader', '--ozone-platform=x11'], { ...env, WAYLAND_DISPLAY: '' });
    else start(bin, ['.', '--no-sandbox']);
    const dir = path.join(home, '.terminalvibe/control');
    const file = await until(() => { const f = fs.readdirSync(dir).find(x => /^instance-\d+\.json$/.test(x)); return f && path.join(dir, f); }, 60000, 'control file');
    const ctl = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.ok(Number.isInteger(ctl.cdpPort) && ctl.cdpPort > 0, `control descriptor carries cdpPort: ${JSON.stringify(ctl)}`);
    console.log(' - app up, CDP port', ctl.cdpPort);
    const rpc = async (method, params = {}) => {
      const r = await fetch(ctl.url, { method: 'POST', headers: { Authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method, params }) }).then(x => x.json());
      if (r.error) throw new Error(r.error);
      return r.result;
    };
    await until(() => rpc('list'), 60000, 'renderer list');
    const caps = await rpc('list');
    assert.equal(caps.capabilities.browserHarness, true, 'browserHarness capability advertised');
    const launched = await rpc('launch', { name: 'bh', layout: { name: 'page', type: 'browser', url: base + '/page1' } });
    const paneId = launched.launches[0].id;
    const tgt = await until(async () => { try { return await rpc('browserTarget', { paneId }); } catch { return null; } }, 20000, 'browserTarget');
    console.log(' - probe browserTarget:', JSON.stringify(tgt).slice(0, 300));
    const mcp = mcpClient({ ...env, TERMINALVIBE_PANE_ID: paneId, TERMINALVIBE_CONTROL_FILE: file });
    kids.push(mcp.child);
    await mcp.call('initialize', {});
    const toolJson = async (name, args) => JSON.parse((await mcp.tool(name, args)).content.find(c => c.type === 'text').text);
    const val = async expression => (await toolJson('browser_evaluate', { expression })).value;

    const read = await toolJson('browser_read', {});
    assert.equal(read.driver, 'browser-harness', `read driver: ${JSON.stringify(read).slice(0, 200)}`);
    assert.equal(read.title, 'Bench 1');
    console.log(' - browser_read via harness:', read.title);

    assert.equal(await val('1+1'), 2);
    console.log(' - browser_evaluate via harness: 1+1=2');

    const click = await toolJson('browser_act', { action: 'click', target: { selector: '#go' } });
    assert.equal(click.acted, true, JSON.stringify(click));
    assert.equal(click.driver, 'browser-harness');
    assert.equal(await val('window.__go||0'), 1);
    console.log(' - browser_act click via harness reached the page');

    const typed = await toolJson('browser_act', { action: 'type', target: { selector: '#first' }, text: 'Ada' });
    assert.equal(typed.acted, true, JSON.stringify(typed));
    assert.equal(await val('document.getElementById("first").value'), 'Ada');
    console.log(' - browser_act type via harness reached the page');

    const shotRes = await mcp.tool('browser_screenshot', { save: false });
    assert.ok(shotRes.content.some(c => c.type === 'image'), 'screenshot image block');
    const shotMeta = JSON.parse(shotRes.content.find(c => c.type === 'text').text);
    assert.equal(shotMeta.driver, 'browser-harness', JSON.stringify(shotMeta).slice(0, 200));
    console.log(' - browser_screenshot via harness:', shotMeta.width + 'x' + shotMeta.height);

    const nav = await toolJson('browser_navigate', { url: base + '/page2', wait: true, read: true });
    assert.equal(nav.driver, 'browser-harness');
    assert.equal(nav.snapshot.title, 'Bench 2');
    console.log(' - browser_navigate via harness:', nav.snapshot.title);

    console.log('PASS: browser-harness drives the embedded browser pane end-to-end');
  } catch (err) {
    console.error(err, '\n--- app log tail ---\n', log.slice(-3000));
    process.exitCode = 1;
  } finally { stop(); }
  setTimeout(() => process.exit(process.exitCode || 0), 500);
})();
