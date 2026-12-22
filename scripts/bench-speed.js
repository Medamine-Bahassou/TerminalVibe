// Speed of the real app, A/B between two checkouts: every run boots electron/main.js of the given root with a throwaway
// HOME, its own dev server and (Linux + KDE) an off-screen KWin on the real GPU, so it never touches your running app.
//   node scripts/bench-speed.js                                   # this checkout, 3 runs
//   node scripts/bench-speed.js --base ../old-checkout --runs 5   # interleaved A/B, prints medians and the speedup
//   node scripts/bench-speed.js --my-shell                        # your $SHELL with your rc files (symlinked), not a bare bash
//   node scripts/bench-speed.js --only boot,flood --packaged      # dist/ over the packaged path instead of the dev server
const path = require('path'), fs = require('fs'), os = require('os'), cp = require('child_process');
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i < 0 ? dflt : process.argv[i + 1]; };
const has = name => process.argv.includes('--' + name);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

// Fixtures for the flood scenarios: a coloured build log, plain source text, and a TUI redrawing one screen.
function fixtures(dir) {
  const log = [], text = [], tui = [];
  for (let i = 0; i < 200000; i++) log.push(`\x1b[2m12:0${i % 10}:${10 + i % 50}\x1b[0m \x1b[32m✓\x1b[0m built src/components/panel-${i}.tsx \x1b[1m${(i * 7) % 900}ms\x1b[0m`);
  for (let i = 0; i < 400000; i++) text.push(`${i} the quick brown fox jumps over the lazy dog while the build prints one more line`);
  for (let i = 0; i < 1500; i++) {
    let f = '\x1b[H';
    for (let r = 1; r <= 24; r++) f += `\x1b[${r};1H\x1b[3${(i + r) % 8}m│ worker ${r} \x1b[1m${'█'.repeat((i + r) % 30)}\x1b[0m ${i * r} items/s\x1b[K`;
    tui.push(f);
  }
  fs.writeFileSync(path.join(dir, 'log.txt'), log.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'text.txt'), text.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'tui.txt'), tui.join('') + '\x1b[24;1H\n');
}

