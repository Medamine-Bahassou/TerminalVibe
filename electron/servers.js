const { execFile } = require('child_process');
const { promisify } = require('util');
const execute = promisify(execFile);
// A cold PowerShell loading the NetTCPIP/CIM modules can take over 8s (seen on CI runners).
const TIMEOUT = process.platform === 'win32' ? 30000 : 8000;

function parseSs(output) {
  return output.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const endpoint = line.trim().split(/\s+/)[3] || '';
    const colon = endpoint.lastIndexOf(':');
    return { address: endpoint.slice(0, colon).replace(/^\[|\]$/g, '').replace(/%.*/, ''),
      port: Number(endpoint.slice(colon + 1)), pid: Number(/pid=(\d+)/.exec(line)?.[1]) || null,
      process: /users:\(\("([^"]+)"/.exec(line)?.[1] || null };
  });
}

// The Windows helper's "address|port|pid|name" lines.
const parsePorts = output => output.split('\n').filter(Boolean).map(line => {
  const [address, port, pid, ...name] = line.split('|');
  return { address, port: Number(port), pid: Number(pid) || null, process: name.join('|') || null };
});

function parseLsof(output) {
  let pid = null, name = null;
  const listeners = [];
  for (const line of output.split(/\r?\n/)) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    if (line[0] === 'c') name = line.slice(1);
    if (line[0] !== 'n') continue;
    const endpoint = line.slice(1), colon = endpoint.lastIndexOf(':');
    listeners.push({ address: endpoint.slice(0, colon).replace(/^\[|\]$/g, ''), port: Number(endpoint.slice(colon + 1)), pid, process: name });
  }
  return listeners;
}

function normalize(listeners) {
  const unique = new Map();
  for (const item of listeners) {
    if (!Number.isInteger(item.port) || item.port < 1 || item.port > 65535 || !item.address) continue;
    const host = ['*', '0.0.0.0', '::'].includes(item.address) ? 'localhost' : item.address;
    const key = `${host}:${item.port}`;
    const authority = host.includes(':') ? `[${host}]` : host;
    const previous = unique.get(key);
    unique.set(key, { ...item, pid: item.pid || previous?.pid || null, process: item.process || previous?.process || null,
      url: `${[443, 8443].includes(item.port) ? 'https' : 'http'}://${authority}:${item.port}` });
  }
  return [...unique.values()].sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
}

let pending;
async function allServers() {
  if (pending) return pending;
  pending = (async () => {
    const options = { timeout: TIMEOUT, maxBuffer: 2 * 1024 * 1024, windowsHide: true };
    if (process.platform === 'win32') {
      const list = await require('./windows-process-snapshot').helperList('ports').catch(() => null);
      if (list != null) return normalize(parsePorts(list));
      const command = "$ErrorActionPreference='Stop'; $names=@{}; Get-Process | ForEach-Object { $names[[int]$_.Id]=$_.ProcessName }; @(Get-NetTCPConnection -State Listen -ErrorAction Stop | ForEach-Object { @{address=$_.LocalAddress;port=[int]$_.LocalPort;pid=[int]$_.OwningProcess;process=$names[[int]$_.OwningProcess]} }) | ConvertTo-Json -Compress";
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options);
      const result = stdout.trim() ? JSON.parse(stdout.replace(/^\uFEFF/, '')) : [];
      return normalize(Array.isArray(result) ? result : [result]);
    }
    if (process.platform === 'linux') {
      const { stdout } = await execute('ss', ['-H', '-ltnp'], options);
      return normalize(parseSs(stdout));
    }
    if (process.platform === 'darwin') {
      try {
        const { stdout } = await execute('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], options);
        return normalize(parseLsof(stdout));
      } catch (error) { if (error.code === 1 && !error.stdout && !error.stderr) return []; throw error; }
    }
    throw new Error('Server discovery is not supported on this platform.');
  })();
  try { return await pending; } finally { pending = null; }
}

// pid -> parent pid from "pid ppid [startTicks]" lines. Windows never clears a
// dead parent's PID, so once it is recycled (e.g. by TerminalVibe itself) every
// orphan would look like its child: drop links to a parent younger than its child.
function parseParents(output) {
  const rows = new Map();
  for (const line of output.split(/\r?\n/)) {
    const [pid, ppid, start] = line.trim().split(/\s+/).map(Number);
    if (pid) rows.set(pid, { ppid, start: start || 0 });
  }
  const parents = new Map();
  for (const [pid, { ppid, start }] of rows) {
    if (!(rows.get(ppid)?.start > start)) parents.set(pid, ppid);
  }
  return parents;
}

// Several panes polling at once used to spawn this (a cold PowerShell CIM query on
// Windows) once per caller. Share the in-flight run and keep the table for 1s: parentage
// is stable at that scale, and the next poll after it re-reads. Errors are never cached.
let _parentsPending = null, _parentsCache = null; // { at, map }
const PARENTS_TTL_MS = 1000;
async function processParents() {
  if (_parentsCache && Date.now() - _parentsCache.at < PARENTS_TTL_MS) return _parentsCache.map;
  if (_parentsPending) return _parentsPending;
  _parentsPending = (async () => {
    const options = { timeout: TIMEOUT, maxBuffer: 8 * 1024 * 1024, windowsHide: true };
    const { stdout } = process.platform === 'win32'
      ? await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks)" }'], options)
      : await execute('ps', ['-A', '-o', 'pid=,ppid='], options);
    return parseParents(stdout);
  })();
  try {
    const map = await _parentsPending;
    _parentsCache = { at: Date.now(), map };
    return map;
  } finally { _parentsPending = null; }
}

// Listening servers. With `root`, only servers started from inside it (its
// descendants, e.g. commands run in TerminalVibe terminals) — not root itself.
async function listRunningServers(root) {
  const servers = await allServers();
  if (!root) return servers;
  const parents = await processParents();
  return servers.filter(server => {
    let pid = parents.get(server.pid);
    for (let hops = 0; pid && hops < 64; hops++, pid = parents.get(pid)) if (pid === root) return true;
    return false;
  });
}

// Stop a listening server from the list. Re-check the listener first so a
// recycled PID is never signalled, and never stop TerminalVibe itself.
async function killServer(pid, port, self = process.pid) {
  pid = Number(pid); port = Number(port);
  if (!Number.isInteger(pid) || pid < 2 || !Number.isInteger(port)) throw new Error('Invalid server.');
  if (pid === self) throw new Error('This server is TerminalVibe itself.');
  if (!(await allServers()).some(server => server.pid === pid && server.port === port)) {
    throw new Error('That server is no longer listening.');
  }
  try { process.kill(pid, 'SIGTERM'); }
  catch (err) { // exited between the re-check and the signal
    if (err.code === 'ESRCH') throw new Error('That server is no longer listening.');
    throw err;
  }
}

module.exports = { listRunningServers, killServer, allServers, parseSs, parseLsof, parseParents, normalize };
