'use strict';
// Claude Code's own voice dictation (/voice) for the composer mic. Only interactive Claude Code has it, so a hidden one
// runs in tap mode: Space starts and stops the recording, and Claude Code records and transcribes with its own sign-in
// (the app never sees the credentials). The transcript comes back through a UserPromptSubmit hook that blocks the
// prompt, so dictating never reaches a model or the chat.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { randomUUID } = require('crypto');

// Words are often spaced by cursor moves (C through ConPTY on Windows, G on Linux), not by spaces.
const plain = s => s.replace(/\x1b\[[\d;]*[CGHf]/g, ' ').replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\s+/g, ' ');

function setupClaudeVoice({ ipcMain, dir, env, spawn = (...a) => require('node-pty').spawn(...a), launchFor = (...a) => require('./chat-sdk').resolveLaunch(...a), wait = ms => new Promise(r => setTimeout(r, ms)) }) {
  let live = null;

  function close(s) {
    if (!s || s.closed) return;
    s.closed = true;
    if (live === s) live = null;
    s.server.close();
    for (const ev of ['destroyed', 'did-navigate']) s.sender.removeListener(ev, s.abort);
    try { s.pty?.kill(); } catch {}
  }
  // Polls instead of waiting on events: the screen, the hook and an exit can each end the wait.
  async function until(s, ms, test) {
    for (let left = ms; left > 0 && !s.closed; left -= 50) {
      const hit = test();
      if (hit) return hit;
      await wait(50);
    }
    return null;
  }

  async function start(sender, bin, trust) {
    close(live);
    fs.mkdirSync(dir, { recursive: true });
    const id = randomUUID(), route = '/' + randomUUID();
    const s = live = { sender, out: '', text: null, closed: false };
    s.abort = () => close(s); // the window closed or reloaded: never leave a microphone on
    for (const ev of ['destroyed', 'did-navigate']) sender.once(ev, s.abort);
    s.server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== route) { res.writeHead(404).end(); return; }
      let body = '';
      req.setEncoding('utf8').on('data', d => { body += d; }).on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ decision: 'block', reason: 'Dictated', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } }));
        try {
          const m = JSON.parse(body);
          s.text = String(m.prompt || '').trim();
          if (path.basename(m.transcript_path || '') === id + '.jsonl') s.transcript = m.transcript_path;
        } catch { s.text = ''; }
      });
    });
    try {
      await new Promise((resolve, reject) => s.server.once('error', reject).listen(0, '127.0.0.1', resolve));
      const settings = { voice: { enabled: true, mode: 'tap' },
        hooks: { UserPromptSubmit: [{ hooks: [{ type: 'http', url: `http://127.0.0.1:${s.server.address().port}${route}`, onFailure: 'block', timeout: 10 }] }] } };
      const launch = launchFor(bin, ['--session-id', id, '--settings', JSON.stringify(settings), '--strict-mcp-config', '--tools', '']);
      if (!launch) throw new Error('Claude Code could not be started.');
      if (s.closed) return { error: 'Dictation was cancelled.' };
      s.pty = spawn(launch.file, launch.args, { name: 'xterm-256color', cols: 200, rows: 30, cwd: dir, env: { ...env(), CLAUDE_CODE_NO_FLICKER: '0' } });
      s.pty.onData(d => {
        s.out += d;
        // Claude Code ends a recording itself after a minute of silence or ten minutes: the composer has to follow.
        if (s.recording && !s.stopping && /dictation stopped/i.test(plain(s.out))) { s.ended = true; if (!sender.isDestroyed()) sender.send('claude-voice:ended'); s.recording = false; }
      });
      s.pty.onExit(() => {
        close(s);
        if (s.transcript) fs.rm(s.transcript, { force: true }, () => {}); // the blocked prompt's session: not a chat to list
      });
      const asksTrust = () => /trust this folder/i.test(plain(s.out));
      const ready = () => asksTrust() || plain(s.out).includes('❯');
      await until(s, 15000, ready);
      if (asksTrust()) {
        if (!trust) { close(s); return { trust: true, dir }; } // only the user answers this one
        // Claude Code redraws the question just after it appears and moves the choice back to No, so Enter waits until Yes stays chosen.
        const yes = () => [...plain(s.out).matchAll(/❯ ?(?:\d\. ?)?(Yes|No)\b/g)].at(-1)?.[1] === 'Yes';
        for (let i = 0; i < 8 && !s.closed; i++) {
          if (!yes()) s.pty.write('\x1b[B');
          await wait(500);
          if (yes()) break;
        }
        if (s.closed || !yes()) { close(s); return { error: `Claude Code could not trust ${dir}. Run claude in that folder once and choose Yes.` }; }
        s.out = '';
        s.pty.write('\r');
        await until(s, 15000, () => plain(s.out).includes('❯') && !asksTrust());
      }
      await wait(400); // the prompt is drawn a moment before it takes keys
      if (s.closed) return { error: 'Claude Code quit before it could record.' };
      if (/Not logged in/i.test(plain(s.out))) { close(s); return { error: 'Claude Code is not signed in. Run /login in Claude Code, then try again.' }; }
      s.out = '';
      s.pty.write(' ');
      if (!await until(s, 8000, () => /\bREC\b/.test(plain(s.out)))) {
        const why = /(\/voice (needs|isn.t)[^.─]*|Voice mode (needs|isn.t|couldn.t)[^.─]*|No audio[^.─]*)/i.exec(plain(s.out))?.[0].trim();
        close(s);
        return { error: why ? `${why}.` : 'Claude Code did not start recording. Run /voice in Claude Code to check your sign-in and microphone.' };
      }
      s.out = ''; s.recording = true;
      return { ok: true };
    } catch (err) {
      close(s);
      return { error: err.message };
    }
  }

  // keep: wait for the transcript. Otherwise the recording is thrown away.
  async function stop(keep) {
    const s = live;
    if (!s) return { error: 'Claude Code stopped recording.' };
    if (!keep) { close(s); return { text: '' }; }
    s.stopping = true; s.out = '';
    if (!s.ended) s.pty.write(' ');
    const done = () => s.text !== null || /No speech|No audio|Nothing heard|Dictation (stopped|cancelled|failed)/i.test(plain(s.out));
    // Three words or more submit themselves. Fewer, or words kept after Claude Code stopped by itself, wait for Enter.
    let hit = await until(s, s.ended ? 50 : 2500, done);
    for (let i = 0; i < 3 && !hit && !s.closed; i++) { s.pty.write('\r'); hit = await until(s, 1000, done); }
    const { text } = s;
    if (text !== null) await wait(200); // let Claude Code take the block before it goes
    close(s);
    return hit ? { text: text || '' } : { error: 'Claude Code did not return a transcript.' };
  }

  ipcMain.handle('claude-voice:start', (e, bin, trust) => typeof bin === 'string' && bin ? start(e.sender, bin, trust === true) : { error: 'Claude Code is not installed.' });
  ipcMain.handle('claude-voice:stop', (_e, keep) => stop(keep === true));
}

module.exports = { setupClaudeVoice };
