#!/usr/bin/env node
// End-to-end latency of the browser_* tools in the real app: MCP stdio server ->
// control RPC -> renderer -> Chromium input -> page. Every scenario also checks the
// page's own state, so a faster run that drops events fails instead of looking good.
// Uses a throwaway HOME and port (never the running app) and Xvfb when available.
//   node scripts/bench-browser-use.js [--n 15] [--json out.json] [--only <text,text>] [--serve] [--debug-port 9333] [--app <dir>]
// --app benches another copy of the repo (a before/after comparison).
// --serve keeps the instance up after the run and prints how to connect to it.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i === -1 ? dflt : argv[i + 1]; };
const root = path.resolve(opt('--app', path.join(__dirname, '..')));
const N = Number(opt('--n', 15));
const serve = argv.includes('--serve');
const only = opt('--only', '');
const appArgs = [...(opt('--debug-port') ? [`--remote-debugging-port=${opt('--debug-port')}`] : []),
  ...(argv.includes('--gl') ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : [])]; // --gl: WebGL on a display without a GPU

const PAGE = n => `<!doctype html><title>Bench ${n}</title><style>body{font:14px sans-serif;margin:8px}.row{padding:2px}canvas{border:1px solid #999}</style>
<button id="go">Count</button> <button id="b2">Second</button> <a id="next" href="/page${n === 1 ? 2 : 1}">Next page</a>
<form id="f" onsubmit="return false"><input id="first" aria-label="First name"><input id="last" aria-label="Last name"><input id="mail" aria-label="Email">
<select id="plan" aria-label="Plan"><option value="a">A</option><option value="b">B</option></select><input type="checkbox" id="ok" aria-label="Agree"><button id="save">Save</button></form>
<output id="out"></output><br><canvas id="cv" width="300" height="120"></canvas><div id="list"></div>
<script>window.s={go:0,b2:0,saved:0,keys:0,moves:0,ups:0,trusted:true};
const on=(i,e,f)=>document.getElementById(i).addEventListener(e,ev=>{f(ev);if(e==='click'||e==='pointerup')out.textContent=JSON.stringify(s)});
on('go','click',e=>{s.go++;s.trusted&&=e.isTrusted});on('b2','click',()=>s.b2++);on('save','click',()=>s.saved++);
addEventListener('keydown',e=>{if(e.key==='ArrowRight')s.keys++});
on('cv','pointermove',e=>{if(e.buttons)s.moves++});on('cv','pointerup',()=>s.ups++);
document.getElementById('list').innerHTML=Array.from({length:600},(_,i)=>'<div class="row"><span>Row '+i+' lorem ipsum dolor</span> <a href="#r'+i+'">link '+i+'</a> <button>act '+i+'</button></div>').join('');</script>`;

