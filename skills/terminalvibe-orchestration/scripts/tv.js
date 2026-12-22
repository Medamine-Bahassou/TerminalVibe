#!/usr/bin/env node
// Portable client: Node.js 18+, no npm dependencies.
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { execFile } = require('child_process');

function run(file, args, options = {}) {
  const { input, ...settings } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout: 10000, windowsHide: true, ...settings },
      (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
    child.stdin.on('error', () => {}); // The child may exit before consuming input.
    child.stdin.end(input);
  });
}

function linuxPath(value, distro) {
  const unc = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(.*)$/i.exec(value);
  if (unc) {
    if (unc[1].toLowerCase() !== distro.toLowerCase()) throw new Error('Paths belong to different WSL distributions');
    return unc[2].replace(/\\/g, '/') || '/';
  }
  if (/^[A-Za-z]:[\\/]/.test(value)) return `/mnt/${value[0].toLowerCase()}${value.slice(2).replace(/\\/g, '/')}`;
  return value;
}

function wslInvocation(args, cwd, env = process.env, script = __filename) {
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(.*)$/i.exec(cwd);
  if (!match) return null;
  const distro = match[1];
  const forwarded = args.map((arg, i) => ['--file', '--instance', '--cwd'].includes(args[i - 1]) && arg !== '-'
    ? linuxPath(arg, distro) : arg);
  const vars = [];
  for (const name of ['TERMINALVIBE_CONTROL_FILE', 'TERMINALVIBE_PANE_ID']) {
    if (env[name]) vars.push(`${name}=${linuxPath(env[name], distro)}`);
  }
  if (env.USERPROFILE) vars.push(`TERMINALVIBE_WINDOWS_HOME=${linuxPath(env.USERPROFILE, distro)}`);
  return ['--distribution', distro, '--cd', linuxPath(cwd, distro), '--exec', '/usr/bin/env', ...vars,
    'node', linuxPath(script, distro), ...forwarded];
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function instances(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(f => /^instance-\d+\.json$/.test(f)).flatMap(name => {
    const file = path.join(directory, name);
    try {
      const d = readJson(file);
      let alive = true;
      try { process.kill(d.pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
      // Seed the descriptor cache with the parse we just did (loadDescriptor
      // would otherwise re-read/re-parse the same file for the RPC).
      try {
        const url = new URL(d.url);
        if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/rpc') descriptorCache.set(file, { d, url });
      } catch {}
      return [{ file, pid: d.pid, alive }];
    } catch { return []; } // Ignore a partially written/crashed descriptor.
  });
}

// PIDs above this process. The TerminalVibe instance hosting the calling pane
// is one of them, which beats any inherited (possibly stale) descriptor path.
function ancestorPids(pid = process.ppid) {
  const pids = new Set();
  if (process.platform === 'darwin') {
    // One `ps` spawn for the whole table instead of one per ancestor hop.
    let ppidOf = null;
    try {
      ppidOf = new Map();
      const out = require('child_process').execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' });
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
        if (m) ppidOf.set(Number(m[1]), Number(m[2]));
      }
    } catch { return pids; }
    for (let i = 0; pid > 1 && i < 64 && !pids.has(pid); i++) {
      pids.add(pid);
      pid = ppidOf.get(pid) || 0;
    }
    return pids;
  }
  for (let i = 0; pid > 1 && i < 64 && !pids.has(pid); i++) {
    pids.add(pid);
    try {
      pid = process.platform === 'linux'
        ? Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1])
        : 0;
    } catch { break; }
  }
  return pids;
}

