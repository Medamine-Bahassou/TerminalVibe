'use strict';
// Signing in to an agent from the chat, without a terminal: the CLI's own login command opens the browser and waits.
// Claude Code also takes the code its page shows when the browser can't reach the CLI. Others sign in in a terminal tab.
const { spawn } = require('child_process');
const LOGIN = { claude: { args: ['auth', 'login'], code: true }, codex: { args: ['login'] } };
let current = null; // { child, done }: one sign-in at a time

// The login page's address, once its whole line is in (a chunk can end in the middle of it).
const loginUrl = out => /(https:\/\/\S+\/authorize\?\S+)\s/.exec(out)?.[1] || null;
const lastLine = out => out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim().split(/\r?\n/).pop().replace(/^Paste code[^>]*>\s*/, '').trim();

// -> { url, code } once the browser step is waiting, or { error }.
function start(harness, bin, env, resolveLaunch) {
  cancel();
  const login = LOGIN[harness], launch = login && resolveLaunch(bin, login.args);
  if (!launch) return Promise.resolve({ error: 'This agent has no sign-in command.' });
  return new Promise(resolve => {
    const child = spawn(launch.file, launch.args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const run = current = { child, url: null };
    let out = '';
    run.done = new Promise(done => {
      const finish = r => { if (current === run) current = null; resolve(r); done(r); };
      child.on('error', err => finish({ error: err.code === 'ENOENT' ? 'The agent is not installed.' : err.message }));
      child.on('close', code => finish(code === 0 ? { ok: true } : { error: (!run.url || run.sentCode) && lastLine(out) || 'Sign-in did not finish.' }));
    });
    const onData = d => {
      out = (out + d).slice(-20000);
      if (run.url || !(run.url = loginUrl(out))) return;
      resolve({ url: run.url, code: !!login.code });
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.stdin.on('error', () => {});
  });
}
const wait = () => current?.done || Promise.resolve({ error: 'No sign-in in progress.' });
function sendCode(code) {
  if (!current || typeof code !== 'string' || !code.trim()) return false;
  current.sentCode = true;
  current.child.stdin.write(code.trim().replace(/[\r\n]+/g, '') + '\n');
  return true;
}
function cancel() { const run = current; current = null; run?.child.kill(); }
const url = () => current?.url || null;

module.exports = { start, wait, sendCode, cancel, url };

if (require.main === module) (async () => {
  const assert = require('assert');
  assert.strictEqual(loginUrl('visit: https://claude.ai/oauth/authorize?a=1'), null, 'an unfinished line is not used');
  // A stand-in CLI: prints the page, then succeeds or fails on the pasted code.
  const cli = `process.stdout.write('visit:\\nhttps://x.test/oauth/authorize?a=1\\nPaste code here if prompted > ');
    process.stdin.once('data', d => { const ok = String(d) === 'good\\n'; if (!ok) console.log("Couldn't log in: bad code"); process.exit(ok ? 0 : 1); })`;
  const launch = () => ({ file: process.execPath, args: ['-e', cli] });
  for (const [code, want] of [['good', { ok: true }], ['nope', { error: "Couldn't log in: bad code" }]]) {
    assert.deepStrictEqual(await start('claude', 'x', process.env, launch), { url: 'https://x.test/oauth/authorize?a=1', code: true });
    const done = wait();
    assert.strictEqual(sendCode(code), true);
    assert.deepStrictEqual(await done, want);
  }
  await start('claude', 'x', process.env, launch);
  const done = wait(); cancel();
  assert.ok((await done).error); assert.strictEqual(url(), null);
  assert.ok((await start('aider', 'x', process.env, launch)).error);
  assert.ok((await start('codex', 'x', process.env, () => ({ file: '/no/such/cli', args: [] }))).error);
  console.log('PASS: agent sign-in');
})();
