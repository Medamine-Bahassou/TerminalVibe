// Needs google-chrome. Run: node scripts/test-term-snapshot.mjs
// Runs app.js's real termScreen snapshot loop against a live xterm: colored text in, snapshot out, replayed into a
// second xterm, colors compared cell by cell.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require_tmp = () => join(tmpdir(), 'tv-snap-');
const R = new URL('..', import.meta.url).pathname.replace(/\/$/, ''); // repo root
const app = readFileSync(`${R}/app.js`, 'utf8');
const body = app.slice(app.indexOf('const start = Math.max(0, buf.length - 400)'), app.indexOf('// The modes a running full-screen app set'));
const page = `<script src="/vendor/xterm/xterm.js"></script><div id=a></div><div id=b></div><script>
window.onerror = (m) => { window.err = String(m); };
const a = new Terminal({ cols: 40, rows: 6 }), b = new Terminal({ cols: 40, rows: 6 }); a.open(document.getElementById('a')); b.open(document.getElementById('b'));
function snap(term) { const buf = term.buffer.active; ${body} return out; }
a.write('\\x1b[34mblue\\x1b[0m \\x1b[1;32mboldgreen\\x1b[0m \\x1b[38;5;208morange\\x1b[0m \\x1b[38;2;10;200;30mrgb\\x1b[0m \\x1b[41mredbg\\x1b[0m plain\\r\\n', () => {
  const text = snap(a);
  b.write(text, () => {
    const cell = (t, x) => { const c = t.buffer.active.getLine(0).getCell(x); return [c.getChars(), c.getFgColorMode(), c.getFgColor(), c.getBgColorMode(), c.getBgColor(), c.isBold()].join(','); };
    const xs = [0, 5, 15, 22, 26, 32];
    window.result = xs.map(x => ({ want: cell(a, x), got: cell(b, x) }));
    // The cursor and the screen must land where they were: short history and one past the 400-line cut.
    const screen = t => { const buf = t.buffer.active, rows = []; for (let y = 0; y < t.rows; y++) rows.push(buf.getLine(buf.viewportY + y).translateToString(true).replace(/ +$/, '')); return rows.join('|') + ' @' + buf.cursorY + ',' + buf.cursorX; };
    const check = (lines, name, done) => {
      const c = new Terminal({ cols: 40, rows: 6 }), d = new Terminal({ cols: 40, rows: 6 });
      c.open(document.body); d.open(document.body);
      c.write(Array.from({ length: lines }, (_, i) => 'line ' + i).join('\\r\\n') + '\\r\\n~ > ', () =>
        d.write(snap(c), () => { window.result.push({ want: name + ' ' + screen(c), got: name + ' ' + screen(d) }); done(); }));
    };
    check(10, 'short', () => check(450, 'long', () => { window.done = true; }));
  });
});
</script>`;
const srv = http.createServer((q, r) => { if (q.url === '/') { r.setHeader('Content-Type', 'text/html'); return r.end(page); } try { r.end(readFileSync(R + q.url)); } catch { r.statusCode = 404; r.end(); } }).listen(7697);
const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--remote-debugging-port=9341', `--user-data-dir=${mkdtempSync(require_tmp())}`, 'http://127.0.0.1:7697/'], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms)); await wait(4000);
const t = (await (await fetch('http://127.0.0.1:9341/json')).json()).find(t => t.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
const ask = () => new Promise(r => { ws.onmessage = e => r(JSON.parse(e.data).result.result.value); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'window.err ? JSON.stringify([{want: window.err, got: ""}]) : window.done ? JSON.stringify(window.result) : null', returnByValue: true } })); });
let res = null;
for (let i = 0; i < 30 && !res; i++) { res = await ask(); if (!res) await wait(500); }
if (!res) { console.log('FAIL: page never finished', await new Promise(r => { ws.onmessage = e => r(JSON.parse(e.data).result.result.value); ws.send(JSON.stringify({ id: 2, method: 'Runtime.evaluate', params: { expression: 'JSON.stringify(window.result)', returnByValue: true } })); })); chrome.kill(); process.exit(1); }
const rows = JSON.parse(res);
let ok = rows.length === 8;
for (const { want, got } of rows) { const same = want === got; ok &&= same; console.log(same ? 'ok  ' : 'BAD ', want, same ? '' : '-> ' + got); }
console.log(ok ? 'PASS: snapshot keeps colors, screen and cursor' : 'FAIL: snapshot differs');
chrome.kill(); srv.close(); process.exit(ok ? 0 : 1);
