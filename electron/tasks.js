'use strict';
// Task manager: what runs inside each TerminalVibe terminal, with CPU, memory and listening ports.
// One row per process the terminal's shell started (its whole subtree summed into it).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { allServers } = require('./servers');
const execute = promisify(execFile);
const TIMEOUT = process.platform === 'win32' ? 30000 : 8000;

// wsl: a WSL tab's PTY child on Windows is wsl.exe; its Linux workloads aren't Windows processes.
const SHELL_RE = /^(bash|zsh|sh|fish|dash|ash|ksh|tcsh|csh|pwsh|powershell|cmd|nu|login|wsl|wslhost|wslrelay)$/i;
const HELPER_RE = /^(conhost|openconsole)$/i;
const INTERP_RE = /^(node|nodejs|python[\d.]*|ruby|perl|php|deno|bun|lua|java)$/i;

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

async function processTable() {
  const options = { timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
  if (process.platform === 'win32') {
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.WorkingSetSize)|$(($_.KernelModeTime+$_.UserModeTime)/1e7)|$($_.CreationDate.Ticks)|$($_.Name)|$($_.CommandLine)" }'], options);
    return parseWin(stdout);
  }
  const { stdout } = await execute('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,args='], options);
  return parsePs(stdout);
}

// CPU % of the whole machine since the previous call (cumulative CPU seconds per pid).
let previous = { at: 0, cpu: new Map() };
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

// roots: [{ id, pid }] — each terminal and its PTY's process.
function buildTasks(roots, table, listeners, now = Date.now()) {
  const kids = childMap(table);
  const elapsed = (now - previous.at) / 1000;
  const cpuNow = new Map();
  const cpuPct = p => {
    cpuNow.set(p.pid, p.cpu);
    const before = previous.cpu.get(p.pid);
    return before == null || elapsed <= 0 ? 0 : Math.max(0, (p.cpu - before) / elapsed / CPUS * 100);
  };
  const ports = new Map();
  for (const l of listeners) if (l.pid) (ports.get(l.pid) || ports.set(l.pid, []).get(l.pid)).push({ port: l.port, url: l.url });
  const subtree = (p, seen = new Set()) => {
    if (seen.has(p.pid)) return [];
    seen.add(p.pid);
    return [p, ...(kids.get(p.pid) || []).flatMap(k => subtree(k, seen))];
  };
  // A shell's own children are the workloads; skip console helpers and nested shells' plumbing.
  const workloads = p => {
    if (!SHELL_RE.test(path.basename(p.exe || '').replace(/^-/, '').replace(/\.exe$/i, ''))) return [p];
    return (kids.get(p.pid) || []).flatMap(k => HELPER_RE.test(k.name) ? [] : workloads(k));
  };
  const tasks = [];
  for (const root of roots) {
    const top = table.get(root.pid);
    if (!top) continue;
    for (const p of workloads(top)) {
      const all = subtree(p);
      tasks.push({
        termId: root.id, pid: p.pid, name: p.name, command: p.command,
        cpu: all.reduce((s, q) => s + cpuPct(q), 0),
        mem: all.reduce((s, q) => s + q.mem, 0),
        children: all.length - 1,
        ports: all.flatMap(q => ports.get(q.pid) || []).sort((a, b) => a.port - b.port),
      });
    }
  }
  previous = { at: now, cpu: cpuNow };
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
      const text = fs.readFileSync('/proc/meminfo', 'utf8');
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

async function listTasks(roots) {
  if (!prevSysCpu) prevSysCpu = readCpuTotals();
  const [table, listeners] = await Promise.all([processTable(), allServers().catch(() => [])]);
  return buildTasks(roots.filter(r => r && r.pid > 1), table, listeners);
}

// End a task and everything it started. Only pids that are a listed task right now can be ended.
async function endTask(pid, roots, self = process.pid) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid < 2 || pid === self) throw new Error('Invalid process.');
  const table = await processTable();
  if (!buildTasks(roots.filter(r => r && r.pid > 1), table, []).some(t => t.pid === pid)) throw new Error('That process is no longer running.');
  const kids = childMap(table);
  const tree = [pid];
  for (let i = 0; i < tree.length; i++) tree.push(...(kids.get(tree[i]) || []).map(k => k.pid).filter(k => !tree.includes(k)));
  // Not taskkill /T: it follows stale parent pids into unrelated processes (see childMap).
  if (process.platform === 'win32') { await execute('taskkill', ['/F', ...tree.flatMap(p => ['/PID', String(p)])], { windowsHide: true }).catch(() => {}); return; }
  for (const p of tree.reverse()) try { process.kill(p, 'SIGTERM'); } catch {}
}

module.exports = { listTasks, endTask, systemStats, buildTasks, parsePs, parseWin, parseCpuTime, displayName };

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
  previous = { at: 1000, cpu: new Map([[11, 1], [12, 0]]) };
  const tasks = buildTasks([{ id: 't1', pid: 10 }, { id: 't2', pid: 20 }, { id: 'gone', pid: 99 }], table,
    [{ pid: 12, port: 5173, url: 'http://localhost:5173' }], 2000);
  assert.equal(tasks.length, 1, 'idle shells add no rows');
  assert.deepEqual({ ...tasks[0], cpu: Math.round(tasks[0].cpu * CPUS) }, { termId: 't1', pid: 11, name: 'vite', command: 'node vite.js --host', cpu: 100, mem: 12000 * 1024, children: 1, ports: [{ port: 5173, url: 'http://localhost:5173' }] });
  const win = parseWin('5|4|1048576|2.5|200|node.exe|"C:\\node.exe" server.js\r\n');
  assert.equal(win.get(5).name, 'server');
  // pid 30 reused by a new shell; 31 is an orphan of the dead old 30, 32 the new shell's real child; wsl.exe is idle.
  const reused = parseWin(['30|1|1|0|500|pwsh.exe|pwsh', '31|30|1|0|100|node.exe|node old.js', '32|30|1|0|600|node.exe|node new.js',
    '40|1|1|0|700|wsl.exe|wsl.exe -d Ubuntu'].join('\n'));
  assert.deepEqual(buildTasks([{ id: 'w', pid: 30 }, { id: 'l', pid: 40 }], reused, []).map(t => t.name), ['new'], 'orphans of a reused pid and idle WSL tabs add no rows');
  const sys = systemStats();
  assert.ok(sys.cpu >= 0 && sys.cpu <= 100 && sys.memTotal > 0 && sys.memUsed >= 0 && sys.cores >= 1, 'systemStats returns valid host telemetry');
  console.log('PASS: tasks parsing, subtree sums, CPU deltas, ports, system stats');
}
