// Claude Code voice dictation (electron/claude-voice.js) against a fake Claude Code TUI in tap mode.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { setupClaudeVoice } = require('../electron/claude-voice');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-claude-voice-'));
let idle = '❯ \r\n';
let says, trusted, spawned, replies = [], files = [];

function spawn(_file, args) {
  const opt = name => args[args.indexOf(name) + 1];
  const url = JSON.parse(opt('--settings')).hooks.UserPromptSubmit[0].hooks[0].url;
  const transcript = path.join(root, opt('--session-id') + '.jsonl');
  const ev = new EventEmitter();
  const draw = text => setTimeout(() => ev.emit('data', text), 5);
  let recording = false, prompt = '', choice = 0, asking = !trusted, redrawn = false;
  const submit = async () => {
    fs.writeFileSync(transcript, '{}'); files.push(transcript);
    const res = await fetch(url, { method: 'POST', body: JSON.stringify({ prompt, transcript_path: transcript }) });
    replies.push(await res.json()); prompt = '';
  };
  const p = { keys: '', killed: false, draw,
    onData: f => ev.on('data', f), onExit: f => ev.on('exit', f),
    kill() { if (!p.killed) { p.killed = true; setTimeout(() => ev.emit('exit', {}), 5); } },
    autoStop() { recording = false; prompt = says; draw('dictation\x1b[11Gstopped after 60s with no new words'); },
    write(key) {
      p.keys += key;
      if (asking) {
        if (key === '\x1b[B') {
          choice = 1; draw('No, exit ❯ Yes, I trust this folder');
          // The real one redraws once, shortly after it appears, with No chosen again.
          if (!redrawn) { redrawn = true; setTimeout(() => { choice = 0; ev.emit('data', '❯ No, exit Yes, I trust this folder'); }, 15); }
        }
        if (key === '\r') { if (choice) { asking = false; trusted = true; draw(idle); } else p.kill(); }
      } else if (key === ' ' && !recording) { recording = true; if (says !== null) draw('●\x1b[1CREC · tap to send'); }
      else if (key === ' ') { recording = false; prompt = says; if (!says) draw('No speech detected.'); else if (says.split(' ').length >= 3) void submit(); }
      else if (key === '\r' && prompt) void submit();
    } };
  draw(asking ? '❯\x1b[4GNo, exit\x1b[2;4HYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Gfolder' : idle);
  return spawned = p;
}

(async () => {
  const handlers = new Map(), sender = Object.assign(new EventEmitter(), { sent: [], isDestroyed: () => false, send(ch) { this.sent.push(ch); } });
  setupClaudeVoice({ ipcMain: { handle: (ch, f) => handlers.set(ch, f) }, dir: path.join(root, 'voice'), env: () => ({}), spawn,
    launchFor: (file, args) => ({ file, args }), wait: ms => new Promise(r => setTimeout(r, ms / 10)) });
  const start = trust => handlers.get('claude-voice:start')({ sender }, 'claude', trust), stop = keep => handlers.get('claude-voice:stop')({ sender }, keep);

  assert.match((await handlers.get('claude-voice:start')({ sender }, '')).error, /not installed/);

  says = 'fix the login bug'; trusted = false;
  assert.equal((await start(false)).trust, true, 'the trust question goes to the user');
  assert.equal(spawned.keys, '', 'and is never answered for them');
  assert.ok(spawned.killed);

  assert.deepEqual(await start(true), { ok: true });
  assert.deepEqual(await stop(true), { text: 'fix the login bug' });
  assert.equal(replies.at(-1).decision, 'block', 'the prompt never reaches the model');
  await new Promise(r => setTimeout(r, 60));
  assert.ok(spawned.killed && !fs.existsSync(files.at(-1)), 'the hidden session leaves no transcript');

  says = 'run tests'; // under three words Claude Code leaves them in its prompt
  assert.deepEqual(await start(), { ok: true });
  assert.deepEqual(await stop(true), { text: 'run tests' });

  says = '';
  assert.deepEqual(await start(), { ok: true });
  assert.deepEqual(await stop(true), { text: '' });

  says = 'words before a long pause';
  assert.deepEqual(await start(), { ok: true });
  spawned.autoStop();
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(sender.sent, ['claude-voice:ended']);
  assert.deepEqual(await stop(true), { text: says });
  assert.equal(spawned.keys.split(' ').length - 1, 1, 'no second Space, which would record again');

  says = 'thrown away words here';
  const before = replies.length;
  assert.deepEqual(await start(), { ok: true });
  assert.deepEqual(await stop(false), { text: '' });
  assert.ok(spawned.killed && replies.length === before);

  assert.deepEqual(await start(), { ok: true });
  sender.emit('did-navigate');
  assert.ok(spawned.killed, 'a reload turns the microphone off');
  assert.equal(sender.listenerCount('destroyed') + sender.listenerCount('did-navigate'), 0);

  says = null; // never shows REC
  assert.match((await start()).error, /did not start recording/);
  assert.ok(spawned.killed);

  idle = '❯ \r\n Not\x1b[6Glogged\x1b[13Gin · run /login';
  assert.match((await start()).error, /not signed in/);
  assert.equal(spawned.keys, '');

  fs.rmSync(root, { recursive: true, force: true });
  console.log('PASS: Claude Code voice: trust, transcript, short and silent dictations, auto-stop, cancel');
})().catch(err => { console.error(err); process.exit(1); });
