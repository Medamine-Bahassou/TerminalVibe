// Run: node scripts/bench-app-ram.js <appDir> [<appDir2>]        (test-boot workload, sampled by process type)
//      node scripts/bench-app-ram.js idle <appDir>               (idle launch of the real app via dev server, ~15s settle)
// Samples summed RSS and PSS (smaps_rollup) of the spawned process tree(s)
// every 400ms, classified by process type. No installs; uses each dir's
// existing node_modules. Idle mode uses a throwaway HOME under os.tmpdir().
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

function classify(pid, cmdline, roots) {
  if (roots.has(pid)) {
    if (/dev-server/.test(cmdline)) return 'devserver(node)';
    return /electron/.test(cmdline) ? 'main(electron)' : 'wrapper(node)';
  }
  if (/--type=renderer/.test(cmdline)) return 'renderer';
  if (/--type=gpu-process/.test(cmdline)) return 'gpu';
  if (/--type=utility/.test(cmdline)) return /network\.mojom/.test(cmdline) ? 'network' : 'utility';
  if (/--type=zygote/.test(cmdline)) return 'zygote';
  return 'main(electron)';
}

function treeSample(roots) {
  const ppid = new Map();
  const info = new Map();
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const st = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
      const pp = /^PPid:\s*(\d+)/m.exec(st)?.[1];
      if (pp) ppid.set(pid, Number(pp));
      const r = /^VmRSS:\s*(\d+) kB/m.exec(st)?.[1];
      if (!r) continue;
      let cmd = '', pss = Number(r);
      try { cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\0/g, ' '); } catch {}
      try { const sm = fs.readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8'); const pv = /^Pss:\s*(\d+) kB/m.exec(sm)?.[1]; if (pv) pss = Number(pv); } catch {}
      info.set(pid, { kb: Number(r), pss, type: classify(pid, cmd, roots) });
    } catch {}
  }
  const types = {}, pssTypes = {};
  let total = 0, pssTotal = 0;
  for (const [pid, e] of info) {
    let p = pid, hit = false, guard = 0;
    while (p && guard++ < 64) { if (roots.has(p)) { hit = true; break; } p = ppid.get(p); }
    if (!hit) continue;
    total += e.kb;
    pssTotal += e.pss;
    types[e.type] = (types[e.type] || 0) + e.kb;
    pssTypes[e.type] = (pssTypes[e.type] || 0) + e.pss;
  }
  return { total: total / 1024, pssTotal: pssTotal / 1024, types, pssTypes };
}

function summarize(samples) {
  const peak = samples.length ? Math.max(...samples.map(s => s.total)) : 0;
  const secondHalf = samples.slice(Math.floor(samples.length / 2));
  const med = arr => { const v = [...arr].sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 0; };
  const steadyTotal = med(secondHalf.map(s => s.total));
  const steadyPss = med(secondHalf.map(s => s.pssTotal));
  const typeNames = new Set();
  secondHalf.forEach(s => Object.keys(s.types).forEach(t => typeNames.add(t)));
  const byType = {}, pssByType = {};
  for (const t of typeNames) {
    byType[t] = Math.round(med(secondHalf.map(s => (s.types[t] || 0) / 1024)) * 10) / 10;
    pssByType[t] = Math.round(med(secondHalf.map(s => (s.pssTypes[t] || 0) / 1024)) * 10) / 10;
  }
  return { peak: Math.round(peak * 10) / 10, steady: Math.round(steadyTotal * 10) / 10, pss: Math.round(steadyPss * 10) / 10, byType, pssByType };
}

function printResult(label, r, code, pass, samples) {
  console.log(label.padEnd(22) + 'peak ' + String(r.peak).padStart(7) + 'MB  steadyRSS ' + String(r.steady).padStart(7) + 'MB  steadyPSS ' + String(r.pss).padStart(7) + 'MB  samples=' + samples + ' exit=' + code + ' pass=' + pass);
  for (const [t, mb] of Object.entries(r.byType).sort((a, b) => b[1] - a[1])) console.log('           ' + t.padEnd(18) + mb + 'MB RSS / ' + (r.pssByType[t] ?? '?') + 'MB PSS');
}