// Two heavy Claude Code chats, as real transcript files plus the saved layout that has both open: the app finds, parses and
// renders them itself.
const CHATS = ['11111111-2222-4333-8444-00000000000a', '11111111-2222-4333-8444-00000000000b'];
function chatFixtures(home) {
  const dir = path.join(home, '.claude', 'projects', home.replace(/[^a-zA-Z0-9]/g, '-')), conf = path.join(home, '.terminalvibe');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(conf, { recursive: true });
  const t0 = Date.now() - 86400000, since = t0 - 1000;
  CHATS.forEach((sessionId, c) => {
    const rows = [], at = n => new Date(t0 + n * 1000).toISOString();
    for (let i = 0; i < 300; i++) {
      const base = { sessionId, cwd: home, uuid: `u${c}-${i}` };
      rows.push({ ...base, type: 'user', timestamp: at(i * 60), message: { role: 'user', content: `Prompt ${i}: refactor the panel switch path and check the result.` } });
      rows.push({ ...base, type: 'assistant', timestamp: at(i * 60 + 5), message: { role: 'assistant', content: [{ type: 'text', text: 'Looking at the switch path.' }, { type: 'tool_use', id: `t${c}-${i}`, name: 'Bash', input: { command: `grep -n activate app.js # ${i}` } }] } });
      rows.push({ ...base, type: 'user', timestamp: at(i * 60 + 6), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${c}-${i}`, content: Array.from({ length: 14 }, (_, k) => `app.js:${k * 97 + i}: function activateTerminal(wsId, termId) { // ${k}`).join('\n') }] } });
      rows.push({ ...base, type: 'assistant', timestamp: at(i * 60 + 20), message: { role: 'assistant', content: [{ type: 'text', text: `Done for ${i}.\n\n\`\`\`js\nfunction activateTerminal(wsId, termId) {\n  const wsp = findWs(wsId);\n  if (!wsp) return;\n}\n\`\`\`\n\nThe tab bar geometry is **independent** of the slot display toggles, so:\n\n- reveal the active tab now\n- keep \`offsetParent\` out of the loop\n\n| step | ms |\n|---|---|\n| before | ${i} |\n| after | 1 |` }] } });
    }
    fs.writeFileSync(path.join(dir, sessionId + '.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  });
  const tab = (sessionId, i) => ({ id: `chat-${i}`, label: `Chat ${i}`, cwd: home, threadHistory: true, toolProvider: 'claude',
    chat: { title: `Chat ${i}`, storeId: `bench-${i}`, cwd: home, createdAt: t0, segments: [{ harness: 'claude', sessionId, cwd: home, since, used: true }] } });
  fs.writeFileSync(path.join(conf, 'state.json'), JSON.stringify({ activeWsId: 'w1', folders: [], sideOrder: [{ type: 'ws', id: 'w1' }],
    workspaces: [{ id: 'w1', label: 'Main', activeTermId: 'chat-0', layout: { type: 'group', id: 'g1', activeTermId: 'chat-0', history: [], terminals: CHATS.map(tab) } }] }));
}

if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE) {
  (async () => {
    const here = path.join(__dirname, '..'), base = arg('base'), runs = Number(arg('runs', 3));
    const roots = base ? [['base', path.resolve(base)], ['new', here]] : [['new', here]];
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-speed-'));
    fixtures(tmp);
    const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '0', SHELL: has('my-shell') ? process.env.SHELL : '/bin/bash', DISABLE_AUTO_UPDATE: 'true', TV_BENCH_FIX: tmp, TV_BENCH_ONLY: arg('only', ''), TV_BENCH_PACKAGED: has('packaged') ? '1' : '', TV_BENCH_PROFILE: arg('profile', '') };
    for (const k of Object.keys(env)) if (/^TERMINALVIBE_|^ELECTRON_RUN_AS_NODE$|^CLAUDE/.test(k)) delete env[k];
    let kwin = null;
    if (process.platform === 'linux' && cp.spawnSync('which', ['kwin_wayland']).status === 0) {
      const sock = 'tv-speed-' + process.pid;
      // Off the session bus: on exit a second KWin there deactivates the real one's global shortcuts (Alt+Tab, Meta).
      kwin = cp.spawn('kwin_wayland', ['--virtual', '--width', '1440', '--height', '900', '--no-lockscreen', '--socket', sock], { stdio: 'ignore', env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:', XDG_CONFIG_HOME: path.join(tmp, 'kwin') } });
      await sleep(2500);
      env.WAYLAND_DISPLAY = sock; delete env.DISPLAY;
    }
    const results = {};
    try {
      const wanted = arg('only', '').split(',').filter(Boolean), parts = [];
      if (!wanted.length || wanted.some(w => w !== 'chat')) parts.push('');
      if (!wanted.length || wanted.includes('chat')) parts.push('chat'); // its own launch: a saved layout with two heavy chats
      for (let run = 0; run < runs; run++) for (const part of parts) for (const [name, root] of run % 2 ? [...roots].reverse() : roots) {
        const home = path.join(tmp, `home-${name}${part}`); // kept across runs: the second boot on has warm caches, as a user's does
        fs.mkdirSync(home, { recursive: true });
        if (part === 'chat') chatFixtures(home);
        // Every shell reports a live prompt through the terminal title, whatever its theme prints before that.
        const live = String.raw`'\e]0;TVREADY\a'`, mine = f => fs.existsSync(path.join(os.homedir(), f));
        if (has('my-shell')) for (const f of ['.oh-my-zsh', '.p10k.zsh', '.zshenv', '.zprofile', '.nvm', '.cargo', '.local/bin']) {
          const to = path.join(home, f);
          if (mine(f) && !fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(path.join(os.homedir(), f), to); }
        }
        const own = f => has('my-shell') && mine(f) ? `source ${path.join(os.homedir(), f)}\n` : '';
        fs.writeFileSync(path.join(home, '.bashrc'), own('.bashrc') || "PS1='READY$ '\n");
        fs.appendFileSync(path.join(home, '.bashrc'), `PROMPT_COMMAND="printf ${live}"\n`);
        fs.writeFileSync(path.join(home, '.zshrc'), own('.zshrc') + `_tvready() { printf ${live}; }; precmd_functions+=(_tvready)\n`);
        const port = 21000 + Math.floor(Math.random() * 20000);
        const server = cp.spawn(process.execPath, [path.join(root, 'electron', 'dev-server.js')], { stdio: 'ignore', env: { ...env, APP_PORT: String(port) } });
        await sleep(400);
        const out = path.join(tmp, 'result.json');
        fs.rmSync(out, { force: true });
        const child = cp.spawn(require('electron'), [__filename, '--no-sandbox', '--ozone-platform=' + (kwin ? 'wayland' : 'x11')],
          { stdio: ['ignore', 'ignore', has('verbose') ? 'inherit' : 'ignore'], env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), TV_DEV_PORT: String(port), TV_BENCH_ROOT: root, TV_BENCH_OUT: out, TV_BENCH_ONLY: part || wanted.filter(w => w !== 'chat').join(','), TV_BENCH_T0: String(Date.now()) } });
        await new Promise(r => child.on('exit', r));
        server.kill();
        let r = {}; try { r = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { r = { error: 'no result' }; }
        if (r.error) console.log(`${name} run ${run + 1}: ${r.error}`);
        else if (run === 0 && runs > 1) { console.log(`${name} ${part} run 1 (warm-up, not counted)`); continue; }
        else console.log(`${name} run ${run + 1}: ` + Object.entries(r).map(([k, v]) => `${k}=${Math.round(v * 10) / 10}`).join(' '));
        for (const [k, v] of Object.entries(r)) if (k !== 'error') ((results[k] ||= {})[name] ||= []).push(v);
      }
    } finally { kwin?.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
    console.log('\nmedian'.padEnd(28) + roots.map(([n]) => n.padStart(11)).join('') + (base ? '   time saved   speedup' : ''));
    for (const [k, v] of Object.entries(results)) {
      const m = roots.map(([n]) => median(v[n] || []));
      console.log(k.padEnd(27) + m.map(x => x.toFixed(1).padStart(11)).join('') + (base ? `${((1 - m[1] / m[0]) * 100).toFixed(0).padStart(11)}% ${(m[0] / m[1]).toFixed(2).padStart(8)}x` : ''));
    }
    if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(results, null, 1));
  })();
  return;
}

// ── inside Electron ──
const { app, BrowserWindow } = require('electron');
const ROOT = process.env.TV_BENCH_ROOT, FIX = process.env.TV_BENCH_FIX, T0 = Number(process.env.TV_BENCH_T0);
const only = (process.env.TV_BENCH_ONLY || '').split(',').filter(Boolean), want = n => !only.length || only.includes(n);
if (process.env.TV_BENCH_PACKAGED) Object.defineProperty(app, 'isPackaged', { get: () => true });
const result = {};
const done = error => { if (error) result.error = String(error); fs.writeFileSync(process.env.TV_BENCH_OUT, JSON.stringify(result)); app.exit(0); };
setTimeout(() => done('timeout'), 75000);
process.on('unhandledRejection', e => console.error('[bench]', e));
// Runs before the page's scripts: records every xterm the app creates, and when the first prompt is painted.
const HOOK = `(() => { let T, W; window.__terms = [];
  Object.defineProperty(window, 'Terminal', { configurable: true, get: () => W, set(v) { T = v; W = new Proxy(v, { construct(t, a) {
    const x = new t(...a); window.__terms.push(x);
    const seen = {}, stamp = (k, at) => { if (seen[k]) return; seen[k] = at; x['__' + k] = at; window['__' + k] ||= at; };
    x.onTitleChange(t => { if (t === 'TVREADY') requestAnimationFrame(() => stamp('live', Date.now())); });
    const d = x.onRender(() => { const b = x.buffer.active;
      for (let y = 0; y < x.rows; y++) if ((b.getLine(y)?.translateToString(true) || '').trim()) { d.dispose(); requestAnimationFrame(() => stamp('prompt', Date.now())); return; } });
    return x; } }); } });
  const iv = setInterval(() => { const s = document.getElementById('splash'); if (document.body && window.__tvAppJsRan && (!s || /hide|gone/.test(s.className))) { window.__splash = Date.now(); clearInterval(iv); } }, 5);
})()`;
let mainWc = null;
let sentChars = 0; // terminal output that reached the page
app.on('web-contents-created', (_e, wc) => {
  if (mainWc) return;
  mainWc = wc;
  const send = wc.send;
  wc.send = function (channel, p) { if (channel === 'terminal:data') sentChars += p.data.length; return send.apply(this, arguments); };
});
app.on('session-created', ses => {
  const file = path.join(FIX, 'hook-preload.js');
  fs.writeFileSync(file, `require('electron').webFrame.executeJavaScript(${JSON.stringify(HOOK)})`);
  ses.registerPreloadScript({ type: 'frame', filePath: file });
});
// CPU time (ms) of the app: the browser process and its Chromium children, not the shells and programs in the panes.
function appCpu() {
  const by = {};
  for (const m of app.getAppMetrics()) {
    try { const f = fs.readFileSync(`/proc/${m.pid}/stat`, 'utf8').split(') ')[1].split(' '); by[m.type] = (by[m.type] || 0) + (Number(f[11]) + Number(f[12])) * 10; } catch {}
  }
  return by;
}
const total = o => Object.values(o).reduce((a, b) => a + b, 0);
app.whenReady().then(async () => {
  try {
    while (!mainWc) await sleep(20);
    const js = code => mainWc.executeJavaScript(code, true);
    const until = async (code, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await js(code).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('waited too long for ' + code.slice(0, 80) + ' ' + JSON.stringify(await js(`({ terms: window.__terms?.length, hook: typeof window.Terminal, slots: document.querySelectorAll('.term-slot').length, lines: window.__terms?.map(t => [t.cols, t.rows, t.buffer.active.getLine(0)?.translateToString(true)]), splash: document.getElementById('splash')?.className, hidden: document.hidden })`).catch(e => e.message))); await sleep(15); } };
    const profile = async (name, fn) => {
      if (!process.env.TV_BENCH_PROFILE.split(',').includes(name)) return fn();
      const inspector = new (require('inspector').Session)(); inspector.connect();
      const post = (m, p) => new Promise((ok, no) => inspector.post(m, p, (e, r) => e ? no(e) : ok(r)));
      await post('Profiler.enable'); await post('Profiler.start');
      if (!mainWc.debugger.isAttached()) mainWc.debugger.attach('1.3'); await mainWc.debugger.sendCommand('Profiler.enable'); await mainWc.debugger.sendCommand('Profiler.start');
      const r = await fn();
      const page = (await mainWc.debugger.sendCommand('Profiler.stop')).profile, main = (await post('Profiler.stop')).profile;
      for (const [side, p] of Object.entries({ page, main })) fs.writeFileSync(path.join(os.tmpdir(), `tv-profile-${name}-${side}.json`), JSON.stringify(p));
      return r;
    };
    // Idle CPU is measured once the one-off jobs after launch (PATH probe, update check) are over.
    const settled = () => sleep(Math.max(1000, T0 + 18000 - Date.now()));
    if (only[0] === 'chat') {
      const count = `document.querySelector('.term-slot:not([style*="display: none"]) .thr-flow')?.querySelectorAll('.thr-msg').length`;
      await until(`${count} > 20 && document.getElementById('splash')?.classList.contains('hide')`);
      result['chat: launch to messages ms'] = Date.now() - T0;
      result['chat: launch cpu ms'] = total(appCpu());
      await sleep(2500);
      // Ctrl+PageDown to the other chat → its messages are painted. The first visit loads it; the later ones are what tab switching feels like.
      const times = await js(`(async () => { const out = [], shown = () => document.querySelector('.tg-tab.active')?.dataset.termid;
        for (let i = 0; i < 21; i++) { const was = shown(), t0 = performance.now();
          (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: i % 2 ? 'PageUp' : 'PageDown', ctrlKey: true, bubbles: true, cancelable: true }));
          for (;;) { await new Promise(r => requestAnimationFrame(r)); const slot = document.getElementById('slot-' + shown()); if (shown() !== was && slot?.querySelectorAll('.thr-msg').length > 20) break; if (performance.now() - t0 > 10000) throw new Error('chat switch did not finish'); }
          await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
          out.push(performance.now() - t0); await new Promise(r => setTimeout(r, i ? 90 : 1200)); } return out; })()`);
      result['chat: first switch ms'] = times[0]; result['chat: switch ms'] = median(times.slice(1));
      await settled();
      const c = appCpu(); await profile('chat-idle', () => sleep(5000)); const e = appCpu();
      result['chat: open and idle, cpu ms per s'] = (total(e) - total(c)) / 5;
      return done();
    }
    const prompt = await until('window.__prompt'), splash = await until('window.__splash'), live = await until('window.__live');
    if (want('boot')) { result['boot: first prompt ms'] = prompt - T0; result['boot: splash gone ms'] = splash - T0; result['boot: shell live ms'] = live - T0; result['boot: app cpu ms'] = total(appCpu()); }
    if (only.length === 1 && only[0] === 'boot') return done();
    await sleep(3500); // let deferred warm-ups finish
    BrowserWindow.getAllWindows()[0].focus();
    await js('window.__t = window.__terms.find(t => t.element?.offsetParent) || window.__terms[0]; window.__t.focus(); 1');
    const type = text => js(`window.__t.input ? window.__t.input(${JSON.stringify(text)}, true) : window.__t._core.coreService.triggerDataEvent(${JSON.stringify(text)}, true)`);
    // Enter → the end marker is on screen (painted).
    const runCmd = async cmd => {
      const mark = 'END' + Math.random().toString(36).slice(2, 9);
      const c0 = appCpu();
      const ms = await js(`new Promise((res, no) => { setTimeout(() => no(new Error('no end marker')), 20000); const t = window.__t, t0 = performance.now(), b = () => t.buffer.active;
        const d = t.onRender(() => { for (let c = b().baseY + b().cursorY, y = c; y >= Math.max(0, c - 4); y--) if ((b().getLine(y)?.translateToString(true) || '').startsWith('${mark}')) { d.dispose(); requestAnimationFrame(() => res(performance.now() - t0)); return; } });
        (t.input ? t.input.bind(t) : t._core.coreService.triggerDataEvent.bind(t._core.coreService))(${JSON.stringify(cmd + `; echo ${mark.slice(0, 3)}''${mark.slice(3)}\r`)}, true); })`);
      const c1 = appCpu(), cpu = {}; for (const k in c1) cpu[k] = c1[k] - (c0[k] || 0);
      return { ms, cpu };
    };
    if (want('flood')) for (const f of ['log', 'text', 'tui']) {
      await runCmd('clear'); await sleep(300);
      const s0 = sentChars, r = await profile('flood-' + f, () => runCmd(`cat ${FIX}/${f}.txt`));
      result[`flood: cat ${f} ms`] = r.ms; result[`flood: cat ${f} cpu ms`] = total(r.cpu);
      if (process.env.TV_BENCH_PROFILE) console.error(f, r, fs.statSync(`${FIX}/${f}.txt`).size, 'sent', sentChars - s0);
      await sleep(500);
    }
    if (want('stop')) { // Ctrl+C in an endless flood → the next command's output is painted
      const out = [];
      for (let i = 0; i < 6; i++) { await type('yes a line from a program that never stops\r'); await sleep(1200); out.push((await runCmd('\x03true')).ms); await sleep(300); }
      result['stop: Ctrl+C in a flood ms'] = median(out);
    }
    if (want('echo')) { // key pressed → its echo painted, at an idle prompt
      await runCmd('clear'); await sleep(500);
      result['echo: key to paint ms'] = median(await js(`(async () => { const t = window.__t, out = [], send = t.input ? t.input.bind(t) : t._core.coreService.triggerDataEvent.bind(t._core.coreService);
        for (let i = 0; i < 60; i++) { out.push(await new Promise(res => { const t0 = performance.now(), d = t.onRender(() => { d.dispose(); res(performance.now() - t0); }); send('x', true); })); await new Promise(r => setTimeout(r, 60 + (i % 7) * 5)); }
        return out; })()`));
      await type('\x03');
    }
    if (want('tabs')) { // new terminal tab: click → its prompt painted; then switching between them
      const open = [], live = [];
      for (let i = 0; i < 5; i++) {
        const [p, l] = await js(`new Promise((res, no) => { const n = window.__terms.length, t0 = Date.now(), btn = document.querySelector('.term-group-actions .tg-btn .ph-plus')?.parentElement; if (!btn) return no(new Error('no new-tab button')); btn.click();
          const tick = () => { const t = window.__terms[n]; if (t?.__prompt && t.__live) return res([t.__prompt - t0, t.__live - t0]); if (Date.now() - t0 > 15000) return no(new Error('new tab never became live')); setTimeout(tick, 5); }; tick(); })`);
        open.push(p); live.push(l);
        await sleep(1500);
      }
      result['tabs: open to prompt ms'] = median(open); result['tabs: open to live shell ms'] = median(live);
      result['tabs: switch ms'] = median(await js(`(async () => { const out = []; for (let i = 0; i < 24; i++) { const tabs = [...document.querySelectorAll('.tg-tab')], el = tabs[i % tabs.length]; const t0 = performance.now();
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 })); el.click();
        await new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); })); out.push(performance.now() - t0); await new Promise(r => setTimeout(r, 120)); } return out; })()`));
      await js('window.__t = window.__terms.findLast(t => t.element?.offsetParent) || window.__t; window.__t.focus(); 1');
    }
    if (want('idle')) { // CPU while nothing happens, and while an agent-style spinner redraws 10x a second
      await settled();
      let c = appCpu(); await profile('idle', () => sleep(8000)); let e = appCpu();
      result['idle: cpu ms per s'] = (total(e) - total(c)) / 8;
      await type(`while :; do for c in ⠋ ⠙ ⠹ ⠸ ⠼ ⠴; do printf "\\r\\033[36m$c\\033[0m Thinking… $SECONDS s"; sleep 0.1; done; done\r`);
      await sleep(2000);
      c = appCpu(); await profile('spinner', () => sleep(8000)); e = appCpu();
      result['spinner: cpu ms per s'] = (total(e) - total(c)) / 8;
      if (process.env.TV_BENCH_PROFILE) { const d = {}; for (const k in e) d[k] = (e[k] - c[k]) / 8; console.error('spinner by process', d); }
      await type('\x03');
    }
    done();
  } catch (err) { done(err?.stack || err); }
});
require('module')._load(path.join(ROOT, 'electron', 'main.js'), module, false);
