'use strict';
/**
 * Detects whether a PTY session currently has a process running inside it —
 * i.e. something other than the idle shell. Used to decide whether closing a
 * tab should be confirmed before killing the session, and what the workspace
 * buttons in the sidebar show.
 *
 * Linux: inspects /proc. Windows: lists child processes via Get-CimInstance
 * (an idle powershell.exe / cmd.exe / wsl.exe with no busy children counts
 * as idle — never "unknown"); a WSL tab's Linux side is asked through wsl.exe
 * by runningProcessInfoFresh. Other platforms: conservatively assume busy.
 */
const fs = require('fs');
const path = require('path');

function readProc(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

// Per-tick /proc cache: while a poll tick is active (beginProcTick/endProcTick,
// used by main's 1s notify tick), each pid's stat line and cmdline are read at
// most once, however many helpers ask during that tick. Outside a tick the
// cache is off, so fresh callers (quit confirms, agent guards) always re-read.
let _tickCache = null; // Map<pid, {stat?, cmdline?}> while a tick runs
function beginProcTick() { _tickCache = new Map(); }
function endProcTick() { _tickCache = null; }
function tickEntry(pid) {
  if (!_tickCache) return null;
  let e = _tickCache.get(pid);
  if (!e) { e = {}; _tickCache.set(pid, e); }
  return e;
}

// /proc/<pid>/stat is "pid (comm) state ppid ..."; comm itself may contain
// parentheses or spaces, so it spans the first '(' to the LAST ')'.
// Field offsets inside the fields AFTER the closing paren of comm:
// [0]=state, [1]=ppid, [2]=pgrp, [3]=session, [4]=tty_nr, [5]=tpgid, ...
// One read derives comm + state fields; callers must not re-read /comm after
// a successful stat (only the unreadable-stat fallback in compute* may).
function procStat(pid) {
  const e = tickEntry(pid);
  if (e && 'stat' in e) return e.stat;
  const s = readProc(`/proc/${pid}/stat`);
  let stat = null;
  if (s) {
    const open = s.indexOf('('), close = s.lastIndexOf(')');
    if (open !== -1 && close >= open) stat = { comm: s.slice(open + 1, close), fields: s.slice(close + 2).split(' ') };
  }
  if (e) e.stat = stat;
  return stat;
}
function procCmdlineRaw(pid) {
  const e = tickEntry(pid);
  if (e && 'cmdline' in e) return e.cmdline;
  const raw = readProc(`/proc/${pid}/cmdline`);
  if (e) e.cmdline = raw;
  return raw;
}
function procStatFields(pid) {
  return procStat(pid)?.fields || null;
}

const PF_FORKNOEXEC = 0x40;
const SHELL_RE = /^(bash|zsh|sh|fish|dash|ash|ksh|tcsh|csh|pwsh|powershell|cmd|wsl|nu)$/;
const INTERP_RE = /^(node|nodejs|python|python3|python2|ruby|perl|php|deno|bun|lua)$/;
const SCRIPT_EXT_RE = /\.(js|mjs|cjs|ts|py|rb|pl|lua|php|sh)$/i;

function readCmdline(pid) {
  const cmdline = procCmdlineRaw(pid);
  if (!cmdline) return null;
  const text = cmdline.split('\0').filter(Boolean).join(' ').trim();
  return text || null;
}

// Resolve a display-friendly process name from argv when /proc/<pid>/comm
// only reveals the interpreter ("node", "python" etc). Reads cmdline to
// find the script/module the user actually ran.
function processDisplayName(pid, comm) {
  if (comm === 'zcode-cli') return 'zcode'; // ZCode's CLI renames its process (process.title)
  if (!INTERP_RE.test(comm)) return comm;
  return scriptName((procCmdlineRaw(pid) || '').split('\0').filter(Boolean), comm);
}
function scriptName(argv, comm) {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-m' && argv[i + 1]) return argv[i + 1]; // python -m module
    if (a === '-e' || a === '-c' || a.startsWith('-')) continue;
    const name = path.basename(a).replace(SCRIPT_EXT_RE, '');
    if (name) return name;
  }
  return comm;
}