function selectInstance(found, envDescriptor, ancestors = ancestorPids()) {
  const live = found.filter(d => d.alive);
  const own = live.filter(d => ancestors.has(d.pid));
  if (own.length === 1) return own[0].file;
  const inherited = envDescriptor && found.find(d => path.resolve(d.file) === path.resolve(envDescriptor));
  // A descriptor outside the scanned directory (WSL relay, custom path) is trusted as given.
  if (envDescriptor && (inherited ? inherited.alive : fs.existsSync(envDescriptor))) return envDescriptor;
  if (live.length === 1) return live[0].file;
  if (live.length > 1) throw new Error(`Multiple live instances (${live.map(d => d.pid).join(', ')}) and none hosts this process; select one with --instance FILE.`);
  return null;
}

async function resolveLauncher(provider) {
  if (!['claude', 'codex'].includes(provider)) throw new Error('Use --provider claude or codex; use launch with explicit argv for other agents');
  const home = os.homedir();
  const names = process.platform === 'win32' ? [`${provider}.exe`, provider] : [provider];
  const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(home, '.local', 'bin')];
  const candidates = dirs.filter(Boolean).flatMap(dir => names.map(name => path.join(dir, name)));
  // WSL can use the Windows native launcher without a temporary shell adapter.
  // Use the calling user's home, never scan other Windows users' installations.
  const windowsHome = process.env.TERMINALVIBE_WINDOWS_HOME || /^\/mnt\/[a-z]\/Users\/[^/]+/i.exec(__filename)?.[0];
  if (process.platform === 'linux' && windowsHome) candidates.push(path.join(windowsHome, '.local', 'bin', `${provider}.exe`));
  const failures = [];
  for (const file of new Set(candidates)) {
    try { fs.accessSync(file, fs.constants.X_OK); } catch { continue; }
    try {
      const version = await run(file, ['--version'], { timeout: 4000 });
      return { provider, argv: [file], promptStyle: 'positional', version };
    } catch { failures.push(file); }
  }
  throw new Error(`${provider} launcher unavailable${failures.length ? ` (failed --version: ${failures.join(', ')})` : ''}. No provider was substituted.`);
}

