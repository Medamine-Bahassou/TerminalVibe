const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

function wslLocation(cwd, platform) {
  if (typeof cwd !== 'string') return null;
  return platform === 'win32' && /^[\\/]{2}wsl(?:\.localhost|\$)[\\/]([^\\/]+)([\\/].*)?$/i.exec(cwd);
}

function gitHostPath(cwd, gitPath, platform = process.platform) {
  const wsl = wslLocation(cwd, platform);
  return wsl ? path.win32.join('\\\\wsl.localhost\\' + wsl[1], gitPath) : gitPath;
}

function gitInvocation(cwd, args, platform = process.platform, systemRoot = process.env.SystemRoot || 'C:\\Windows') {
  const wsl = wslLocation(cwd, platform);
  if (wsl) return {
    file: path.win32.join(systemRoot, 'System32', 'wsl.exe'),
    args: ['--distribution', wsl[1], '--cd', (wsl[2] || '/').replace(/\\/g, '/'), '--exec', 'git', ...args],
    cwd: os.tmpdir(),
  };
  return { file: 'git', args, cwd };
}

function runGitOnce(cwd, args, env) {
  const command = gitInvocation(cwd, args);
  if (env?.GIT_INDEX_FILE && wslLocation(cwd, process.platform)) {
    env = { ...env, WSLENV: [env.WSLENV, "GIT_INDEX_FILE/p"].filter(Boolean).join(":") };
  }
  return new Promise(resolve => execFile(command.file, command.args,
    { cwd: command.cwd, env, windowsHide: true, timeout: 15000, maxBuffer: 64 << 20 },
    (err, out, errOut) => resolve({ ok: !err, out: String(out || ''),
      error: err && (String(errOut || '').trim().split(/\r?\n/).pop() || err.message) })));
}

// Concurrent identical queries (branch/status/rev-parse polls for several panes of one
// folder, a snapshot's rev-parse racing a branch refresh) spawn git once; every caller
// still gets its own result object. In-flight only — never a TTL — so a mutation is
// never served a stale answer once it has finished, and callers whose env differs
// (a snapshot's throwaway GIT_INDEX_FILE) never share a run.
const _gitInFlight = new Map(); // key -> Promise<{ok,out,error}>
function runGit(cwd, args, env) {
  let key = null;
  try {
    const envKey = env ? Object.keys(env).sort().map(k => `${k}=${env[k]}`).join('\0') : '';
    key = `${cwd}\0${args.join('\0')}\0${envKey}`;
  } catch { key = null; }
  if (!key) return runGitOnce(cwd, args, env);
  const hit = _gitInFlight.get(key);
  if (hit) return hit.then(r => ({ ...r }));
  const tracked = runGitOnce(cwd, args, env).finally(() => { if (_gitInFlight.get(key) === tracked) _gitInFlight.delete(key); });
  _gitInFlight.set(key, tracked);
  return tracked.then(r => ({ ...r }));
}

// A WSL folder's Linux $HOME in its distro ('' when it can't be read); null for a folder outside WSL.
// A distro's $HOME does not change mid-session, and asking costs a wsl.exe spawn (a VM boot when
// cold), so the answer is cached per distro for 30s, in-flight included.
const _wslHomeCache = new Map(); // distro -> { at, promise }
const WSL_HOME_TTL_MS = 30000;
function wslHome(cwd) {
  const wsl = wslLocation(cwd, process.platform);
  if (!wsl) return Promise.resolve(null);
  const hit = _wslHomeCache.get(wsl[1]);
  if (hit && Date.now() - hit.at < WSL_HOME_TTL_MS) return hit.promise;
  const promise = new Promise(resolve => execFile(gitInvocation(cwd, []).file, ['--distribution', wsl[1], '--exec', 'sh', '-c', 'printf %s "$HOME"'],
    { windowsHide: true, timeout: 15000 }, (err, out) => resolve(err ? '' : String(out || '').trim())));
  _wslHomeCache.set(wsl[1], { at: Date.now(), promise });
  return promise;
}

module.exports = { gitInvocation, gitHostPath, runGit, wslHome };