/**
 * @param {number} pid PID of the PTY's direct child (node-pty's pid).
 * @returns {boolean} true when a real process (excluding the idle shell) is
 *   running inside the terminal.
 */
function hasRunningProcess(pid, opts) {
  return runningProcessInfo(pid, opts).running;
}

const _infoMemo = new Map(); // pid -> { ts, info }; opt-in polls only
const INFO_MEMO_MS = 200;
/**
 * Like hasRunningProcess, but also returns the name (comm) of the running
 * process when one is detected — used for quit/close confirmation messages.
 * opts.memo (poll paths only) serves a ~200ms per-pid memo: the hasRunningProcess
 * IPC's non-fresh branch and the notify tick ask for every PTY every second, and
 * the memo collapses those overlapping sync /proc reads. Callers that pass no
 * opts (runningProcessInfoFresh, agent guards, close confirms) stay fresh.
 * @returns {{running: boolean, name: string|null}}
 */
function runningProcessInfo(pid, opts) {
  if (!opts || (!opts.memo && opts !== true)) return computeRunningProcessInfo(pid);
  const now = Date.now();
  const hit = _infoMemo.get(pid);
  if (hit && now - hit.ts < INFO_MEMO_MS) return { ...hit.info };
  const info = computeRunningProcessInfo(pid);
  if (_infoMemo.size > 512) for (const [k, e] of _infoMemo) if (now - e.ts >= INFO_MEMO_MS) _infoMemo.delete(k);
  _infoMemo.set(pid, { ts: now, info: { ...info } });
  return { ...info };
}

function computeRunningProcessInfo(pid) {
  if (process.platform === 'win32') return windowsProcessInfo(pid);
  if (process.platform !== 'linux') return { running: true, name: null };
  if (!pid || pid <= 1) return { running: false, name: null };
  const stat = procStat(pid);
  const fields = stat?.fields || null;
  // node-pty returns just after forkpty: the child can still be a copy of
  // Electron/Node until exec starts the shell. Linux PF_FORKNOEXEC marks that
  // state explicitly; inherited runtime names are not terminal workloads.
  if (fields && (Number(fields[6]) & PF_FORKNOEXEC)) return { running: false, name: null };
  // comm rides along in the stat line already read; re-read /proc/<pid>/comm only when stat was unreadable.
  let comm = stat ? stat.comm.trim() : null;
  if (comm == null) {
    const commRaw = readProc(`/proc/${pid}/comm`);
    if (commRaw == null) return { running: true, name: null }; // cannot inspect — assume busy
    comm = commRaw.trim();
  }
  if (!SHELL_RE.test(comm)) {
    // The PTY's direct child is not a shell (e.g. `exec vim`, a direct
    // command or an app) — a process is definitely running.
    return { running: true, name: processDisplayName(pid, comm) };
  }
  if (!fields) return { running: true, name: null };
  // Foreground process group of the terminal. At an idle prompt the shell's
  // own group owns it; when a job runs (foreground, incl. helpers like
  // `tmux`/`nano`), the job's group takes over.
  const pgrp = parseInt(fields[2], 10);
  const tpgid = parseInt(fields[5], 10);
  if (tpgid !== 0 && tpgid !== pgrp) {
    const jobComm = procStat(tpgid)?.comm ?? readProc(`/proc/${tpgid}/comm`);
    return { running: true, name: jobComm ? processDisplayName(tpgid, jobComm.trim()) : null };
  }
  return { running: false, name: null };
}

// ── Windows ─────────────────────────────────────────────────────────────
// An idle shell (powershell.exe / cmd.exe / wsl.exe / pwsh.exe) with nothing
// running inside it must report idle — never {running:true, name:null},
// which the UI would render as "- unknown" in the workspace button.
// A terminal is busy when the shell has a non-shell descendant (e.g. the
// user ran `node server.js` inside powershell → node.exe child).
// Console helpers (conhost / openconsole) and nested shells are ignored.