const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 4 });
const descriptorCache = new Map();
function loadDescriptor(descriptor) {
  const hit = descriptorCache.get(descriptor);
  if (hit) return hit;
  const d = readJson(descriptor);
  const url = new URL(d.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/rpc') throw new Error('Invalid local control endpoint');
  const entry = { d, url };
  descriptorCache.set(descriptor, entry);
  return entry;
}

async function rpc(descriptor, method, params = {}, timeoutMs = 20000) {
  const { d, url } = loadDescriptor(descriptor);
  const body = JSON.stringify({ method, params });
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', agent: keepAliveAgent, headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      const chunks = [];
      res.on('data', data => { chunks.push(data); });
      res.on('end', () => {
        try {
          const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (reply.error || res.statusCode !== 200) reject(new Error(reply.error || `HTTP ${res.statusCode}`));
          else resolve(reply.result);
        } catch (err) { reject(err); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Request timed out; inspect list before retrying a mutation')));
    req.on('error', reject);
    req.end(body);
  });
}

async function snapshots(descriptor, launches) {
  // One bounded snapshot, not a provider-specific readiness/authentication poll.
  await new Promise(resolve => setTimeout(resolve, 750));
  return Promise.all(launches.map(async pane => {
    try { return { paneId: pane.id, ...await rpc(descriptor, 'read', { paneId: pane.id, lines: 40 }) }; }
    catch (error) { return { paneId: pane.id, error: error.message }; }
  }));
}

async function main(args) {
  const originalArgs = [...args];
  const method = args.shift();
  if (!method || method === '--help') {
    console.log('tv.js pair --provider claude|codex [--prompt TEXT] [--cwd DIR]\ntv.js context [--provider claude|codex]\ntv.js instances | list | launch|arrange --file FILE|- | read|send|focus|resize|place|navigate|act|screenshot JSON [--out FILE]\ntv.js secret-list | secret-request JSON | secret-exec JSON\nsecret-request: {name:"API_KEY",reason:"Why it is needed",replace?:false} (prompts user; returns only variable name, never value)\nsecret-exec: {secrets:["API_KEY"],cwd:"/abs/dir",command:"..."|argv:[...],timeoutMs?:60000} (injects secrets and redacts output)\nnavigate: {paneId?,tabId?,newTab?:bool,url?:"https://example.com/",action?:"back"|"forward"|"reload"|"stop",wait?:true|"dom"|"load",timeoutMs?:10000,read?:true|opts}\nact (trusted Chromium input + live Skydive cursor; batch 1–100 via steps[]): {paneId?,tabId?,action:"click"|"dblclick"|"type"|"paste"|"select"|"check"|"scroll"|"wheel"|"hover"|"move"|"mouseDown"|"mouseUp"|"press"|"keyDown"|"keyUp"|"back"|"forward"|"reload"|"wait"|"waitFor"|"comment"|"drag"|"release"|"left_click"|"right_click"|"middle_click"|"double_click"|"mouse_move"|"key"|"hotkey"|"done",keys?:["Control","a"],target:{ref|selector|role|name|text|label|nth|exact|offset|x,y},button?:"left"|"right"|"middle",clickCount?:1-3,modifiers?:[],to?,points?:[],segments?:1-200,durationMs?:0-5000,html5?,text?,clear?,submit?,delayMs?:0-200,value?,label?,index?,checked?,key?,repeat?:1-50,holdMs?:0-5000,dy?,dx?,smooth?,steps?:1-40,ms?,gone?,enabled?,urlContains?,until?:"<JS expr polled in guest ~8ms until truthy; value=result.value>",fast?/turbo?:bool,timeoutMs?,optional?,shape?,id?,ttl?,steps?:[...],paceMs?,awaitAnimation?,probe?:"<JS expr evaluated before/after; unchanged=no-effect",checkpoint?:true|{read?,screenshot?,probe?},read?:true|opts,finish?} — type/paste refuse password fields; finish:true releases held keys/buttons and hides cursor\nscreenshot: {paneId?,format?:"jpeg"|"png",quality?:72,maxWidth?:1280} [--out FILE] — captures the embedded browser page\nlaunch in current split: {workspaceId,anchorPaneId,placement:{mode:"tab"},layout:LEAF}\nlaunch browser leaf: {name:"Browser",type:"browser",url:"https://example.com/"}\nread: terminal {paneId?,lines:100} or browser {paneId?,browser?:true,maxChars?:20000,offset?:0,noText?:true,noRects?:true,shadow?:true,viewportOnly?:true}\nresize: {paneId,width:"min"|"auto"|PIXELS,height:"min"|"auto"|PIXELS}\nplace: {paneId,anchorPaneId,side:"left"|"right"|"top"|"bottom",compact:true}\npaneId defaults to TERMINALVIBE_PANE_ID for act, navigate, read, screenshot and secret-*. The instance hosting this process is selected automatically, then TERMINALVIBE_CONTROL_FILE, then a sole live instance. Use --instance FILE otherwise.\nlaunch --inspect includes pane snapshots. JSON also accepts --file FILE|- (UTF-8 BOM supported).');
    return;
  }
  let descriptor = process.env.TERMINALVIBE_CONTROL_FILE;
  const index = args.indexOf('--instance');
  if (index !== -1) {
    if (!args[index + 1]) throw new Error('--instance needs a file');
    descriptor = args[index + 1]; args.splice(index, 2);
  }
  const directory = path.join(os.homedir(), '.terminalvibe', 'control');
  const needsScan = method === 'instances' || index === -1 || (process.platform === 'win32' && !descriptor);
  const found = needsScan ? instances(directory) : [];
  // Resolve the distro from the actual UNC cwd; never ask the agent to probe
  // both OSes or feed Linux paths through a Git Bash shell.
  if (process.platform === 'win32' && (descriptor?.startsWith('/') || (!descriptor && !found.some(d => d.alive)))) {
    const relay = wslInvocation(originalArgs, process.cwd());
    if (relay) {
      const fromStdin = originalArgs.some((arg, i) => arg === '--file' && originalArgs[i + 1] === '-');
      console.log(await run('wsl.exe', relay, { timeout: 45000, maxBuffer: 4 * 1024 * 1024,
        input: fromStdin ? fs.readFileSync(0) : undefined }));
      return;
    }
  }
  if (method === 'instances') {
    // Never print the bearer token.
    console.log(JSON.stringify(found, null, 2));
    return;
  }
  if (!['context', 'pair', 'list', 'launch', 'arrange', 'read', 'send', 'focus', 'resize', 'place', 'navigate', 'act', 'run', 'evaluate', 'screenshot', 'secret-request', 'secret-list', 'secret-exec'].includes(method)) throw new Error('Unknown method (use --help)');
  if (index === -1) descriptor = selectInstance(found, descriptor);
  if (!descriptor) throw new Error('No live instance found. Start TerminalVibe or pass --instance FILE from the backend OS.');
  if (method === 'context' || method === 'pair') {
    const options = {};
    while (args.length) {
      const key = args.shift();
      if (!['--provider', '--prompt', '--cwd'].includes(key) || !args.length || options[key] !== undefined) throw new Error('Use --provider NAME, --prompt TEXT and --cwd DIR');
      options[key] = args.shift();
    }
    if (method === 'pair' && !options['--provider']) throw new Error('pair requires an explicit --provider claude|codex');
    const [state, launcher] = await Promise.all([
      rpc(descriptor, 'list'), options['--provider'] ? resolveLauncher(options['--provider']) : null
    ]);
    const parentPaneId = process.env.TERMINALVIBE_PANE_ID;
    const workspaceId = state.workspaces.find(w => w.panes.some(p => p.id === parentPaneId))?.id || state.activeWorkspaceId;
    const cwd = path.resolve(options['--cwd'] || process.cwd());
    if (method === 'context') {
      console.log(JSON.stringify({ instance: descriptor, platform: process.platform, cwd, workspaceId, launcher, ...state }, null, 2));
      return;
    }
    if (!state.capabilities?.launchIntoWorkspace) throw new Error('Running app is older than this skill; update/restart the backend and refresh the page (closes dev terminals).');
    if (!workspaceId) throw new Error('No active workspace; select one in TerminalVibe first.');
    const prompt = options['--prompt'] || 'Reply with READY, then wait for further instructions.';
    const result = await rpc(descriptor, 'launch', {
      workspaceId, placement: { split: 'column', compact: !!state.capabilities?.compactPanes,
        ...(state.capabilities?.compactPanes ? {} : { sizes: [35, 65] }) },
      layout: { split: 'row', children: [1, 2].map(n => ({ name: `${launcher.provider} ${n}`, cwd, argv: [...launcher.argv, prompt] })) }
    });
    console.log(JSON.stringify({ ...result, launcher, snapshots: await snapshots(descriptor, result.launches),
      note: 'Spawn results and output snapshots only; authentication/readiness is not inferred. Do not retry this launch to wait for output.' }, null, 2));
    return;
  }
  const inspect = args.includes('--inspect');
  if (inspect) {
    if (method !== 'launch') throw new Error('--inspect is only supported for launch');
    args.splice(args.indexOf('--inspect'), 1);
  }
  let outFile = null;
  const outIdx = args.indexOf('--out');
  if (outIdx !== -1) {
    if (method !== 'screenshot') throw new Error('--out is only supported for screenshot');
    if (!args[outIdx + 1]) throw new Error('--out needs a file path');
    outFile = args[outIdx + 1]; args.splice(outIdx, 2);
  }
  let params = {};
  if (args[0] === '--file' && args.length === 2) params = readJson(args[1] === '-' ? 0 : args[1]);
  else if (args.length === 1) params = JSON.parse(args[0]);
  else if (args.length) throw new Error('Pass one JSON argument or --file FILE|-');
  const hasBrowser = node => !!node && (node.type === 'browser' || node.url !== undefined ||
    (Array.isArray(node.children) && node.children.some(hasBrowser)));
  const hasSecrets = node => !!node && (Array.isArray(node.secrets) && node.secrets.length > 0 ||
    (Array.isArray(node.children) && node.children.some(hasSecrets)));
  if (['secret-request', 'secret-list', 'secret-exec', 'act', 'run', 'evaluate', 'navigate', 'read', 'screenshot'].includes(method) || (method === 'launch' && hasSecrets(params.layout))) {
    if (params.paneId === undefined && process.env.TERMINALVIBE_PANE_ID) params.paneId = process.env.TERMINALVIBE_PANE_ID;
  }
  if (method === 'secret-exec' && params.cwd === undefined) {
    params.cwd = path.resolve(process.cwd());
  }
  if (method === 'launch' && params.placement?.mode === 'tab' && !(await rpc(descriptor, 'list', { capsOnly: true })).capabilities?.launchAsTab) {
    throw new Error('The running TerminalVibe backend/page lacks launchAsTab. No panes were changed. Save active terminal work, restart the backend and refresh the page (or restart Electron), then retry.');
  }
  // Backend enforces browserNavigate/browserAct via dispatchWithCapabilities, so skip the
  // extra client-side list round-trip on hot browser calls (only translate Unknown method).
  const preflightCap = method === 'launch' && hasBrowser(params.layout) ? 'browserLaunch'
    : (['secret-request', 'secret-list', 'secret-exec'].includes(method) || (method === 'launch' && hasSecrets(params.layout))) ? 'secretRequest'
    : null;
  if (preflightCap && !(await rpc(descriptor, 'list', { capsOnly: true })).capabilities?.[preflightCap]) {
    throw new Error(`The running TerminalVibe backend/page lacks ${preflightCap}. No panes were changed. Save active terminal work, restart the dev backend and refresh the tab (or restart Electron), then retry. Do not relaunch to work around this mismatch.`);
  }
  const longBrowser = method === 'run' || method === 'evaluate' || (method === 'act' && (Array.isArray(params.steps) || params.action === 'waitFor' || params.action === 'drag' || params.action === 'type'))
    || (method === 'navigate' && !!(params.wait || params.read));
  const timeoutMs = method === 'secret-request' || method === 'secret-exec' ? 310000 : longBrowser ? 95000 : 20000;
  let result;
  try {
    result = await rpc(descriptor, method, params, timeoutMs);
  } catch (err) {
    if ((method === 'act' || method === 'navigate' || method === 'screenshot') && /Unknown method/i.test(err.message)) {
      const cap = method === 'act' ? 'browserAct' : method === 'screenshot' ? 'browserScreenshot' : 'browserNavigate';
      throw new Error(`The running TerminalVibe backend/page lacks ${cap}. No panes were changed. Save active terminal work, restart the dev backend and refresh the tab (or restart Electron), then retry.`);
    }
    throw err;
  }
  if (inspect) result.snapshots = await snapshots(descriptor, result.launches);
  if (outFile && method === 'screenshot' && typeof result?.data === 'string') {
    fs.writeFileSync(outFile, Buffer.from(result.data, 'base64'));
    const { data, ...meta } = result;
    console.log(JSON.stringify({ ...meta, savedTo: path.resolve(outFile), bytes: Buffer.byteLength(data, 'base64') }, null, 2));
    return;
  }
  // Pretty-print small results for humans; large browser payloads (snapshots,
  // screenshots) go out compact — agents parse this, indentation is pure bytes.
  const compact = JSON.stringify(result);
  console.log(compact && compact.length > 8192 ? compact : JSON.stringify(result, null, 2));
}
if (require.main === module) main(process.argv.slice(2)).catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => keepAliveAgent.destroy());
module.exports = { main, linuxPath, wslInvocation, instances, resolveLauncher, ancestorPids, selectInstance };
