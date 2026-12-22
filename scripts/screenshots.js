// Takes every README screenshot from the real app and writes them to screenshots/.
//   node scripts/screenshots.js                 # all of them
//   node scripts/screenshots.js usage settings  # only these
// Runs on a throwaway HOME with a made-up project ("acme-web", by Ada), stub agent CLIs and canned GitHub / usage
// answers, so no real account, path or chat can end up in a picture. Linux with KWin (off-screen) and ImageMagick.
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'screenshots');
const W = 1440, H = 900, SCALE = 1.5, WEB = 5173;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const CARD_OLD = `export function PricingCard({ plan }: { plan: Plan }) {
  return (
    <article className="card">
      <h2>{plan.name}</h2>
      <p className="price">{formatPrice(plan.monthly)}</p>
      <a className="cta" href={\`/checkout/\${plan.id}\`}>Start free</a>
    </article>
  );
}
`;
const CARD = `import { useState } from 'react';
import { formatPrice } from '../lib/format';

type Plan = { id: string; name: string; monthly: number };

export function PricingCard({ plan }: { plan: Plan }) {
  const [yearly, setYearly] = useState(false);
  const price = yearly ? plan.monthly * 10 : plan.monthly;

  return (
    <article className="card">
      <h2>{plan.name}</h2>
      <button
        className="toggle"
        aria-pressed={yearly}
        onClick={() => setYearly(v => !v)}
      >
        {yearly ? 'Billed yearly' : 'Billed monthly'}
      </button>
      <p className="price">{formatPrice(price)}</p>
      <a className="cta" href={\`/checkout/\${plan.id}\`}>Start free</a>
    </article>
  );
}
`;
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Acme: Simple pricing</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#f7f5f0;color:#1b1a17}
header{display:flex;align-items:center;gap:22px;padding:16px 28px;border-bottom:1px solid #e3dfd5}header b{font-size:17px;margin-right:auto}
header a{color:#5d594f;text-decoration:none}main{padding:34px 28px}h1{font-size:34px;line-height:1.15;margin:0 0 6px;letter-spacing:-.02em}
main>p{color:#5d594f;margin:0 0 20px}.sw{display:inline-flex;border:1px solid #d6d1c4;border-radius:9px;padding:3px;margin-bottom:20px}
.sw span{padding:5px 13px;border-radius:7px;color:#5d594f}.sw .on{background:#1b1a17;color:#fff}
.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px}.c{border:1px solid #e3dfd5;background:#fff;border-radius:14px;padding:20px}
.c.t{background:#1b1a17;color:#f7f5f0;border-color:#1b1a17}.c h2{font-size:15px;margin:0}.p{font-size:30px;font-weight:650;margin:4px 0 8px}.p small{font-size:14px;font-weight:400;opacity:.65}
ul{padding-left:18px;margin:0 0 16px;opacity:.85}.b{display:inline-block;background:#e4572e;color:#fff;border-radius:8px;padding:7px 14px;text-decoration:none}</style>
<header><b>Acme</b><a href="/">Product</a><a href="/pricing">Pricing</a><a href="/docs">Docs</a></header><main><h1>Simple pricing</h1><p>Start free. Upgrade when your team grows.</p>
<div class="sw"><span>Monthly</span><span class="on">Yearly</span></div><div class="g">
<section class="c"><h2>Starter</h2><div class="p">$0</div><ul><li>3 projects</li><li>Community support</li></ul><a class="b" href="#">Get started</a></section>
<section class="c t"><h2>Team</h2><div class="p">$240<small> / year</small></div><ul><li>Unlimited projects</li><li>Preview deploys</li></ul><a class="b" href="#">Start free</a></section>
<section class="c"><h2>Business</h2><div class="p">$790<small> / year</small></div><ul><li>Single sign-on</li><li>Audit log</li></ul><a class="b" href="#">Start free</a></section></div></main>
<script>document.title = { '/pricing': 'Pricing', '/docs': 'Documentation', '/changelog': 'Changelog', '/checkout/team': 'Checkout' }[location.pathname] + ' · Acme'; console.log('[acme] pricing loaded', { plans: 3, billing: 'yearly' })</script></html>`;
const SERVER = `const http = require('http'), page = ${JSON.stringify(PAGE)};
http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(page);
  if (!/favicon|\\.well-known/.test(q.url)) console.log('  \\x1b[2m' + new Date().toTimeString().slice(0, 8) + '\\x1b[0m GET ' + q.url + ' \\x1b[32m200\\x1b[0m');
}).listen(${WEB}, '127.0.0.1', () => console.log('\\n  \\x1b[1;32mACME\\x1b[0m dev server ready\\n\\n  \\x1b[32m➜\\x1b[0m  Local: \\x1b[36mhttp://localhost:${WEB}/\\x1b[0m\\n'));`;
const TEST = `const g = s => '\\x1b[32m' + s + '\\x1b[0m', d = s => '\\x1b[2m' + s + '\\x1b[0m';
console.log('\\n ' + g('✓') + ' src/lib/format.test.ts ' + d('(4 tests)') + '\\n ' + g('✓') + ' src/components/PricingCard.test.tsx ' + d('(5 tests)') + '\\n ' + g('✓') + ' src/routes/checkout.test.tsx ' + d('(3 tests)') + '\\n\\n Test files  ' + g('3 passed') + '\\n      Tests  ' + g('12 passed') + '\\n');`;
const OPENUI = `The toggle is in and all 12 tests pass. Here is how the plans compare, and what is left to decide before release:

\`\`\`openui
root = Card([head, chart, form])
head = CardHeader("Yearly revenue per plan", "Projected from last quarter's sign-ups, in thousands of dollars")
chart = BarChart(["Q1", "Q2", "Q3", "Q4"], [Series("Monthly billing", [42, 48, 51, 55]), Series("Yearly billing", [38, 57, 69, 84])], "grouped")
form = Form("release", Buttons([Button("Release it", Action([@ToAssistant("Release with these settings")]), "primary"), Button("Keep as draft", Action([@ToAssistant("Keep it as a draft")]), "secondary")]), [discount, def])
discount = FormControl("Yearly discount", Chips("discount", "single", [ChipItem("10", "10%"), ChipItem("17", "2 months free"), ChipItem("25", "25%")], {}, "17"))
def = FormControl("Selected by default", Chips("default", "single", [ChipItem("monthly", "Monthly"), ChipItem("yearly", "Yearly")], {}, "yearly"))
\`\`\``;

function build(home) {
  const w = (file, text, mode) => { const f = path.join(home, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode }); };
  const web = path.join(home, 'code/acme-web'), api = path.join(home, 'code/acme-api'), now = Date.now();
  w('.bashrc', `PS1='\\[\\e[34m\\]\\w\\[\\e[0m\\] \\[\\e[32m\\]❯\\[\\e[0m\\] '\nexport PATH="$HOME/bin:$PATH"\nHISTFILE=\n`);
  w('.npmrc', 'loglevel=silent\nupdate-notifier=false\n');
  w('.gitconfig', '[user]\n name = Ada\n email = ada@example.com\n[init]\n defaultBranch = main\n[core]\n pager = cat\n[advice]\n detachedHead = false\n');
  w('.config/nvim/init.lua', 'vim.o.number=true vim.o.termguicolors=true vim.o.shortmess="I" vim.o.laststatus=2 vim.o.swapfile=false vim.cmd.colorscheme("habamax") vim.api.nvim_set_hl(0,"Normal",{bg="none"})\n');
  // Stubs: the pickers list these agents, and nothing real can start.
  for (const bin of ['claude', 'codex', 'agy', 'opencode']) w(`bin/${bin}`, '#!/bin/sh\n[ "$1" = --version ] && echo 1.0.0\nexit 0\n', 0o755);
  w('code/acme-web/package.json', JSON.stringify({ name: 'acme-web', private: true, scripts: { dev: 'node server.js', test: 'node test.js', build: 'node build.js' } }, null, 2));
  w('code/acme-web/server.js', SERVER); w('code/acme-web/test.js', TEST);
  w('code/acme-web/src/lib/format.ts', `export const formatPrice = (n: number) =>\n  n === 0 ? 'Free' : \`$\${n}\`;\n`);
  w('code/acme-web/src/components/PricingCard.tsx', CARD_OLD);
  w('code/acme-api/main.py', 'print("ok")\n');
  const git = (cwd, args, ago = 0) => { const at = new Date(now - ago).toISOString(); cp.execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }); };
  for (const [dir, name] of [[web, 'web'], [api, 'api']]) {
    git(dir, ['init']); git(dir, ['remote', 'add', 'origin', `https://github.com/acme/${name}.git`]);
    git(dir, ['add', '-A']); git(dir, ['commit', '-m', 'Initial scaffold'], 6 * DAY);
    git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  }
  git(web, ['checkout', '-b', 'feat/yearly-billing']);
  git(web, ['commit', '--allow-empty', '-m', 'Add price formatting helper'], 5 * HOUR);
  w('code/acme-web/src/components/PricingCard.tsx', CARD);

  // One Claude Code conversation as a transcript; the app finds, parses and renders it like any other.
  const t0 = now - 14 * MIN, sid = '11111111-2222-4333-8444-000000000001', rows = [];
  let n = 0;
  const row = (type, content, extra) => rows.push({ sessionId: sid, cwd: web, uuid: 'u' + n, type, timestamp: new Date(t0 + n++ * 9000).toISOString(), message: { role: type, ...(type === 'assistant' ? { model: 'claude-opus-5-6' } : {}), content }, ...extra });
  const tool = (id, name, input, output, toolUseResult) => { row('assistant', [{ type: 'tool_use', id, name, input }]); row('user', [{ type: 'tool_result', tool_use_id: id, content: output }], toolUseResult && { toolUseResult }); };
  const card = path.join(web, 'src/components/PricingCard.tsx');
  row('user', 'Add a yearly billing toggle to the pricing card. Yearly should cost 10x the monthly price.');
  row('assistant', [{ type: 'text', text: 'I’ll read the card and its price helper first.' }]);
  tool('t1', 'Read', { file_path: card }, CARD_OLD);
  tool('t2', 'Grep', { pattern: 'formatPrice', path: web }, 'src/lib/format.ts\nsrc/components/PricingCard.tsx');
  const a = CARD_OLD.trimEnd().split('\n'), b = CARD.trimEnd().split('\n');
  tool('t3', 'Edit', { file_path: card, old_string: CARD_OLD, new_string: CARD }, 'Updated.', { filePath: card, structuredPatch: [{ oldStart: 1, oldLines: a.length, newStart: 1, newLines: b.length,
    lines: [...b.slice(0, 5).map(l => '+' + l), ' ' + b[5], ...b.slice(6, 9).map(l => '+' + l), ' ' + a[1], ' ' + a[2], ' ' + a[3], ...b.slice(12, 19).map(l => '+' + l), '-' + a[4], '+' + b[19], ...a.slice(5).map(l => ' ' + l)] }] });
  tool('t4', 'Bash', { command: 'npm test', description: 'Run the test suite' }, 'Test files  3 passed\nTests  12 passed');
  row('assistant', [{ type: 'text', text: 'The pricing card now has a **yearly billing** toggle.\n\n- The button switches between *Billed monthly* and *Billed yearly*, and yearly costs `plan.monthly * 10`.\n- It sets `aria-pressed`, so screen readers announce the state.\n\nAll 12 tests pass.' }]);
  row('user', 'Compare the plans for me and ask what you still need before we release.');
  row('assistant', [{ type: 'text', text: OPENUI }]);
  w(`.claude/projects/${web.replace(/[^a-zA-Z0-9]/g, '-')}/${sid}.jsonl`, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

  const chat = (id, title, harness, cwd, branch, ago, session) => ({ id, label: title, cwd, threadHistory: true, toolProvider: harness,
    chat: { title, storeId: id, cwd, branch, createdAt: now - ago, lastAt: now - ago, segments: [{ harness, sessionId: session || `none-${id}`, cwd, since: now - ago - 1000, used: true }] } });
  const group = (id, ...terminals) => ({ type: 'group', id, activeTermId: terminals[0].id, history: [], terminals });
  const split = (id, direction, sizes, ...children) => ({ type: 'split', id, direction, sizes, children });
  const term = (id, label, cwd = web) => ({ id, label, cwd, pinLabel: true });
  const ws = (id, label, layout, active, extra) => ({ id, label, layout, activeTermId: active, ...extra });
  const main = () => chat('chat-main', 'Yearly billing toggle', 'claude', web, 'feat/yearly-billing', 15 * MIN, sid);
  const state = {
    activeWsId: 'w1', theme: 'graphite', colorScheme: 'dark', sidebarExpanded: true, sidebarWidth: 190, folders: [], sideOrder: ['w1', 'w2', 'w3'].map(id => ({ t: 'ws', id })),
    streamerSettings: { enabled: false, emails: true, usernames: true },
    workspaces: [
      ws('w1', 'acme-web', split('s1', 'row', [54, 46], group('g1', main()),
        split('s2', 'column', [62, 38], group('g2', { id: 'web', type: 'browser', label: 'Acme', url: `http://localhost:${WEB}/pricing` }), group('g3', term('dev', 'dev server'), term('test', 'tests')))), 'chat-main'),
      ws('w2', 'editor', split('s3', 'row', [58, 42], group('g4', term('nvim', 'editor')), split('s4', 'column', [50, 50], group('g5', term('git', 'git')), group('g6', term('sh', 'shell')))), 'nvim'),
      ws('w3', 'acme-api', group('g7', term('api', 'api', api)), 'api'),
    ],
    closedThreads: [
      chat('c1', 'Rate limit the /v1/orders endpoint', 'codex', api, 'main', 2 * HOUR), chat('c2', 'Fix the flaky checkout test', 'claude', web, 'fix/checkout-test', 5 * HOUR),
      chat('c3', 'Why does the webhook retry twice?', 'opencode', api, 'main', DAY), chat('c4', 'Draft the release notes for 2.4', 'antigravity', web, 'main', 2 * DAY),
    ],
  };
  w('.terminalvibe/profiles.json', JSON.stringify({ active: 'work', default: 'work', profiles: [{ id: 'work', name: 'Work', avatar: '' }, { id: 'personal', name: 'Personal', avatar: '' }] }));
  w('.terminalvibe/profiles/work.json', JSON.stringify(state)); w('.terminalvibe/profiles/personal.json', '{}');
}

if (!process.versions.electron) {
  (async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-shots-')), home = path.join(tmp, 'home/ada'), sock = 'tv-shots-' + process.pid;
    let kwin, server;
    try {
      build(home);
      const env = { HOME: home, USER: 'ada', LOGNAME: 'ada', USERPROFILE: home, SHELL: '/bin/bash', LANG: 'en_US.UTF-8', TERM: 'xterm-256color', PATH: `${home}/bin:/usr/bin:/bin`, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        XDG_CONFIG_HOME: path.join(home, '.config'), WAYLAND_DISPLAY: sock, TV_DEV_PORT: String(21000 + Math.floor(Math.random() * 20000)), TV_SHOTS: process.argv.slice(2).join(',') };
      // Off the session bus: on exit a second KWin there deactivates the real one's global shortcuts (Alt+Tab, Meta).
      kwin = cp.spawn('kwin_wayland', ['--virtual', '--width', String(W * SCALE), '--height', String(H * SCALE), '--no-lockscreen', '--socket', sock], { stdio: 'ignore', env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:', XDG_CONFIG_HOME: path.join(tmp, 'kwin') } });
      server = cp.spawn(process.execPath, [path.join(ROOT, 'electron/dev-server.js')], { stdio: 'ignore', env: { ...process.env, APP_PORT: env.TV_DEV_PORT } });
      await sleep(2500);
      const app = cp.spawn(require('electron'), [__filename, '--no-sandbox', '--ozone-platform=wayland', '--force-device-scale-factor=' + SCALE], { stdio: ['ignore', 'inherit', process.env.VERBOSE ? 'inherit' : 'ignore'], env });
      process.exitCode = await new Promise(r => app.on('exit', code => r(code ?? 1)));
    } finally { server?.kill(); kwin?.kill(); await sleep(500); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  })();
  return;
}

// ── inside Electron ──
const { app, BrowserWindow, ipcMain, nativeTheme, webContents } = require('electron');
nativeTheme.themeSource = 'dark'; // DevTools follow it
const now = Date.now(), iso = ago => new Date(now - ago).toISOString();
const pull = (repo, number, title, login, headRefName, ago, extra) => ({ repo: 'acme/' + repo, number, title, url: `https://github.com/acme/${repo}/pull/${number}`, author: { login }, headRefName, isDraft: false, createdAt: iso(ago * 2), updatedAt: iso(ago), labels: [], ...extra });
const PULLS = [
  pull('web', 212, 'Add yearly billing to the pricing page', 'ada', 'feat/yearly-billing', 12 * MIN, { labels: [{ name: 'feature' }], reviewDecision: 'APPROVED' }),
  pull('api', 88, 'Rate limit the /v1/orders endpoint', 'grace', 'orders-rate-limit', 2 * HOUR, { labels: [{ name: 'security' }], reviewDecision: 'CHANGES_REQUESTED' }),
  pull('web', 209, 'Fix the flaky checkout test', 'ada', 'fix/checkout-test', 5 * HOUR, { labels: [{ name: 'bug' }, { name: 'tests' }] }),
  pull('web', 205, 'Move the docs search to the edge', 'linus', 'docs-search', DAY, { isDraft: true, labels: [{ name: 'performance' }] }),
  pull('api', 85, 'Retry webhooks with backoff', 'grace', 'webhook-backoff', 2 * DAY, { labels: [{ name: 'bug' }], reviewDecision: 'APPROVED' }),
  pull('web', 198, 'Update the brand colors in emails', 'ada', 'email-colors', 4 * DAY),
];
const limits = () => ({
  claude: { plan: 'max', email: 'ada@example.com', windows: [{ label: 'Session', used: 38, resetsAt: now + 2.6 * HOUR, mins: 300 }, { label: 'Weekly', used: 52, resetsAt: now + 3.2 * DAY, mins: 10080 }] },
  codex: { plan: 'plus', email: 'ada@example.com', windows: [{ label: 'Session', used: 21, resetsAt: now + 3.4 * HOUR, mins: 300 }, { label: 'Weekly', used: 64, resetsAt: now + 2.1 * DAY, mins: 10080 }] },
});
const usageRecords = () => {
  const out = [];
  for (let d = 0; d < 30; d++) [['claude', 'claude-opus-5-5', 1], ['claude', 'claude-sonnet-5-5', .6], ['codex', 'gpt-6-sol', .8]].forEach(([provider, model, k], i) => {
    const busy = k * ([.25, .2][(d + 2) % 7] || 1) * (1 + .5 * Math.sin(d * 1.7 + i * 2)) * 1e5;
    out.push({ ts: now - d * DAY - 1000, env: 'local', provider, model, session: `${provider}${d}${i % 2}`, input: busy * 3 | 0, cacheRead: busy * 90 | 0, cw5: busy * 6 | 0, cw1: 0, output: busy * 2 | 0 });
  });
  return out;
};
const canned = {
  'usage:limits': limits,
  'usage:stats': (_e, view) => ({ envs: [{ id: 'local', label: 'This computer' }], pricing: { source: 'built-in', at: 0 }, ...require('../electron/usage-stats').summarize(usageRecords(), view || {}) }),
  'github:all-pull-requests': () => ({ me: 'ada', repos: ['acme/api', 'acme/web'], pulls: PULLS, errors: [] }),
  'git:pull-requests': () => ({ pulls: [{ number: 212, title: PULLS[0].title, url: PULLS[0].url, draft: false }] }),
  'providers:check-updates': () => [],
};
// Background rows come from the whole machine: only the demo's own processes may be in a picture.
const ours = pid => { try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`HOME=${os.homedir()}`); } catch { return false; } };
const wrapped = { 'tasks:list': fn => async (...a) => { const r = await fn(...a); return { ...r, tasks: r.tasks.filter(t => t.self || ours(t.pid)) }; } };
const handle = ipcMain.handle;
ipcMain.handle = function (channel, fn) { return handle.call(this, channel, canned[channel] || wrapped[channel]?.(fn) || fn); };
require('../electron/main.js');
ipcMain.handle = handle;

const only = (process.env.TV_SHOTS || '').split(',').filter(Boolean);
const fail = err => { console.error('FAIL', err?.stack || err); console.log('FAIL: ' + (err?.message || err)); app.exit(1); };
setTimeout(() => fail('timeout'), 150000);
app.whenReady().then(async () => {
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(50);
    win.setMinimumSize(W, H); win.maximize();
    const wc = win.webContents, js = code => wc.executeJavaScript(code, true);
    const until = async (code, ms = 15000) => { for (const end = Date.now() + ms; ;) { if (await js(code).catch(() => 0)) return; if (Date.now() > end) throw Error('waited too long for ' + code); await sleep(50); } };
    const key = (k, mods = {}) => js(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key: k, bubbles: true, cancelable: true, ...mods })})); 1`);
    const chord = k => key(k, { ctrlKey: true, shiftKey: true });
    const click = sel => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw Error('missing: ' + ${JSON.stringify(sel)}); e.click(); return 1; })()`);
    const clickText = (sel, text) => js(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.includes(${JSON.stringify(text)}) && e.getClientRects().length); if (!e) throw Error('missing: ' + ${JSON.stringify(sel + ' ' + text)}); e.click(); return 1; })()`);
    const type = (id, text) => js(`window.electronAPI.terminalWrite({ id: '${id}', data: ${JSON.stringify(text)} }); 1`);
    const workspace = async i => { await key(String(i), { altKey: true, code: 'Digit' + i }); await sleep(900); };
    const activate = async id => { await js(`(() => { const e = document.querySelector('.tg-tab[data-termid="${id}"]'); for (const t of ['mousedown', 'mouseup', 'click']) e.dispatchEvent(new MouseEvent(t, { bubbles: true, button: 0 })); return 1; })()`); await sleep(300); };
    const maximize = async id => { await activate(id); await chord('M'); await sleep(900); };
    const page = () => webContents.getAllWebContents().find(w => w.getType() === 'webview');
    const visit = async url => { // again when the app's own retry of a server that was down cancels it
      for (let i = 0; ; i++) try { return await page().loadURL(`http://localhost:${WEB}${url}`); } catch (err) { if (i > 5) throw err; await sleep(400); }
    };
    const taken = [];
    const shot = async (name, over) => {
      await js(`document.getElementById('app-ui-tooltip')?.remove(); 1`);
      await sleep(450);
      const file = path.join(OUT, name + '.png');
      fs.writeFileSync(file, (await wc.capturePage()).toPNG());
      if (over) { // a native view (docked DevTools) paints above the page: lay it where the window shows it
        const layer = file + '.view.png';
        fs.writeFileSync(layer, (await over.wc.capturePage()).toPNG());
        cp.execFileSync('magick', [file, '(', layer, '-resize', `${Math.round(over.width * SCALE)}x${Math.round(over.height * SCALE)}!`, ')', '-geometry', `+${Math.round(over.x * SCALE)}+${Math.round(over.y * SCALE)}`, '-composite', file]);
        fs.unlinkSync(layer);
      }
      taken.push([name, file]);
    };

    let failed = 0;
    // One picture each; a step that breaks is reported and the rest still run.
    const step = async (name, fn) => {
      if (only.length && !only.includes(name)) return;
      try { await fn(); } catch (err) { failed++; console.log(`FAIL ${name}: ${err.message}`); }
      for (let i = 0; i < 2; i++) { await key('Escape'); await sleep(250); }
    };
    await until(`document.querySelector('.thr-flow')?.querySelectorAll('.thr-msg').length > 1 && document.getElementById('splash')?.classList.contains('hide')`);
    await sleep(1500);
    await type('dev', 'npm run dev\r');
    for (let i = 0; !await fetch(`http://localhost:${WEB}/favicon.ico`).catch(() => 0); i++) { if (i > 100) throw Error('the demo server did not start'); await sleep(100); }
    for (const url of ['/checkout/team', '/changelog', '/docs', '/pricing']) { await visit(url); await sleep(300); }
    await click('#btn-threads'); await sleep(1500);
    await step('workspace', () => shot('workspace'));
    await maximize('chat-main');
    await step('chat', async () => { await clickText('#sbr-thread summary, .thr-flow summary', 'Worked for'); await js(`document.querySelectorAll('.thr-flow, .thr-flow *').forEach(e => { if (e.scrollTop) e.scrollTop = 0; }); 1`); await shot('chat'); });
    await step('review', async () => { await click('.thr-changes .thr-diff-btn:last-child'); await until(`document.querySelector('.gdv-file-head')`); await click('.gdv-file-head'); await shot('review'); });
    await maximize('chat-main');
    await step('usage', async () => { await click('#ts-usage'); await sleep(800); await shot('usage'); });
    await step('limits', async () => { await click('#ts-usage'); await clickText('[data-act="tab"]', 'Limits'); await shot('limits'); });
    await step('pull-requests', async () => { await click('#ts-pulls'); await shot('pull-requests'); });
    await step('task-manager', async () => { await click('#btn-servers'); await sleep(2500); await shot('task-manager'); });
    await step('command-palette', async () => { await chord('K'); await shot('command-palette'); });
    await step('appearance', async () => { await key(',', { ctrlKey: true }); await sleep(600); await click('.settings-cat-btn[data-cat="appearance"]'); await shot('appearance'); });
    await step('secrets', async () => { // asked for over the control server, as an agent does
      const dir = path.join(os.homedir(), '.terminalvibe/control'), { url, token } = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.startsWith('instance-'))), 'utf8'));
      fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ method: 'secret-request', params: { paneId: 'chat-main', name: 'STRIPE_TEST_KEY', reason: 'Needed to run the checkout tests against Stripe test mode.' } }) }).catch(() => {});
      await until(`document.getElementById('secret-request-overlay').open`); await shot('secrets'); await click('#sr-deny');
    });
    await maximize('web');
    await step('history', async () => { wc.send('browser:history', page().id); await shot('history'); wc.send('browser:history', page().id); });
    await step('devtools', async () => {
      wc.send('browser:devtools-toggle', page().id); await sleep(4000);
      const view = webContents.getAllWebContents().find(w => w.getURL().startsWith('devtools://')), r = await js(`(() => { const r = document.querySelector('.browser-devtools').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
      await shot('devtools', { wc: view, ...r }); wc.send('browser:devtools-toggle', page().id);
    });
    await maximize('web');
    await step('editor', async () => { await workspace(2); await type('nvim', 'nvim src/components/PricingCard.tsx\r'); await type('git', 'git log --format="%h %an <%ae> %s"\r'); await type('sh', 'clear; npm test\r'); await sleep(2000); await shot('editor'); });
    await step('streamer-mode', async () => { await click('#set-streamer-mode'); await type('git', 'clear; echo /home/ada/code/acme-web; git log --format="%h %an <%ae> %s"\r'); await sleep(1500); await shot('streamer-mode'); });
    await step('profiles', async () => { await chord('P'); await shot('profiles'); });
    // Flat UI: 256 colors look the same at a third of the size. Last, so it neither slows the app down nor shows in it.
    await Promise.all([0, 1, 2, 3].map(async () => {
      for (let t; (t = taken.shift());) {
        await new Promise((ok, no) => cp.execFile('magick', [t[1], '-strip', '-dither', 'None', '-colors', '256', 'PNG8:' + t[1]], err => err ? no(err) : ok()));
        console.log(t[0], fs.statSync(t[1]).size >> 10, 'KB');
      }
    }));
    app.exit(failed ? 1 : 0);
  } catch (err) { fail(err); }
});
