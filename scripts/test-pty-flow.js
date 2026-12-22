const assert = require('node:assert/strict');
const { createPtyFlow, onPtyText, HIGH, LOW } = require('../electron/pty-flow');
delete globalThis.navigator; // Node 21+ defines one, and xterm then takes this for a browser
globalThis.self = globalThis.window = globalThis;
const { Terminal } = require('xterm');

const fakePty = () => {
  const p = { paused: false, pause() { p.paused = true; }, resume() { p.paused = false; } };
  return p;
};
const text = n => 'x'.repeat(n);

function flowControl() {
  // keepLines unknown: nothing is skipped, the PTY is paused as soon as the renderer is a full window behind.
  const pty = fakePty(), out = [], flow = createPtyFlow(pty, { send: d => out.push(d) });
  flow.data('a');
  assert.deepEqual(out, ['a'], 'the first chunk goes out at once');
  flow.data(text(HIGH));
  assert.equal(pty.paused, false, 'a full window keeps the PTY running');
  flow.data('b');
  assert.equal(pty.paused, true, 'past it the PTY is paused');
  assert.equal(out.join('').length, HIGH + 1, 'and nothing more is sent');
  flow.ack(HIGH - LOW);
  assert.equal(pty.paused, true, 'stays paused until the backlog is below the low watermark');
  flow.ack(10);
  assert.equal(pty.paused, false, 'resumes once the renderer has caught up');
  assert.equal(out.join(''), 'a' + text(HIGH) + 'b', 'nothing lost, in order');
  flow.ack(NaN); flow.ack(-5); flow.ack(10 * HIGH);
  flow.data(text(HIGH)); flow.end();
  assert.equal(out.join('').length, 2 * HIGH + 2, 'extra acks never drive the backlog negative; end() hands over the rest');
}

async function lostAcks() { // window closed mid-flood: the PTY must not stay paused forever
  const pty = fakePty(), flow = createPtyFlow(pty, { send() {}, stallMs: 20 });
  flow.data(text(HIGH + 1)); flow.data('b');
  assert.equal(pty.paused, true);
  await new Promise(r => setTimeout(r, 60));
  assert.equal(pty.paused, false, 'a stalled PTY resumes on its own');
  flow.stop();
}

