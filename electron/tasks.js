'use strict';
// Task manager: everything TerminalVibe started, with CPU, memory and listening ports. Each terminal's workloads (one row
// per process its shell started, the whole subtree summed into it), chat agents, processes that detached from their
// terminal (nohup, setsid, daemons, ones whose tab closed), the Linux side of WSL tabs, and TerminalVibe itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { allServers, parseSs, normalize } = require('./servers');
const execute = promisify(execFile);
const TIMEOUT = process.platform === 'win32' ? 30000 : 8000;
const OPTIONS = { timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024, windowsHide: true };

// wsl: a WSL tab's PTY child on Windows is wsl.exe; its Linux workloads come from the distro's own scan.
const SHELL_RE = /^(bash|zsh|sh|fish|dash|ash|ksh|tcsh|csh|pwsh|powershell|cmd|nu|login|wsl|wslhost|wslrelay)$/i;
const HELPER_RE = /^(conhost|openconsole)$/i;
const INTERP_RE = /^(node|nodejs|python[\d.]*|ruby|perl|php|deno|bun|lua|java)$/i;
const APP_RE = /^(electron|terminalvibe)$/i;
// This listing's own probes (process table, listeners): not something to show.
const SCAN_RE = /windows-process-worker|Get-CimInstance Win32_Process|Get-NetTCPConnection|\/proc\/\[0-9\]\*\/stat/;

// "[DD-]HH:MM:SS[.cc]" or "MM:SS.cc" (ps cputime) → seconds.
function parseCpuTime(s) {
  const [days, rest] = s.includes('-') ? s.split('-') : ['0', s];
  return rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days) * 86400;
}

// Short display name: the binary, or the script an interpreter runs ("node vite.js" → vite).
function displayName(exe, args) {
  const base = path.basename(exe || '').replace(/\.exe$/i, '');
  if (!INTERP_RE.test(base)) return base;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '-m' && args[i + 1]) return args[i + 1];
    if (a.startsWith('-')) continue;
    const name = path.basename(a).replace(/\.(m?js|cjs|ts|py|rb|pl|php|lua|jar)$/i, '');
    if (name) return name;
  }
  return base;
}

function parsePs(stdout) {
  const table = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const args = m[5].trim().split(/\s+/);
    table.set(+m[1], { pid: +m[1], ppid: +m[2], mem: +m[3] * 1024, cpu: parseCpuTime(m[4]), exe: args[0], command: m[5].trim(), name: displayName(args[0], args) });
  }
  return table;
}

function parseWin(stdout) {
  const table = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const [pid, ppid, mem, cpu, start, exe, ...cmd] = line.trim().split('|');
    if (!+pid) continue;
    const command = cmd.join('|') || exe;
    const args = command.match(/"[^"]*"|\S+/g)?.map(a => a.replace(/^"|"$/g, '')) || [exe];
    table.set(+pid, { pid: +pid, ppid: +ppid, mem: +mem || 0, cpu: +cpu || 0, start: +start || 0, exe, command, name: displayName(exe, args) });
  }
  return table;
}

// Linux (native, and each WSL distro) in one sh call: every process from /proc (CPU in 10ms ticks, RSS in pages),
// command lines, the pane id each process inherited (TERMINALVIBE_PANE_ID, kept when it detaches) and TCP listeners.
const LINUX_SCAN = [
  'cat /proc/[0-9]*/stat 2>/dev/null', 'echo @@', 'ps -A -o pid=,args= 2>/dev/null', 'echo @@',
  "grep -a -o -z -H '^TERMINALVIBE_PANE_ID=[A-Za-z0-9_-]*' /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n'", 'echo @@',
  'ss -H -ltnp 2>/dev/null', 'true',
].join('; ');

function parseLinux(stdout) {
  const [stats = '', cmds = '', envs = '', ss = ''] = stdout.split(/^@@\r?$/m);
  const args = new Map();
  for (const m of cmds.matchAll(/^ *(\d+) (.*)$/gm)) args.set(+m[1], m[2].trim());
  const table = new Map();
  for (const line of stats.split('\n')) {
    const close = line.lastIndexOf(')'), pid = parseInt(line, 10);
    if (close < 0 || !pid) continue;
    const f = line.slice(close + 2).split(' '), command = args.get(pid) || line.slice(line.indexOf('(') + 1, close);
    const argv = command.split(/\s+/);
    // shortcut: assumes 4 KiB pages (x86-64, most arm64); a 64 KiB-page kernel under-reports memory 16x.
    table.set(pid, { pid, ppid: +f[1], mem: +f[21] * 4096, cpu: (+f[11] + +f[12]) / 100, start: +f[19], exe: argv[0], command, name: displayName(argv[0], argv) });
  }
  for (const m of envs.matchAll(/^\/proc\/(\d+)\/environ:TERMINALVIBE_PANE_ID=([\w-]+)/gm)) if (table.has(+m[1])) table.get(+m[1]).pane = m[2];
  return { table, listeners: normalize(parseSs(ss)) };
}