// Names that alone mean "idle at a prompt" — never reported as busy.
const WIN_IDLE_RE = /^(powershell|pwsh|cmd|wsl|wslhost|wslrelay|bash|zsh|sh|fish|dash|ash|ksh|tcsh|csh|nu|conhost|openconsole|windowsterminal)$/i;
// npm shims run agents as node → native binary (codex.cmd → node codex.js → codex.exe), and the
// table has no command lines: name the agent under an interpreter, not "node". Mirrors THREAD_HARNESSES bins.
const WIN_AGENT_RE = /^(claude|codex|gemini|agy|opencode|cursor-agent|copilot|amp|qwen|aider|zcode)$/i;
function winWorkload(byParent, pid, base) {
  if (INTERP_RE.test(base.toLowerCase())) {
    const agent = (byParent.get(pid) || []).find(k => WIN_AGENT_RE.test(k.name.replace(/\.exe$/i, '')));
    if (agent) return { running: true, name: agent.name.replace(/\.exe$/i, ''), pid: agent.pid };
  }
  return { running: true, name: base, pid };
}

// Cached whole-system process table: parentPid -> [{pid, name}].
// ponytail: async background refresh avoids blocking main event loop with powershell/wmic
let _winTable = null; // { ts: number, byParent: Map<number, Array<{pid:number,name:string}>> | null }
let _winRefresh = null; // the refresh in flight
let _hasWmic = true;
const WIN_CACHE_TTL = 3000;

// Resolves once this refresh has finished (or failed): guards that act on the answer await it.
function refreshWindowsProcessTable() {
  if (_winRefresh) return _winRefresh;
  return _winRefresh = new Promise(resolve => {
    const done = resolve; // cleared in finally: a synchronous failure here runs before the assignment
    const { execFile } = require('child_process');

    const onOutput = (out) => {
      done();
      if (!out) return;
      const byParent = new Map();
      const byPid = new Map(), createdAt = new Map();
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.includes(':')) {
          // pid:ppid[:created]:name (the worker adds creation time; the CIM fallback doesn't)
          const m = /^(\d+):(\d+):(?:(\d+):)?(.+)$/.exec(trimmed);
          if (!m) continue;
          const pid = parseInt(m[1], 10);
          const ppid = parseInt(m[2], 10);
          const created = Number(m[3]) || 0;
          const name = m[4].trim();
          if (!name || isNaN(pid) || isNaN(ppid)) continue;
          byPid.set(pid, name);
          if (created) createdAt.set(pid, created);
          if (!byParent.has(ppid)) byParent.set(ppid, []);
          byParent.get(ppid).push({ pid, name, created });
        } else if (trimmed.includes(',')) {
          const parts = trimmed.split(',');
          if (parts.length >= 4) {
            const pid = parseInt(parts[parts.length - 1], 10);
            const ppid = parseInt(parts[parts.length - 2], 10);
            const name = parts.slice(1, parts.length - 2).join(',').trim();
            if (!name || isNaN(pid) || isNaN(ppid)) continue;
            byPid.set(pid, name);
            if (!byParent.has(ppid)) byParent.set(ppid, []);
            byParent.get(ppid).push({ pid, name });
          }
        }
      }
      // Windows keeps a dead parent's pid on its orphans; once a new shell reuses that pid they'd read as its jobs.
      for (const [ppid, kids] of byParent) {
        const parent = createdAt.get(ppid);
        if (parent) byParent.set(ppid, kids.filter(k => !k.created || k.created >= parent));
      }
      _winTable = { ts: Date.now(), byParent, byPid };
    };

    const tryPowershell = () => {
      try {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command',
            'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ForEach-Object { "$($_.ProcessId):$($_.ParentProcessId):$($_.Name)" }'],
          { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
          (err, stdout) => {
            done();
            if (err || !stdout) return;
            onOutput(stdout);
          }
        );
      } catch {
        done();
      }
    };

    const fallback = () => { try {
      if (_hasWmic) {
        execFile(
          'wmic',
          ['process', 'get', 'ProcessId,ParentProcessId,Name', '/format:csv'],
          { timeout: 3000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
          (err, stdout) => {
            if (err || !stdout || !stdout.includes(',')) {
              _hasWmic = false;
              tryPowershell();
              return;
            }
            onOutput(stdout);
          }
        );
      } else {
        tryPowershell();
      }
    } catch {
      done();
    } };
    Promise.resolve().then(() => require('./windows-process-snapshot').snapshot()).then(onOutput, fallback);
  }).finally(() => { _winRefresh = null; }).catch(() => {}); // never rejects: load-time and tick refreshes float unawaited
}