// Skipping: whatever is dropped, the terminal must end up exactly as if it had parsed every byte. Random streams (plain
// floods mixed with everything a program can print, cut at random places) go through the flow with a slow renderer and
// straight into a second xterm; every cell, colour, wrap flag, cursor and title is compared.
function random(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function stream(rnd, size) {
  const pick = a => a[Math.floor(rnd() * a.length)], int = n => Math.floor(rnd() * n);
  const plain = [
    i => `line ${i} the quick brown fox\r\n`,
    i => `\x1b[3${int(8)}mok ${i}\x1b[0m built \x1b[1;4${int(8)}mfile-${i}\x1b[m\r\n`,
    i => `\x1b[38;5;${int(256)}m${'▓'.repeat(int(12))} ${i}\r\n`, // colour left on across lines
    i => `\x1b[48;2;${int(255)};20;30m bg stays on ${i}\r\n\x1b[0m`,
    i => `${i}\t${'宽字'.repeat(int(5))} 🚀 e\u0301\r\n`,
    i => `10%\r50%\r100% ${i}\r\n`,
    i => 'wrap '.repeat(int(40)) + i + '\r\n',
    () => '\r\n',
  ];
  const special = [
    () => `\x1b[${1 + int(6)};${1 + int(30)}Hmoved`, () => '\x1b[2K\x1b[A', () => '\x1b[2J\x1b[H', () => `\x1b]0;title ${int(1e6)}\x07`,
    () => '\x1b]8;;https://a.b/c\x1b\\link\x1b]8;;\x1b\\ ', () => '\x1bPq#0;2;0;0;0\r\n~~@@\x1b\\', () => 'ab\b\bcd', () => '\x1b[?1049h', () => '\x1b[?1049l',
    () => 'no carriage return\nnext\n', () => '\x1b7\x1b[5;1Hsaved\x1b8', () => '\x1b[2;6r\x1b[6;1H', () => '\x1b[r\x1b[8;1H', () => '\x1b(0lqqk\x1b(B', () => '\x1b[4h\x1b[4l', () => '\x0c', () => '\x1bM',
  ];
  let out = '', rare = pick([0, 0.00005, 0.0005, 0.02]), i = 0;
  while (out.length < size) out += rnd() < rare ? pick(special)() : (rnd() < 0.7 ? plain[int(2)] : pick(plain))(i++);
  return out;
}
const newTerm = scrollback => { const t = new Terminal({ cols: 60, rows: 8, scrollback, allowProposedApi: true }); t.titles = []; t.onTitleChange(x => t.titles.push(x)); return t; };
const write = (t, d) => new Promise(r => t.write(d, r));
function state(t) {
  const { buffers } = t._core, dump = b => ({ x: b.x, y: b.y, ybase: b.ybase, top: b.scrollTop, bottom: b.scrollBottom,
    lines: Array.from({ length: b.lines.length }, (_, i) => { const l = b.lines.get(i); return [l.isWrapped, Buffer.from(l._data.slice(0, l.length * 3).buffer).toString('base64'), JSON.stringify(l._combined)]; }) });
  return { active: buffers.active === buffers.alt ? 'alt' : 'normal', normal: dump(buffers.normal), alt: dump(buffers.alt), titles: t.titles };
}
async function sameScreen(seed, data) {
  const rnd = random(seed), scrollback = [20, 200, 1500][seed % 3];
  data ??= stream(rnd, 1200000);
  const direct = newTerm(scrollback), viaFlow = newTerm(scrollback);
  await write(direct, data);
  const pty = fakePty(), queue = [], speed = [0, 0.01, 0.04, 0.1][seed % 4]; let sent = 0; // from a stuck renderer to one that nearly keeps up
  const flow = createPtyFlow(pty, { send: d => { sent += d.length; queue.push(d); }, keepLines: () => 8 + scrollback + 1 });
  const renderOne = async () => { const d = queue.shift(); if (d === undefined) return; await write(viaFlow, d); flow.ack(d.length); };
  for (let at = 0; at < data.length;) {
    const n = 1 + Math.floor(rnd() * (rnd() < 0.2 ? 12 : 8000));
    flow.data(data.slice(at, at += n));
    while (pty.paused) await renderOne();
    if (rnd() < speed) await renderOne();
  }
  flow.end();
  while (queue.length) await renderOne();
  assert.deepEqual(state(viaFlow), state(direct), `seed ${seed}: the terminal differs after skipping`);
  return sent / data.length;
}

// The last colour code of a flood sits on the edge of what a catch-up sends (4 batches); the lines after it are dropped.
async function cutColour(shift) {
  const line = 'plain line without colours\r\n', first = 1 + 4 * 32768, edge = first + 4 * 32768 - shift;
  const data = line.repeat(Math.ceil(edge / line.length)).slice(0, edge) + '\x1b[31m' + line.repeat(30000);
  const direct = newTerm(20), viaFlow = newTerm(20), queue = [];
  await write(direct, data);
  const flow = createPtyFlow(fakePty(), { send: d => queue.push(d), keepLines: () => 29 });
  const feed = (from, to) => { for (let at = from; at < to; at += 4096) flow.data(data.slice(at, Math.min(to, at + 4096))); };
  flow.data(data[0]); feed(1, first + 200000);
  while (queue.length) await write(viaFlow, queue.shift());
  flow.ack(first); feed(first + 200000, data.length); flow.end();
  while (queue.length) await write(viaFlow, queue.shift());
  assert.deepEqual(state(viaFlow), state(direct), `a colour code cut ${shift} characters in`);
}

// A real PTY: every byte arrives, in order, with no character cut in half, and Backspace still deletes a whole one.
async function wholeText() {
  if (process.platform === 'win32') return;
  const pty = require('node-pty'), line = i => `${i} é宽🚀 ${'ü'.repeat(i % 50)}`;
  const run = (file, args, input) => new Promise(resolve => {
    let out = ''; const p = pty.spawn(file, args, { cols: 80, rows: 24 });
    onPtyText(p, d => { out += d; if (input && out.includes('GO')) { p.write(input); input = null; } });
    p.onExit(() => resolve(out));
  });
  const out = await run(process.execPath, ['-e', `for (let i = 0; i < 60000; i++) process.stdout.write((${line})(i) + '\\n')`]);
  assert.equal(out, Array.from({ length: 60000 }, (_, i) => line(i) + '\r\n').join(''));
  assert.match(await run('/bin/sh', ['-c', 'echo GO; read x; printf "[%s]" "$x"'], 'aé\x7fb\r'), /\[ab\]/, 'the terminal is in UTF-8 mode');
}

(async () => {
  flowControl();
  await wholeText();
  await lostAcks();
  for (let shift = 0; shift < 6; shift++) await cutColour(shift);
  const seeds = Number(process.env.SEEDS || 24), kept = [];
  for (let seed = 1; seed <= seeds; seed++) kept.push(await sameScreen(seed));
  if (process.env.SEEDS) console.log(kept.map(k => k.toFixed(2)).join(' '));
  assert.ok(Math.min(...kept) < 0.5, 'floods are skipped at all');
  console.log(`pty flow control: ok (${seeds} random streams end up identical; parsed ${Math.round(Math.min(...kept) * 100)}-${Math.round(Math.max(...kept) * 100)}% of the output)`);
  process.exit(0);
})().catch(e => { console.error(String(e.message).slice(0, 1500)); process.exit(1); });
