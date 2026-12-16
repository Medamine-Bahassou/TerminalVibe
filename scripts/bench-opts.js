// Run with node scripts/bench-opts.js
// A/B micro-benchmarks for the low-perf optimization pass: each scenario runs
// the OLD algorithm and the NEW algorithm (copied faithfully from app.js
// before/after) on identical inputs, median of repeated trials. Measures
// algorithmic work only — not app FPS, and CPU here is whatever host runs it.
'use strict';
let sink = 0;
function bench(name, trials, fn) {
  fn(); // warmup
  const times = [];
  for (let i = 0; i < trials; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { name, ms: Math.round(times[trials >> 1] * 100) / 100 };
}
function report(label, oldMs, newMs) {
  const ratio = oldMs / newMs;
  console.log(label.padEnd(44) + ' old ' + String(Math.round(oldMs * 100) / 100).padStart(9) + 'ms  new ' +
    String(Math.round(newMs * 100) / 100).padStart(9) + 'ms  speedup ' + (Math.round(ratio * 100) / 100) + 'x');
}

// --- 1+2. learnTerminalOutputUsernames: ANSI strip + username learn per chunk
function oldLearn(data) {
  const visible = data.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[ -/]*[0-~])/g, '');
  for (const m of visible.matchAll(/(?:[A-Za-z]:[\\/]+Users[\\/]+|[\\/](?:home|Users)[\\/]+)([^\\/\s"'<>\x1b]{2,})/gi)) sink += m[1].length;
}
function newLearn(data) {
  if (!data.includes('/') && !data.includes('\\')) return;
  const visible = data.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[ -/]*[0-~])/g, '');
  for (const m of visible.matchAll(/(?:[A-Za-z]:[\\/]+Users[\\/]+|[\\/](?:home|Users)[\\/]+)([^\\/\s"'<>\x1b]{2,})/gi)) sink += m[1].length;
}
const tuiChunk = (() => {
  let s = '';
  for (let i = 0; i < 40; i++) s += '\x1b[H\x1b[2K\x1b[1m' + '─'.repeat(10) + ' building ' + i + ' ' + '▓'.repeat(40) + '\x1b[0m\r\n';
  return s;
})();
const pathChunk = Array.from({ length: 40 }, (_, i) => '\x1b[32m✓\x1b[0m /home/med/project/src/file' + i + '.ts updated\r\n').join('');
console.log('tui chunk has slash:', tuiChunk.includes('/'), '| path chunk has slash:', pathChunk.includes('/'));

// --- 3. bufferLazyOutput overflow trim under flood
function lazyRun(trimTo) {
  let buf = '';
  const chunk = 'x'.repeat(8191) + '\n';
  for (let i = 0; i < 4000; i++) {
    buf += chunk;
    if (buf.length > 262144) {
      let cut = buf.length - trimTo;
      const nl = buf.indexOf('\n', cut);
      if (nl !== -1) cut = nl + 1;
      buf = '\x1b[0m' + buf.slice(cut);
    }
  }
  return buf.length;
}

// --- 4. _lastUserTs recompute over a long transcript
const hist = [];
for (let s = 0; s < 20; s++) {
  const items = [];
  for (let j = 0; j < 500; j++) items.push({ role: j % 20 === 0 ? 'user' : 'assistant', ts: new Date(1700000000000 + (s * 500 + j) * 1000).toISOString(), text: 'hello world this is a message' });
  hist.push({ items });
}
function oldLast(mx) { return Math.max(mx, ...hist.flatMap(h => h.items).filter(m => m.role === 'user').map(m => Date.parse(m.ts) || 0)); }
function newLast(mx) { let v = mx; for (const h of hist) for (const m of h.items) if (m.role === 'user') { const t = Date.parse(m.ts) || 0; if (t > v) v = t; } return v; }
console.assert(oldLast(0) === newLast(0), 'lastUserTs mismatch');

// --- 5. Privacy scan gates (blur on, known username 'med', lines contain neither '@' nor 'med')
function fakeLine(text) {
  const cells = [...text].map(ch => ({ getWidth: () => 1, getChars: () => ch }));
  return { length: cells.length, isWrapped: false, getCell: x => cells[x] };
}
function termRow(line, r) {
  const row = { text: '', pos: [], wrapped: !!line.isWrapped };
  for (let x = 0; x < line.length; x++) {
    const c = line.getCell(x);
    if (c && c.getWidth() === 0) continue;
    const ch = c?.getChars() || ' ';
    row.text += ch; for (let k = 0; k < ch.length; k++) row.pos.push({ x: x + 1, y: r + 1 });
  }
  return row;
}
const scanText = ('the quick brown fox jumps over the lazy dog '.repeat(5)).slice(0, 200);
const scanLines = Array.from({ length: 50 }, () => fakeLine(scanText));
const userTest = /(?<![\w.-])(?:med)(?![\w.-])/i;
function oldScan() {
  for (let y = 0; y < scanLines.length; y++) { // learn pass (old: every line regexed)
    for (const m of scanText.matchAll(/(?:[A-Za-z]:[\\/]+Users[\\/]+|[\\/](?:home|Users)[\\/]+)([^\\/\s"'<>\x1b]{2,})/gi)) sink += m[1].length;
  }
  for (let y = 0; y < scanLines.length; y++) { // match pass (old: usernames on ⇒ termRow always built)
    const text = scanText;
    if (!text.includes('@') && !true) continue;
    sink += termRow(scanLines[y], y).text.length;
  }
}
function newScan() {
  for (let y = 0; y < scanLines.length; y++) { // learn pass (new: slash gate)
    const lt = scanText;
    if (lt && (lt.includes('/') || lt.includes('\\'))) {
      for (const m of lt.matchAll(/(?:[A-Za-z]:[\\/]+Users[\\/]+|[\\/](?:home|Users)[\\/]+)([^\\/\s"'<>\x1b]{2,})/gi)) sink += m[1].length;
    }
  }
  for (let y = 0; y < scanLines.length; y++) { // match pass (new: skip termRow when no '@' and no username)
    const text = scanText;
    if (!text.includes('@') && !userTest.test(text)) continue;
    sink += termRow(scanLines[y], y).text.length;
  }
}
// Correctness of the new gate (must NOT skip these):
console.assert(!('a@b.co'.includes('@') && !userTest.test('a@b.co')) === false, 'email line must not be skipped');
console.assert(userTest.test('hello med there'), 'username line must not be skipped');
console.assert(!userTest.test(scanText), 'plain line must be skippable');

const TRIALS = 5;
report('learn gate, TUI chunk (no slash)', bench('a', TRIALS, () => { for (let i = 0; i < 20000; i++) oldLearn(tuiChunk); }).ms, bench('b', TRIALS, () => { for (let i = 0; i < 20000; i++) newLearn(tuiChunk); }).ms);
report('learn gate, path chunk (has slash)', bench('c', TRIALS, () => { for (let i = 0; i < 20000; i++) oldLearn(pathChunk); }).ms, bench('d', TRIALS, () => { for (let i = 0; i < 20000; i++) newLearn(pathChunk); }).ms);
report('lazy buffer trim under flood (4000x8KB)', bench('e', TRIALS, () => lazyRun(262144)).ms, bench('f', TRIALS, () => lazyRun(131072)).ms);
console.log('lazy buffer retained bytes: old ~262144+, new ~131072+ (trim target)');
report('lastUserTs over 10k items', bench('g', TRIALS, () => { for (let i = 0; i < 500; i++) sink += oldLast(0) & 1; }).ms, bench('h', TRIALS, () => { for (let i = 0; i < 500; i++) sink += newLast(0) & 1; }).ms);
report('privacy scan, 50 plain lines (blur on)', bench('i', TRIALS, () => { for (let i = 0; i < 300; i++) oldScan(); }).ms, bench('j', TRIALS, () => { for (let i = 0; i < 300; i++) newScan(); }).ms);
console.log('sink (anti-DCE):', sink);