async function measureBoot(dir) {
  const child = spawn('node', ['scripts/test-boot.js'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const roots = new Set([child.pid]);
  const samples = [];
  const timer = setInterval(() => { try { const s = treeSample(roots); if (s.total > 0) samples.push(s); } catch {} }, 400);
  const code = await new Promise(res => child.on('close', res));
  clearInterval(timer);
  return { ...summarize(samples), code, pass: /PASS/.test(out), samples: samples.length };
}

function waitPort(port, ms = 8000) {
  const t0 = Date.now();
  return (async () => {
    while (Date.now() - t0 < ms) {
      const ok = await new Promise(res => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });
      if (ok) return true;
      await new Promise(r => setTimeout(r, 200));
    }
    return false;
  })();
}

async function measureIdle(dir) {
  let electronBin;
  try { electronBin = require(path.join(dir, 'node_modules', 'electron')); } catch { electronBin = path.join(dir, 'node_modules', 'electron', 'dist', 'electron'); }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-idle-'));
  const PORT = 7799;
  const dev = spawn('node', ['electron/dev-server.js'], { cwd: dir, env: { ...process.env, APP_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let devOut = '';
  dev.stdout.on('data', d => { devOut += d; });
  dev.stderr.on('data', d => { devOut += d; });
  const up = await waitPort(PORT);
  if (!up) { try { dev.kill('SIGKILL'); } catch {} throw new Error('dev server did not start: ' + devOut.slice(-300)); }
  const child = spawn(electronBin, ['.', '--no-sandbox'], { cwd: dir, env: { ...process.env, HOME: home, USERPROFILE: home, ELECTRON_ENABLE_LOGGING: '0', TV_DEV_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const roots = new Set([child.pid, dev.pid]);
  const samples = [];
  const timer = setInterval(() => { try { const s = treeSample(roots); if (s.total > 0) samples.push(s); } catch {} }, 400);
  await new Promise(r => setTimeout(r, 15000));
  clearInterval(timer);
  try { child.kill('SIGTERM'); } catch {}
  try { dev.kill('SIGTERM'); } catch {}
  const code = await new Promise(res => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); dev.kill('SIGKILL'); } catch {} res(null); }, 3000);
    child.on('close', c => { clearTimeout(t); res(c); });
  });
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
  const settled = samples.slice(20); // after ~8s settle
  return { ...summarize(settled.length >= 5 ? settled : samples), code, pass: !/FATAL|Failed to start|ERR_CONNECTION_REFUSED/.test(out), samples: samples.length, outTail: out.slice(-400) };
}

(async () => {
  const args = process.argv.slice(2);
  const idle = args.includes('idle');
  const dirs = args.filter(a => a !== 'idle');
  if (dirs.length < 1) { console.error('usage: node scripts/bench-app-ram.js [idle] <appDir> [<appDir2>]'); process.exit(2); }
  if (idle) {
    const r = await measureIdle(dirs[0]);
    printResult('idle current', r, r.code, r.pass, r.samples);
    if (!r.pass) console.log('idle output tail:', r.outTail);
    return;
  }
  const labels = dirs.length > 1 ? ['OLD', 'NEW'] : ['current'];
  const results = [];
  for (let i = 0; i < dirs.length; i++) {
    const r = await measureBoot(dirs[i]);
    results.push(r);
    printResult(labels[i], r, r.code, r.pass, r.samples);
  }
  if (results.length === 2 && results[0].steady > 0 && results[1].steady > 0) {
    console.log('steady RSS delta: ' + (results[0].steady - results[1].steady).toFixed(1) + 'MB saved, PSS delta: ' + (results[0].pss - results[1].pss).toFixed(1) + 'MB saved');
  }
})().catch(e => { console.error(e); process.exit(1); });