const freePort = () => new Promise((res, rej) => { const s = net.createServer().once('error', rej).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await new Promise(r => setTimeout(r, 50));
  }
}
// The stdio MCP server an agent talks to.
function mcpClient(env) {
  const child = spawn(process.execPath, [path.join(root, 'electron/delegate-mcp.js')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '', seq = 0;
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); waiting.get(m.id)?.(m); waiting.delete(m.id); }
  });
  const call = (method, params) => new Promise(res => { const id = ++seq; waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return {
    child, call,
    async tool(name, args) {
      const { result, error } = await call('tools/call', { name, arguments: args });
      const text = result?.content.find(c => c.type === 'text')?.text;
      if (error || result.isError) throw new Error(`${name}: ${error?.message || text}`);
      return { ...JSON.parse(text), _bytes: text.length, _image: result.content.some(c => c.type === 'image') };
    },
  };
}

(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-browser-bench-'));
  const devPort = await freePort();
  const kids = [];
  const site = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(PAGE(req.url.startsWith('/page2') ? 2 : 1)); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`;
  const stop = () => {
    for (const k of kids) { try { process.kill(-k.pid, 'SIGTERM'); } catch {} }
    site.close(); site.closeAllConnections();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  process.on('SIGINT', () => { stop(); process.exit(130); });
  process.on('SIGTERM', () => { stop(); process.exit(143); });
  let log = '';
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), TV_DEV_PORT: String(devPort), APP_PORT: String(devPort) };
    for (const k of ['ELECTRON_RUN_AS_NODE', 'TERMINALVIBE_PANE_ID', 'TERMINALVIBE_CONTROL_FILE']) delete env[k];
    const start = (cmd, args, e = env) => { const c = spawn(cmd, args, { cwd: root, env: e, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [c.stdout, c.stderr]) s.on('data', d => { log = (log + d).slice(-8000); }); kids.push(c); return c; };
    start(process.execPath, ['electron/dev-server.js'], { ...env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) });
    await until(() => fetch(`http://127.0.0.1:${devPort}/index.html`).then(r => r.ok), 10000, 'the dev server');
    const bin = require('electron');
    const xvfb = process.platform === 'linux' && spawnSync('which', ['xvfb-run']).status === 0;
    if (xvfb) start('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', bin, '.', '--no-sandbox', '--ozone-platform=x11', ...appArgs], { ...env, WAYLAND_DISPLAY: '' });
    else start(bin, ['.', '--no-sandbox', ...appArgs]);
    const dir = path.join(home, '.terminalvibe/control');
    const file = await until(() => { const f = fs.readdirSync(dir).find(x => /^instance-\d+\.json$/.test(x)); return f && path.join(dir, f); }, 30000, 'the app');
    const ctl = JSON.parse(await until(() => fs.readFileSync(file, 'utf8'), 5000, 'the control file'));
    const rpc = async (method, params = {}) => {
      const r = await fetch(ctl.url, { method: 'POST', headers: { Authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method, params }) }).then(x => x.json());
      if (r.error) throw new Error(r.error);
      return r.result;
    };
    await until(() => rpc('list'), 30000, 'the renderer');
    const launched = await rpc('launch', { name: 'bench', layout: { name: 'page', type: 'browser', url: base + '/page1' } });
    const paneId = launched.launches[0].id;
    const mcp = mcpClient({ ...env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), TERMINALVIBE_PANE_ID: paneId, TERMINALVIBE_CONTROL_FILE: file });
    kids.push({ get pid() { return mcp.child.pid; } });
    const t = mcp.tool;
    const val = async expression => (await t('browser_evaluate', { expression })).value;
    await until(async () => (await t('browser_read', {})).title === 'Bench 1', 20000, 'the page');

    const rows = [];
    // run(i) is timed; check(n) runs after, untimed, against page state.
    // A failing scenario is reported and the rest still run.
    const bench = (...a) => benchOne(...a).catch(err => { console.log(`${a[0].padEnd(34)} FAILED ${err.message.slice(0, 260)}`); rows.push({ name: a[0], failed: err.message }); process.exitCode = 1; });
    async function benchOne(name, run, check, { n = N, before } = {}) {
      if (!only.split(',').some(o => name.includes(o))) return;
      const ms = []; let bytes = 0;
      if (before) await before();
      for (let i = 0; i < n; i++) {
        const t0 = process.hrtime.bigint();
        const r = await run(i);
        ms.push(Number(process.hrtime.bigint() - t0) / 1e6);
        bytes = r._bytes;
        assert.ok(r.acted !== false && r.ok !== false && r.accessible !== false, `${name}: ${JSON.stringify(r).slice(0, 500)}`);
      }
      if (check) await check(n);
      ms.sort((a, b) => a - b);
      const row = { name, p25: +ms[n >> 2].toFixed(1), median: +ms[n >> 1].toFixed(1), p95: +ms[Math.min(n - 1, Math.floor(n * 0.95))].toFixed(1), bytes };
      rows.push(row);
      console.log(`${name.padEnd(34)} p25 ${String(row.p25).padStart(7)} ms   median ${String(row.median).padStart(7)} ms   p95 ${String(row.p95).padStart(7)} ms   ${bytes} B`);
    }
    const reset = () => val('(Object.assign(s,{go:0,b2:0,saved:0,keys:0,moves:0,ups:0}),scrollTo(0,0),1)');
    const same = (expr, want) => async n => assert.deepEqual(await val(expr), typeof want === 'function' ? want(n) : want, expr);
    const act = a => t('browser_act', a);
    const center = await val(`(r=>({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}))(document.getElementById('b2').getBoundingClientRect())`);
    const cv = await val(`(r=>({x:Math.round(r.x),y:Math.round(r.y)}))(document.getElementById('cv').getBoundingClientRect())`);

    await bench('evaluate 1+1', () => t('browser_evaluate', { expression: '1+1' }));
    await bench('read', () => t('browser_read', {}));
    await bench('click selector', () => act({ action: 'click', target: { selector: '#go' } }), same('s.go', n => n), { before: reset });
    await bench('click text', i => act({ action: 'click', target: { text: i % 2 ? 'Count' : 'Second' } }), same('s.go+s.b2', n => n), { before: reset });
    await bench('click point', i => act({ action: 'click', target: i % 2 ? center : { x: center.x + 17, y: center.y } }), same('s.b2', n => n), { before: reset });
    await bench('type selector', i => act({ action: 'type', target: { selector: '#first' }, text: 'Ada ' + i }), same('first.value', n => 'Ada ' + (n - 1)), { before: reset });
    await bench('press x1', () => act({ action: 'press', key: 'ArrowRight' }), same('s.keys', n => n), { before: async () => { await reset(); await val('document.activeElement.blur()'); } });
    await bench('form batch (7 steps)', i => act({ steps: [
      { action: 'type', target: { selector: '#first' }, text: 'Ada' + i }, { action: 'type', target: { selector: '#last' }, text: 'Byron' },
      { action: 'type', target: { label: 'Email' }, text: 'a@b.c' }, { action: 'select', target: { selector: '#plan' }, value: i % 2 ? 'a' : 'b' },
      { action: 'check', target: { selector: '#ok' }, checked: !(i % 2) }, { action: 'click', target: { selector: '#save' } }, { action: 'click', target: { selector: '#go' } }] }),
    async n => assert.deepEqual(await val('[first.value,last.value,mail.value,plan.value,ok.checked,s.saved,s.go]'), ['Ada' + (n - 1), 'Byron', 'a@b.c', n % 2 ? 'b' : 'a', !!(n % 2), n, n]), { before: reset });
    await bench('10 point clicks batch', () => act({ steps: Array.from({ length: 10 }, (_, i) => ({ action: 'click', target: { x: center.x + i - 5, y: center.y } })) }), same('s.b2', n => n * 10), { before: reset });
    await bench('drag (canvas stroke)', i => act({ action: 'drag', points: [{ x: cv.x + 20 + i, y: cv.y + 20 }, { x: cv.x + 220, y: cv.y + 90 }] }), async n => { const [m, u] = await val('[s.moves,s.ups]'); assert.equal(u, n); assert.ok(m >= n * 4, 'stroke moves lost: ' + m); }, { before: reset, n: Math.min(N, 8) });
    await bench('click + read', async i => {
      const r = await act({ action: 'click', target: { selector: i % 2 ? '#go' : '#b2' }, read: true });
      // The page writes its counters on click: a read that ran ahead of the click shows the old ones.
      const text = r.snapshot.newText ?? r.snapshot.text ?? '';
      assert.ok(text.includes(`"go":${(i + 1) >> 1},"b2":${(i + 2) >> 1},`), `stale read after click ${i + 1}: ${text.slice(0, 160)}`);
      return r;
    }, same('s.go+s.b2', n => n), { before: reset });
    await bench('screenshot', () => t('browser_screenshot', { save: false }));
    await bench('click + screenshot', i => act({ action: 'click', target: { selector: i % 2 ? '#go' : '#b2' }, screenshot: true }), same('s.go+s.b2', n => n), { before: reset });
    await bench('navigate + read', async i => { const r = await t('browser_navigate', { url: `${base}/page${i % 2 ? 1 : 2}`, read: true }); assert.equal(r.snapshot.title, `Bench ${i % 2 ? 1 : 2}`); return r; });
    await bench('click link + waitFor + read', async i => { const r = await act({ steps: [{ action: 'click', target: { selector: '#next' } }, { action: 'waitFor', urlContains: (N + i) % 2 ? '/page1' : '/page2' }], read: true }); return r; }, null, { before: () => t('browser_navigate', { url: `${base}/page${N % 2 ? 2 : 1}`, wait: 'load' }) });
    // The user looks at another workspace while the agent works: input and pixels still have to arrive.
    await rpc('launch', { name: 'elsewhere', layout: { name: 'other', type: 'browser', url: base + '/page2' } });
    await t('browser_navigate', { url: base + '/page1', wait: 'load' });
    await bench('hidden tab: click + keys', () => act({ steps: [{ action: 'click', target: { selector: '#go' } }, { action: 'press', key: 'ArrowRight' }] }), same('[s.go,s.keys]', n => [n, n]), { before: reset });
    await bench('hidden tab: canvas stroke', () => act({ action: 'drag', points: [{ x: cv.x + 20, y: cv.y + 20 }, { x: cv.x + 220, y: cv.y + 90 }] }), async n => { const [m, u] = await val('[s.moves,s.ups]'); assert.equal(u, n); assert.ok(m >= n * 4, 'stroke moves lost: ' + m); }, { before: reset, n: Math.min(N, 5) });
    await bench('hidden tab: screenshot', () => t('browser_screenshot', { save: false }));
    assert.equal(await val('s.trusted'), true);
    if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(rows, null, 2));
    console.log(process.exitCode ? 'FAIL: see above' : 'PASS: every scenario reached the page');
    if (serve) {
      console.log(JSON.stringify({ home, control: file, paneId, base }));
      await new Promise(() => {});
    }
  } catch (err) {
    console.error(err, '\n--- app log ---\n' + log.slice(-2500));
    process.exitCode = 1;
  } finally { stop(); }
  process.exit();
})();