// Includes foreground pid + full command line (Linux) for tooltips when closing a tab.
function runningProcessDetails(pid) {
  const info = runningProcessInfo(pid);
  if (!info.running || process.platform !== 'linux') return info;
  const fg = foregroundPid(pid);
  return fg ? { ...info, pid: fg, command: readCmdline(fg) } : info;
}

// Guards that stop an agent or type into it need the processes as of now, not a table up to seconds old.
// wsl: { distro, pane } for a WSL tab. Windows only sees its wsl.exe, so a command running in it reads as idle.
async function runningProcessInfoFresh(pid, wsl = null) {
  if (process.platform === 'win32') await refreshWindowsProcessTable();
  const info = runningProcessDetails(pid);
  if (!wsl || info.running) return info;
  return wslForeground(wsl).then(found => found || info, () => ({ running: true, name: null })); // cannot inspect: assume busy
}

// The tab's shell leads a terminal session and carries the pane id ($1), which its parent (WSL's relay) doesn't: a tmux
// or terminal opened inside the tab is not it. Prints the shell's group, the foreground group, both names and the
// foreground command line. After `set`, $3 $4 $5 $7 are the stat fields ppid, pgrp, session and tpgid.
const WSL_FOREGROUND = `for e in $(grep -lazx "TERMINALVIBE_PANE_ID=$1" /proc/[0-9]*/environ 2>/dev/null); do
p=\${e%/environ}; s=$(cat $p/stat 2>/dev/null) || continue
set -- "$1" \${s##*) }
[ "/proc/$5" = "$p" ] && [ "$7" -gt 0 ] || continue
grep -qazx "TERMINALVIBE_PANE_ID=$1" /proc/$3/environ 2>/dev/null && continue
echo "$4"; echo "$7"; cat $p/comm; cat /proc/$7/comm 2>/dev/null || echo; cat /proc/$7/cmdline 2>/dev/null
break
done; exit 0`;
function wslForeground({ distro, pane }) {
  return new Promise((resolve, reject) => require('child_process').execFile('wsl.exe',
    ['-d', distro, '-e', 'sh', '-c', WSL_FOREGROUND, 'sh', pane], { timeout: 5000, windowsHide: true },
    (err, stdout) => (err ? reject(err) : resolve(parseWslForeground(stdout)))));
}
// Same rule as on Linux: busy when a job, not the shell, owns the terminal. null: the tab's shell wasn't found.
function parseWslForeground(stdout) {
  const [pgrp, fg, shell, comm, ...rest] = stdout.split('\n');
  if (!fg) return null;
  if (fg === pgrp && SHELL_RE.test(shell)) return { running: false, name: null };
  const argv = rest.join('\n').split('\0').filter(Boolean);
  // npm sets its title to the whole command ("npm run build:w", cut at 15 characters): its first word is the name.
  const name = INTERP_RE.test(comm) ? scriptName(argv, comm) : (comm || '').split(' ')[0]; // truncated output may omit comm entirely
  return { running: true, name: name || null, command: argv.join(' ') || null };
}

function windowsProcessTable() {
  const now = Date.now();
  if (!_winTable || (now - _winTable.ts >= WIN_CACHE_TTL)) {
    refreshWindowsProcessTable();
  }
  return _winTable;
}

if (process.platform === 'win32') {
  refreshWindowsProcessTable();
}

