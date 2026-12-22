// PTY → renderer output: batching, flow control, and skipping what nobody can see.
//
// Batching: the first chunk goes out at once (zero-latency keystroke echo); what follows within 5ms is one message, sent
// sooner once 32KB is waiting, so a flood is ~200 messages/s and no single write is large.
//
// Flow control (the scheme VS Code uses): the renderer acks every chunk once xterm has parsed it. With HIGH chars unacked
// nothing more is sent until the backlog is below LOW, and the PTY is paused, so a flood cannot bury the renderer and
// Ctrl+C stays responsive. LOW is half of HIGH so xterm never runs dry while the resume is in flight.
//
// Skipping: a flood of plain lines is not paused. xterm parses ~8MB/s, and of a 400,000-line `cat` only the last
// `keepLines` (rows + scrollback) are still in the terminal at the end. While the renderer is behind, waiting lines that
// are certain to be pushed out are dropped before they are sent. The terminal ends up exactly as if it had parsed them:
// only text, tabs, line ends and colours (SGR) are ever dropped, the colours in force are carried over, and any other
// control sequence (cursor moves, titles, links, images…) is always delivered, with everything before it.
const fs = require('fs');

const HIGH = 100000, LOW = 50000, STALL_MS = 5000, BATCH = 32768, BATCH_MS = 5;
const HOLD = 262144; // waiting chars before looking for lines to drop
const KEEP_MAX = 20000; // longer scrollbacks are never skipped: holding that much would cost more than it saves
const NOT_PLAIN = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f-\x9f]|\x1b(?!\[[\d;:]*m)/;

// The escape sequence `text` ends in the middle of ('' when it ends between sequences).
function openSequence(text) {
  const at = text.lastIndexOf('\x1b');
  if (at < 0) return '';
  const tail = text.slice(at), kind = tail[1];
  const done = kind === undefined ? false
    : kind === '[' ? /^\x1b\[[\x20-\x3f]*[^\x20-\x3f]/.test(tail)
    : kind === ']' ? tail.includes('\x07')
    : 'P_^X'.includes(kind) ? false // ends with its own escape sequence (ST)
    : /^\x1b[\x20-\x2f]*[^\x20-\x2f]/.test(tail);
  return done ? '' : tail.slice(0, 256); // enough to tell what is open
}

// Plain output without the lines that `keep` later ones push out. Cut before a line end, so the row it opens is made
// with the same colours; returns the text itself when nothing can go.
function skipLines(text, keep) {
  let at = text.length;
  for (let n = 0; n < keep; n++) if ((at = text.lastIndexOf('\r\n', at - 1)) <= 0) return text;
  const gone = text.slice(0, at);
  const reset = Math.max(gone.lastIndexOf('\x1b[0m'), gone.lastIndexOf('\x1b[m'), 0);
  const colours = gone.indexOf('\x1b', reset) < 0 ? '' : gone.slice(reset).match(/\x1b\[[\d;:]*m/g).join('');
  return colours.length > 4096 ? text : colours + text.slice(at);
}

// Everything the PTY has waiting, as text. The kernel hands a PTY out ~1KB at a time and Node takes one read per turn of
// its event loop, which in Electron means a round trip to a polling thread (~100µs): a flood spent most of its time
// waiting for those. So each wake-up reads on: until the PTY is empty, or in a flood until it stays empty (the program
// refills it within microseconds), for 4ms at most to keep the app responsive.
// Not on Windows: ConPTY has no such descriptor.
function onPtyText(pty, listener) {
  // The stream's own decoder, so a character cut between its read and ours stays whole. (Spawning with `encoding: null`
  // and decoding here would turn the terminal's UTF-8 mode off: Backspace would then delete half a character.)
  const decoder = pty._socket?._readableState?.decoder;
  if (process.platform === 'win32' || !decoder) return pty.onData(listener);
  const buffer = Buffer.allocUnsafe(65536);
  return pty.onData(text => {
    const start = performance.now();
    for (let now = start, last = start; now - start < 4 && now - last < 0.15; now = performance.now()) {
      let n = 0;
      try { n = fs.readSync(pty.fd, buffer); } catch {} // empty (EAGAIN), or closed: then the stream itself reports it
      if (n) { text += decoder.write(buffer.subarray(0, n)); last = now; }
      else if (text.length < 4096) break; // not a flood: nothing more to wait for
    }
    listener(text);
  });
}

function createPtyFlow(pty, { send, keepLines = () => 0, stallMs = STALL_MS }) {
  let unacked = 0, held = '', open = '';
  let fixed = 0; // leading chars of `held` that must be delivered as they are
  let limit = HOLD, blocked = false, paused = false, batchTimer = null, stallTimer = null;

  const canSkip = () => { const keep = keepLines(); return keep > 0 && keep <= KEEP_MAX ? keep : 0; };
  const most = () => Math.max(HOLD * 2, Math.min(4e6, canSkip() * 200)); // waiting chars, when nothing (long lines) can go
  const emit = data => { unacked += data.length; send(data); };
  const flush = () => {
    while (held && unacked <= HIGH) {
      // Never cut inside an escape sequence: lines may be dropped right after what was sent.
      const n = held.length < BATCH * 2 ? held.length : BATCH - openSequence(held.slice(0, BATCH)).length;
      const data = held.slice(0, n);
      held = held.slice(n);
      fixed = Math.max(0, fixed - n);
      emit(data);
    }
    blocked = unacked > HIGH;
    if (!held) limit = HOLD;
    if (paused && (fixed || !held ? unacked + fixed < LOW : held.length < most() / 2)) { paused = false; try { pty.resume(); } catch {} }
    // Acks get lost when a window closes or reloads mid-flood. Never wait forever: no ack for stallMs means start over.
    if (!blocked && !paused) { clearTimeout(stallTimer); stallTimer = null; }
    else stallTimer ||= setTimeout(() => { stallTimer = null; unacked = 0; flush(); }, stallMs);
  };
  const tick = () => { batchTimer = null; if (!blocked) flush(); };
  const pause = () => { if (paused) return; try { pty.pause(); paused = true; } catch {} };
  const shed = cut => { // `cut`: the unfinished sequence `held` ends in, whose line ends are not lines
    const keep = canSkip(), end = Math.max(fixed, held.length - cut.length);
    if (!keep) return;
    held = held.slice(0, fixed) + skipLines(held.slice(fixed, end), keep) + held.slice(end);
    limit = Math.max(HOLD, held.length * 2);
  };

  return {
    data(data) {
      const cut = open, first = !held;
      open = openSequence(open + data);
      if (first && !batchTimer && !blocked) { emit(data); batchTimer = setTimeout(tick, BATCH_MS); if (unacked > HIGH) flush(); return; }
      // A sequence cut by the chunk edge is judged once it is whole, with the chunk that ends it.
      const text = (first ? '' : cut) + data, whole = open ? text.slice(0, -open.length) : text;
      const asIs = !canSkip() || (first && cut) || open.length === 256 || NOT_PLAIN.test(whole);
      if (asIs && blocked && !fixed) shed(cut); // last chance: a prompt after Ctrl+C should not wait for more than it must
      held += data;
      if (asIs) fixed = held.length - (open.length < Math.min(256, data.length) ? open.length : 0);
      if (!blocked) { if (held.length >= BATCH) flush(); return; }
      if (held.length > limit) shed(open);
      // ponytail: a process that exits while paused loses the output still in the kernel buffer once node-pty destroys
      // the socket (200ms). Drain before exit if that ever shows up.
      if (fixed || held.length > most()) pause();
    },
    ack(n) {
      n = Number(n);
      if (!Number.isFinite(n) || n <= 0) return; // a malformed count must not poison the backlog (NaN never resumes)
      unacked = Math.max(0, unacked - n);
      stallTimer?.refresh();
      if ((blocked || paused) && unacked < LOW) flush();
    },
    // The process is gone: hand over what is left, however far behind the renderer is.
    end() {
      shed(open);
      for (; held; held = held.slice(BATCH)) send(held.slice(0, BATCH));
      this.stop();
    },
    stop() { clearTimeout(stallTimer); clearTimeout(batchTimer); stallTimer = batchTimer = null; },
  };
}

module.exports = { createPtyFlow, onPtyText, skipLines, openSequence, HIGH, LOW };