const linuxScan = distro => (process.platform === 'win32'
  ? execute('wsl.exe', [...(distro ? ['-d', distro] : []), '-e', 'sh', '-c', LINUX_SCAN], OPTIONS)
  : execute('sh', ['-c', LINUX_SCAN], OPTIONS)).then(r => parseLinux(r.stdout));

async function processTable() {
  if (process.platform === 'win32') {
    const list = await require('./windows-process-snapshot').helperList('tasks').catch(() => null);
    if (list != null) return parseWin(list);
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.WorkingSetSize)|$(($_.KernelModeTime+$_.UserModeTime)/1e7)|$($_.CreationDate.Ticks)|$($_.Name)|$($_.CommandLine)" }'], OPTIONS);
    return parseWin(stdout);
  }
  const { stdout } = await execute('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,args='], OPTIONS);
  return parsePs(stdout);
}

const CPUS = os.cpus().length || 1;

// parent pid → child processes. Windows never clears a dead parent's pid from its orphans, so once that pid is
// reused (by a new terminal's shell) the orphans would look like its children: a child is never older than its parent.
function childMap(table) {
  const kids = new Map();
  for (const p of table.values()) {
    const parent = table.get(p.ppid);
    if (parent && p.start && parent.start && p.start < parent.start) continue;
    (kids.get(p.ppid) || kids.set(p.ppid, []).get(p.ppid)).push(p);
  }
  return kids;
}

// p and everything it started, without entering another root's tree.
function tree(kids, p, stop = new Set()) {
  const out = [p], seen = new Set([p.pid]);
  for (let i = 0; i < out.length; i++) {
    for (const k of kids.get(out[i].pid) || []) if (!seen.has(k.pid) && !stop.has(k.pid)) { seen.add(k.pid); out.push(k); }
  }
  return out;
}

// Linux: a process carrying a pane id its parent doesn't carry heads a tree of that pane's, also once it detached from
// its terminal. Skipped: the id this app inherited (launched from another TerminalVibe's terminal) and anything under
// another TerminalVibe instance (it shares ~/.terminalvibe, so its panes can have our ids).
function taggedRoots(table, self, inherited = process.env.TERMINALVIBE_PANE_ID) {
  const foreign = p => {
    for (let q = table.get(p.ppid), n = 0; q && n < 128; q = table.get(q.ppid), n++) { if (q.pid === self) return false; if (APP_RE.test(q.name)) return true; }
    return false;
  };
  return [...table.values()].filter(p => p.pane && p.pane !== inherited && table.get(p.ppid)?.pane !== p.pane && !foreign(p))
    .map(p => ({ id: p.pane, pid: p.pid }));
}

// Windows/macOS can't read another process's environment cheaply, so a process seen in a terminal's tree is remembered
// (pid + start time, so a reused pid doesn't count) and stays that terminal's after its parent exits.
let owned = new Map();
function adopt(table, roots) {
  const kids = childMap(table), keyOf = p => `${p.pid}:${p.start || p.name}`;
  const inTree = new Set(roots.flatMap(r => table.has(r.pid) ? tree(kids, table.get(r.pid)).map(p => p.pid) : []));
  const orphans = [...table.values()].filter(p => !inTree.has(p.pid) && owned.has(keyOf(p)));
  const ids = new Set(orphans.map(p => p.pid));
  const tops = orphans.filter(p => !ids.has(p.ppid)).map(p => ({ id: owned.get(keyOf(p)), pid: p.pid }));
  owned = new Map([...roots, ...tops].flatMap(r => table.has(r.pid) ? tree(kids, table.get(r.pid)).map(p => [keyOf(p), r.id]) : []));
  return tops;
}