function windowsProcessInfo(pid) {
  if (!pid || pid <= 1) return { running: false, name: null };
  let table = null;
  try {
    table = windowsProcessTable();
  } catch {
    table = null;
  }
  // Cannot inspect (no snapshot yet, or the process is newer than it): show
  // idle so tabs stay clean in the sidebar, but flag `unknown` so guards that
  // replace or write into a session refuse instead of trusting it.
  // ponytail: snapshot refreshes every WIN_CACHE_TTL; a job started in an idle
  // shell since the last refresh still reads idle. Await a fresh table in the
  // guards if that matters.
  const own = table && table.byPid.get(pid);
  if (!own) return { running: false, name: null, unknown: true };
  // The PTY child itself can be the workload (an agent launched directly,
  // not through a shell), matching the Linux non-shell direct-child rule.
  const ownBase = own.replace(/\.exe$/i, '');
  const byParent = table.byParent;
  if (!WIN_IDLE_RE.test(ownBase.toLowerCase())) return winWorkload(byParent, pid, ownBase);
  // BFS through nested shells / console helpers (depth-capped) looking for
  // the first real workload process.
  const seen = new Set([pid]);
  let frontier = [pid];
  for (let depth = 0; depth < 3 && frontier.length; depth++) {
    const next = [];
    for (const p of frontier) {
      const kids = byParent.get(p) || [];
      for (const k of kids) {
        if (seen.has(k.pid)) continue;
        seen.add(k.pid);
        const base = k.name.replace(/\.exe$/i, '');
        if (!base) continue;
        if (WIN_IDLE_RE.test(base.toLowerCase())) {
          next.push(k.pid); // nested shell / conhost — look inside it
          continue;
        }
        return winWorkload(byParent, k.pid, base);
      }
    }
    frontier = next;
  }
  return { running: false, name: null };
}

// Resolve at spawn time: cached OSC cwd can lag behind `cd` or a running TUI.
// Other systems retain the renderer's last reported cwd as a fallback.
// Successful lookups are memoized per pid for 1s (spawn bursts / agent-settings
// polls repeat this stat+readlink+statSync); nulls are never cached — a fork
// may exec, or a cwd may appear, at any moment.
const _cwdMemo = new Map(); // pid -> { ts, cwd }
const CWD_MEMO_MS = 1000;
function processWorkingDirectory(pid) {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 1) return null;
  const now = Date.now();
  const hit = _cwdMemo.get(pid);
  if (hit && now - hit.ts < CWD_MEMO_MS) return hit.cwd;
  const fields = procStatFields(pid);
  if (fields && (Number(fields[6]) & PF_FORKNOEXEC)) return null;
  const foreground = fields && Number(fields[5]);
  for (const candidate of new Set([foreground > 1 ? foreground : pid, pid])) {
    try {
      const cwd = fs.readlinkSync(`/proc/${candidate}/cwd`);
      if (path.isAbsolute(cwd) && fs.statSync(cwd).isDirectory()) {
        if (_cwdMemo.size > 512) for (const [k, e] of _cwdMemo) if (now - e.ts >= CWD_MEMO_MS) _cwdMemo.delete(k);
        _cwdMemo.set(pid, { ts: now, cwd });
        return cwd;
      }
    } catch {}
  }
  return null;
}

// The PTY's foreground job (the agent typed at the shell, or the PTY's own child when it was exec'd), Linux only.
// One stat read derives both comm and the foreground group (fields[5]); the
// /comm file is read only when stat was unreadable, matching compute*.
function foregroundPid(pid) {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 1) return null;
  const stat = procStat(pid);
  let comm = stat ? stat.comm.trim() : null;
  if (comm == null) {
    const commRaw = readProc(`/proc/${pid}/comm`);
    if (commRaw == null) return pid; // unreadable (dead pid): not a shell on record — preserve prior ''
    comm = commRaw.trim();
  }
  if (!SHELL_RE.test(comm)) return pid;
  const tpgid = stat ? Number(stat.fields[5]) : NaN;
  return tpgid > 1 ? tpgid : null;
}

module.exports = { hasRunningProcess, runningProcessInfo, runningProcessDetails, runningProcessInfoFresh, parseWslForeground, refreshWindowsProcessTable, processWorkingDirectory, foregroundPid, beginProcTick, endProcTick };
