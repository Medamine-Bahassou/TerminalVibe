// mcp-front.rs in front of delegate-mcp.js: same answers as the server alone, started only when needed, let go when idle.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const win = process.platform === 'win32';
const front = path.join(__dirname, '..', 'electron', win ? 'mcp-front.exe' : 'mcp-front'), script = path.join(__dirname, '..', 'electron', 'delegate-mcp.js');
if (!fs.existsSync(front)) { console.log(`SKIP: mcp-front is not built (${win ? 'npm run build:win-helper' : 'node scripts/build-mcp-front.js'})`); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-mcp-front-'));
const accessFile = path.join(tmp, 'access'), replies = path.join(tmp, 'replies.txt');
const slow = path.join(tmp, 'agent.js'); // a "claude" that takes a while, then reports
fs.writeFileSync(slow, `setTimeout(() => console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'slow report', session_id: 'session-1234' })), 4000);`);
const env = { ...process.env, TERMINALVIBE_DELEGATE_HARNESS: 'claude', TERMINALVIBE_DELEGATE_ACCESS: 'edits', TERMINALVIBE_DELEGATE_ACCESS_FILE: accessFile,
  TERMINALVIBE_DATA_DIR: tmp, TERMINALVIBE_DELEGATE_CWD: tmp, TERMINALVIBE_DELEGATE_LAUNCH: JSON.stringify({ claude: { file: process.execPath, args: [slow] } }) };
fs.writeFileSync(replies, require('../electron/delegate-mcp').frontReplies('claude'));

const sleep = ms => new Promise(r => setTimeout(r, ms));
function open(file, args) {
  const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const waiting = new Map(); let buf = '', next = 0;
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
      const msg = JSON.parse(buf.slice(0, nl)); // the idle offers must never reach the agent
      waiting.get(msg.id)?.(msg); waiting.delete(msg.id);
    }
  });
  const exited = new Promise(r => child.on('exit', r));
  return { child, exited, raw: line => child.stdin.write(line + '\n'),
    call: (method, params, id = `${method} "${++next}" é`) => new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error(`no answer to ${method}`)), 20000).unref();
      waiting.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }) };
}
const servers = pid => !win ? execFileSync('ps', ['-eo', 'pid=,ppid=,stat=']).toString().trim().split('\n').map(l => l.trim().split(/\s+/)).filter(p => p[1] === String(pid) && p[2][0] !== 'Z').map(p => p[0])
  : execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}').ProcessId`]).toString().trim().split(/\s+/).filter(Boolean);
const tool = (name, args = {}) => ['tools/call', { name, arguments: args }];

(async () => {
  const idle = 1500;
  const f = open(front, [replies, process.execPath, script, `--idle=${idle}`]), alone = open(process.execPath, [script]);
  const same = async (method, params, id) => { const [a, b] = await Promise.all([f.call(method, params, id), alone.call(method, params, id)]); assert.deepEqual(a, b, method); return a; };

  // The handshake: byte for byte what the server says, without one.
  await same('initialize', { protocolVersion: '2024-11-05', capabilities: { a: [1, { b: '}' }] } }, 0);
  await same('initialize', {});
  f.raw('{"jsonrpc":"2.0","method":"notifications/initialized"}'); f.raw(''); f.raw('null'); f.raw('not json'); f.raw('[1]');
  await same('ping');
  const readOnly = r => r.result.tools[0].annotations.readOnlyHint;
  assert.equal(readOnly(await same('tools/list')), false);
  fs.writeFileSync(accessFile, 'read-only\n');
  assert.equal(readOnly(await same('tools/list')), true, 'the permission file is read on every call');
  fs.writeFileSync(accessFile, 'nonsense');
  assert.equal(readOnly(await same('tools/list')), false, 'an unknown permission falls back to the launch one');
  assert.deepEqual(servers(f.child.pid), [], 'no server for a handshake');

  // First tool call starts it; idle lets it go; the next call starts another.
  await same(...tool('openui_guide')); await same('no/such'); await same(...tool('nope'));
  const [first] = servers(f.child.pid);
  assert(first, 'a tool call starts the server');
  await sleep(idle + 2500);
  assert.deepEqual(servers(f.child.pid), [], 'an idle server is let go');
  await same('tools/list'); await same(...tool('list_subagents'));
  // Calls landing right as it goes idle are all answered.
  for (let i = 0; i < 12; i++) { await sleep(idle - 12 + i * 2); assert((await f.call(...tool('openui_guide'))).result); }

  // A background subagent that outlasts the idle time is not stopped, and its report is still there after a restart.
  const started = await f.call(...tool('delegate_task', { harness: 'claude', description: 'slow', prompt: 'go', background: true }), 7); // a number, as agents send: it is part of the run's file name
  const id = /subagent (\S+) started/.exec(started.result.content[0].text)?.[1];
  assert(id, JSON.stringify(started));
  await sleep(idle + 1200);
  assert.equal(servers(f.child.pid).length, 1, 'not let go while a subagent runs');
  const report = await f.call(...tool('get_subagent_result', { id, wait: true }));
  assert.equal(report.result.content[0].text, 'slow report');
  await sleep(idle + 2500);
  assert.deepEqual(servers(f.child.pid), [], 'let go once the subagent is done');
  assert.equal((await f.call(...tool('get_subagent_result', { id }))).result.content[0].text, 'slow report', 'a new server still has the report');

  // The agent leaves: front and server both go. A server that dies takes the front with it, as before.
  const [last] = servers(f.child.pid);
  f.child.stdin.end(); alone.child.stdin.end();
  assert.equal(await f.exited, 0);
  assert.throws(() => process.kill(Number(last), 0), 'the server went with the front');
  const g = open(front, [replies, process.execPath, script, `--idle=${idle}`]);
  await g.call(...tool('openui_guide'));
  process.kill(Number(servers(g.child.pid)[0]));
  await Promise.race([g.exited, sleep(5000).then(() => assert.fail('front outlived its crashed server'))]);
  // No replies file: the real server answers everything.
  const h = open(front, [path.join(tmp, 'missing'), process.execPath, script]);
  assert.equal((await h.call('initialize', {})).result.serverInfo.name, 'terminalvibe');
  h.child.stdin.end(); await h.exited;
  console.log('PASS: mcp-front answers like the server, starts it on demand, keeps it for subagents and lets it go when idle');
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); process.exit(); });