// Every table holding TerminalVibe's processes: [{ ns, distro, table, listeners, roots }]. ns keeps WSL pids apart.
async function snapshot(roots, self) {
  const app = { id: 'app', pid: self, app: true };
  if (process.platform === 'linux') {
    const { table, listeners } = await linuxScan();
    return [{ ns: '', table, listeners, roots: [...roots, ...taggedRoots(table, self), app] }];
  }
  const [table, listeners] = await Promise.all([processTable(), allServers().catch(() => [])]);
  const native = { ns: '', table, listeners, roots: [...roots, ...adopt(table, roots), app] };
  if (process.platform !== 'win32') return [native];
  // Scan only distros a terminal is in right now: `wsl.exe -d X` would boot a stopped WSL VM.
  const kids = childMap(table);
  const distros = new Set(native.roots.filter(r => !r.app && table.has(r.pid)).flatMap(r => tree(kids, table.get(r.pid)))
    .filter(p => /^wsl$/i.test(p.name)).map(p => /(?:^|\s)(?:-d|--distribution)[\s=]+"?([^"\s]+)/i.exec(p.command)?.[1] || ''));
  const wsl = await Promise.all([...distros].map(distro => linuxScan(distro)
    .then(({ table, listeners }) => ({ ns: `wsl:${distro}:`, distro, table, listeners, roots: taggedRoots(table, null) }), () => null)));
  return [native, ...wsl.filter(Boolean)];
}

// One table's rows. roots: [{ id, pid, app? }] (app: TerminalVibe's own process). sample: the previous poll's CPU
// seconds per key (prev), this poll's (next) and the seconds between them, for CPU % of the whole machine.
function buildTasks(roots, table, listeners, sample = { elapsed: 0, prev: new Map(), next: new Map() }, ns = '') {
  const kids = childMap(table);
  const cpuPct = p => {
    const key = ns + p.pid, before = sample.prev.get(key);
    sample.next.set(key, p.cpu);
    return before == null || sample.elapsed <= 0 ? 0 : Math.max(0, (p.cpu - before) / sample.elapsed / CPUS * 100);
  };
  const ports = new Map();
  for (const l of listeners) if (l.pid) (ports.get(l.pid) || ports.set(l.pid, []).get(l.pid)).push({ port: l.port, url: l.url });
  const stop = new Set(roots.map(r => r.pid));
  // A shell's own children are the workloads; skip console helpers and nested shells' plumbing.
  const workloads = p => {
    if (!SHELL_RE.test(path.basename(p.exe || '').replace(/^-/, '').replace(/\.exe$/i, ''))) return [p];
    return (kids.get(p.pid) || []).flatMap(k => HELPER_RE.test(k.name) || stop.has(k.pid) ? [] : workloads(k));
  };
  const row = (termId, p, all, extra) => ({
    termId, key: ns + p.pid, pid: p.pid, name: p.name, command: p.command,
    cpu: all.reduce((s, q) => s + cpuPct(q), 0),
    mem: all.reduce((s, q) => s + q.mem, 0),
    children: all.length - 1, pids: all.map(q => q.pid),
    ports: all.flatMap(q => ports.get(q.pid) || []).sort((a, b) => a.port - b.port), ...extra,
  });
  const tasks = [], done = new Set();
  for (const root of roots) {
    const top = table.get(root.pid);
    if (!top || done.has(top.pid)) continue;
    done.add(top.pid);
    if (!root.app) { for (const p of workloads(top)) tasks.push(row(root.id, p, tree(kids, p, stop))); continue; }
    // TerminalVibe itself: its own processes (renderers, GPU) as one row, then whatever else it started (git, helpers).
    const own = [top], other = [];
    for (let i = 0; i < own.length; i++) {
      for (const k of kids.get(own[i].pid) || []) {
        if (stop.has(k.pid) || HELPER_RE.test(k.name) || SCAN_RE.test(k.command)) continue;
        (k.exe === top.exe || /crashpad/i.test(k.name) ? own : other).push(k);
      }
    }
    tasks.push(row(root.id, top, own, { name: 'TerminalVibe', self: true }));
    for (const p of other) tasks.push(row(root.id, p, tree(kids, p, stop)));
  }
  return tasks;
}

// Whole-machine CPU % (delta between samples) and RAM usage so the Processes telemetry ribbon stays live when idle.
let prevSysCpu = null;
function readCpuTotals() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}
function readMemUsage() {
  if (process.platform === 'linux') {
    try {
      // MemTotal/MemAvailable are the first lines: read one 512-byte block (about a third of
      // the ~1.5KB file) instead of the whole file on every poll; fall back to a full read.
      const fd = fs.openSync('/proc/meminfo', 'r');
      let text;
      try {
        const buf = Buffer.alloc(512);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        text = buf.toString('utf8', 0, n);
        if (!/^MemAvailable:/m.test(text)) {
          const rest = Buffer.alloc(4096); let off = n, m;
          while ((m = fs.readSync(fd, rest, 0, rest.length, off)) > 0) { text += rest.toString('utf8', 0, m); off += m; if (off > 65536) break; }
        }
      } finally { fs.closeSync(fd); }
      const kb = k => { const m = new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text); return m ? +m[1] * 1024 : null; };
      const total = kb('MemTotal'), avail = kb('MemAvailable');
      if (total && avail != null) return { memUsed: Math.max(0, total - avail), memTotal: total };
    } catch {}
  }
  const total = os.totalmem();
  return { memUsed: Math.max(0, total - os.freemem()), memTotal: total };
}
function systemStats() {
  const now = readCpuTotals();
  let cpu = 0;
  if (prevSysCpu) {
    const dt = now.total - prevSysCpu.total;
    if (dt > 0) cpu = Math.max(0, Math.min(100, (1 - (now.idle - prevSysCpu.idle) / dt) * 100));
  }
  prevSysCpu = now;
  return { cpu, ...readMemUsage(), cores: CPUS };
}

let previous = { at: 0, cpu: new Map() };
// roots: [{ id, pid }] — each terminal's PTY process and each chat agent.
async function listTasks(roots, self = process.pid) {
  if (!prevSysCpu) prevSysCpu = readCpuTotals();
  const now = Date.now(), sample = { elapsed: (now - previous.at) / 1000, prev: previous.cpu, next: new Map() };
  const tables = await snapshot(roots.filter(r => r && r.pid > 1), self);
  const tasks = tables.flatMap(t => buildTasks(t.roots, t.table, t.listeners, sample, t.ns));
  previous = { at: now, cpu: sample.next };
  return tasks;
}

// End a task and everything it started. Only a row listed right now can be ended, never TerminalVibe itself.
async function endTask(key, roots, self = process.pid) {
  key = String(key);
  for (const t of await snapshot(roots.filter(r => r && r.pid > 1), self)) {
    const task = buildTasks(t.roots, t.table, [], undefined, t.ns).find(x => x.key === key);
    if (!task) continue;
    if (task.self) throw new Error('That is TerminalVibe itself.');
    const pids = task.pids.map(String).reverse();
    if (t.distro != null) { await execute('wsl.exe', [...(t.distro ? ['-d', t.distro] : []), '-e', 'kill', '-TERM', ...pids], OPTIONS).catch(() => {}); return; }
    // Not taskkill /T: it follows stale parent pids into unrelated processes (see childMap).
    if (process.platform === 'win32') { await execute('taskkill', ['/F', ...pids.flatMap(p => ['/PID', p])], { windowsHide: true }).catch(() => {}); return; }
    for (const p of pids) try { process.kill(+p, 'SIGTERM'); } catch {}
    return;
  }
  throw new Error('That process is no longer running.');
}

module.exports = { listTasks, endTask, systemStats, buildTasks, parsePs, parseWin, parseLinux, parseCpuTime, displayName };

if (require.main === module) {
  const assert = require('assert');
  assert.equal(parseCpuTime('01:02:03'), 3723);
  assert.equal(parseCpuTime('1-00:00:01'), 86401);
  assert.equal(parseCpuTime('0:01.50'), 1.5);
  assert.equal(displayName('/usr/bin/node', ['/usr/bin/node', '--inspect', 'node_modules/.bin/vite.js']), 'vite');
  assert.equal(displayName('python3', ['python3', '-m', 'http.server']), 'http.server');
  const table = parsePs([
    '  10     1  4000 00:00:01 /bin/zsh -l',
    '  11    10 10000 00:00:02 node vite.js --host',
    '  12    11  2000 00:00:00 esbuild --service',
    '  20     1  3000 00:00:00 -bash',
  ].join('\n'));
  const sample = { elapsed: 1, prev: new Map([['11', 1], ['12', 0]]), next: new Map() };
  const tasks = buildTasks([{ id: 't1', pid: 10 }, { id: 't2', pid: 20 }, { id: 'gone', pid: 99 }], table,
    [{ pid: 12, port: 5173, url: 'http://localhost:5173' }], sample);
  assert.equal(tasks.length, 1, 'idle shells add no rows');
  assert.deepEqual({ ...tasks[0], cpu: Math.round(tasks[0].cpu * CPUS) }, { termId: 't1', key: '11', pid: 11, name: 'vite', command: 'node vite.js --host', cpu: 100, mem: 12000 * 1024, children: 1, pids: [11, 12], ports: [{ port: 5173, url: 'http://localhost:5173' }] });
  const win = parseWin('5|4|1048576|2.5|200|node.exe|"C:\\node.exe" server.js\r\n');
  assert.equal(win.get(5).name, 'server');
  // pid 30 reused by a new shell; 31 is an orphan of the dead old 30, 32 the new shell's real child; wsl.exe is idle.
  const reused = parseWin(['30|1|1|0|500|pwsh.exe|pwsh', '31|30|1|0|100|node.exe|node old.js', '32|30|1|0|600|node.exe|node new.js',
    '40|1|1|0|700|wsl.exe|wsl.exe -d Ubuntu'].join('\n'));
  assert.deepEqual(buildTasks([{ id: 'w', pid: 30 }, { id: 'l', pid: 40 }], reused, []).map(t => t.name), ['new'], 'orphans of a reused pid and idle WSL tabs add no rows');

  // TerminalVibe itself: its helpers (same binary) are one row, what it started is listed, terminals stay their own.
  const app = parseWin(['100|1|10|0|10|electron.exe|electron .', '101|100|20|0|11|electron.exe|electron --type=renderer',
    '102|100|5|0|12|pwsh.exe|pwsh', '103|102|7|0|13|node.exe|node dev.js', '104|100|3|0|14|git.exe|git status'].join('\n'));
  const appRows = buildTasks([{ id: 't', pid: 102 }, { id: 'app', pid: 100, app: true }], app, []);
  assert.deepEqual(appRows.map(r => [r.termId, r.name, r.mem, !!r.self]), [['t', 'dev', 7, false], ['app', 'TerminalVibe', 30, true], ['app', 'git', 3, false]]);

  // Windows: a process that outlives its terminal's shell stays that terminal's (and a reused pid doesn't).
  owned = new Map();
  adopt(app, [{ id: 't', pid: 102 }]);
  const after = parseWin(['100|1|10|0|10|electron.exe|electron .', '103|102|7|0|13|node.exe|node dev.js', '105|1|1|0|15|node.exe|node other.js'].join('\n'));
  assert.deepEqual(adopt(after, []), [{ id: 't', pid: 103 }], 'detached child adopted');
  assert.deepEqual(adopt(parseWin('103|1|7|0|99|node.exe|node reused.js'), []), [], 'reused pid not adopted');

  // Linux scan: /proc stat + args + inherited pane ids + listeners; a detached server keeps its pane.
  const stat = (pid, comm, ppid, ticks, rss) => `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0 ${pid * 10} 1000 ${rss} 0`;
  const scan = parseLinux([stat(1, 'init', 0, 0, 1), stat(50, 'electron', 1, 0, 100), stat(60, 'bash', 50, 0, 10), stat(61, 'node', 60, 150, 1000),
    stat(70, 'node', 1, 0, 500), stat(80, 'electron', 1, 0, 100), stat(81, 'bash', 80, 0, 10), stat(90, 'bash', 1, 0, 10), '@@',
    '    1 /sbin/init', '   50 /opt/electron .', '   60 -bash', '   61 node vite.js', '   70 node server.js', '   80 /opt/electron .', '   81 -bash', '   90 bash', '@@',
    '/proc/60/environ:TERMINALVIBE_PANE_ID=t1', '/proc/61/environ:TERMINALVIBE_PANE_ID=t1', '/proc/70/environ:TERMINALVIBE_PANE_ID=t1',
    '/proc/81/environ:TERMINALVIBE_PANE_ID=t1', '/proc/90/environ:TERMINALVIBE_PANE_ID=outer', '@@',
    'LISTEN 0 511 0.0.0.0:3000 0.0.0.0:* users:(("node",pid=70,fd=20))', ''].join('\n'));
  assert.equal(scan.table.get(61).cpu, 1.5);
  assert.equal(scan.table.get(61).mem, 1000 * 4096);
  const linRoots = taggedRoots(scan.table, 50, 'outer');
  assert.deepEqual(linRoots, [{ id: 't1', pid: 60 }, { id: 't1', pid: 70 }], 'detached server found; another instance and the inherited id skipped');
  assert.deepEqual(buildTasks(linRoots, scan.table, scan.listeners).map(r => [r.name, r.ports.map(p => p.port)]), [['vite', []], ['server', [3000]]]);
  assert.deepEqual(buildTasks(linRoots, scan.table, [], undefined, 'wsl:Ubuntu:').map(r => r.key), ['wsl:Ubuntu:61', 'wsl:Ubuntu:70'], 'WSL keys are namespaced');

  const sys = systemStats();
  assert.ok(sys.cpu >= 0 && sys.cpu <= 100 && sys.memTotal > 0 && sys.memUsed >= 0 && sys.cores >= 1, 'systemStats returns valid host telemetry');
  console.log('PASS: tasks parsing, subtree sums, CPU deltas, ports, app row, detached processes, Linux/WSL scan, system stats');
}
