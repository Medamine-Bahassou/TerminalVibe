const fs = require('fs');
const path = require('path');
const os = require('os');

const NAME = 'terminalvibe-orchestration';
const SKILL_NAME_RE = /^[\w.@+-]{1,120}$/;

function readSkillDescription(filePath) {
  let raw = '';
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      raw = buf.toString('utf8', 0, n);
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) {
    const lines = fm[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^description\s*:\s*(.*)$/);
      if (!m) continue;
      let val = m[1].trim();
      if (val === '>' || val === '|' || val === '>-' || val === '|-' || !val) {
        const parts = [];
        for (let j = i + 1; j < lines.length; j++) {
          if (/^\s+/.test(lines[j])) parts.push(lines[j].trim());
          else if (!lines[j].trim()) continue;
          else break;
        }
        val = parts.join(' ');
      }
      val = val.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
      if (val) return val;
    }
  }
  const body = fm ? raw.slice(fm[0].length) : raw;
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('```') || t.startsWith('---')) continue;
    return t.replace(/\s+/g, ' ').slice(0, 220);
  }
  return '';
}

// list() runs on every skills-API call and re-read every SKILL.md head each time. Cache the
// parsed description by (path, mtime, size) — the caller's probe stat supplies the stamp.
const descriptionCache = new Map(); // file -> { mtimeMs, size, description }
function cachedSkillDescription(file, stamp = null) {
  if (!file) return '';
  let mtimeMs, size;
  if (stamp) { mtimeMs = stamp.mtimeMs; size = stamp.size; }
  else {
    try { const st = fs.statSync(file); mtimeMs = st.mtimeMs; size = st.size; }
    catch { return readSkillDescription(file); }
  }
  const hit = descriptionCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.description;
  const description = readSkillDescription(file);
  if (descriptionCache.size >= 256) descriptionCache.delete(descriptionCache.keys().next().value);
  descriptionCache.set(file, { mtimeMs, size, description });
  return description;
}

// Move the whole skill outside discovery when disabled; a renamed folder under
// skills/ would still be discovered by agents scanning for SKILL.md.
function createSkillManager({ home = os.homedir(), source = path.join(__dirname, '..', 'skills', NAME), env = process.env } = {}) {
  const providers = [
    { id: 'claude', name: 'Claude Code', label: 'Claude', root: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'skills') },
    { id: 'codex', name: 'Codex', label: 'Shared', root: path.join(home, '.agents', 'skills') },
  ];
  const extraRoots = [
    { id: 'opencode', name: 'OpenCode', label: 'OpenCode', root: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'skills') },
    { id: 'antigravity', name: 'Antigravity', label: 'Antigravity', root: path.join(env.ANTIGRAVITY_CONFIG_DIR || path.join(home, '.gemini', 'config'), 'skills') },
    { id: 'gemini', name: 'Gemini', label: 'Gemini', root: path.join(home, '.gemini', 'skills') },
  ];
  const allRoots = () => {
    const seen = new Set(providers.map(p => path.resolve(p.root)));
    const out = [...providers];
    for (const r of extraRoots) {
      const resolved = path.resolve(r.root);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      out.push(r);
    }
    return out;
  };
  function locations(id, skillName = NAME) {
    const provider = allRoots().find(p => p.id === id);
    if (!provider) throw new Error('Unknown skill provider');
    return { ...provider, active: path.join(provider.root, skillName), inactive: path.join(home, '.terminalvibe', 'disabled-skills', id, skillName) };
  }
  function exists(file) {
    try { fs.lstatSync(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  // The skill's markdown file plus its stat stamp (for the description cache) in one probe:
  // stat the entry, and for a folder stat SKILL.md directly instead of stat + lstat.
  function skillProbe(entryPath) {
    try {
      const st = fs.statSync(entryPath);
      if (st.isDirectory()) {
        const md = path.join(entryPath, 'SKILL.md');
        try { const mst = fs.statSync(md); return { file: md, mtimeMs: mst.mtimeMs, size: mst.size }; }
        catch { try { fs.lstatSync(md); return { file: md }; } catch { return { file: '' }; } } // a dangling SKILL.md symlink still counts, as exists() did
      }
      if (st.isFile() && /\.md$/i.test(entryPath)) return { file: entryPath, mtimeMs: st.mtimeMs, size: st.size };
    } catch {}
    return { file: '' };
  }
  function skillFileOf(entryPath) { return skillProbe(entryPath).file; }
  function readDirSafe(dir) {
    try { return fs.readdirSync(dir); } catch { return []; }
  }
  function details() {
    return providers.map(provider => {
      const p = locations(provider.id, NAME);
      const active = exists(p.active);
      const inactive = exists(p.inactive);
      return { id: p.id, name: p.name, path: p.active, installed: active || inactive, enabled: active,
        conflict: active && inactive };
    });
  }
  function bundledRow() {
    const rows = details();
    const activeSkillFile = rows.map(r => skillFileOf(r.path)).find(Boolean)
      || (exists(path.join(source, 'SKILL.md')) ? path.join(source, 'SKILL.md') : '');
    const description = (activeSkillFile && cachedSkillDescription(activeSkillFile))
      || 'Open and arrange splits, inspect terminal output, and drive embedded browser panes.';
    return {
      id: 'all',
      name: NAME,
      description,
      bundled: true,
      sources: ['Claude', 'Shared'],
      path: rows.map(r => r.path).join('\n'),
      skillFile: activeSkillFile,
      installed: rows.some(r => r.installed),
      enabled: rows.every(r => r.enabled),
      conflict: rows.some(r => r.conflict),
    };
  }
  // Discover all user skills across every agent skill folder (active and disabled), with the bundled skill first.
  function list() {
    const bundled = bundledRow();
    const byName = new Map();
    for (const root of allRoots()) {
      const disabledRoot = path.join(home, '.terminalvibe', 'disabled-skills', root.id);
      // Membership in the readdir sets IS the active/inactive answer: two fewer lstats
      // per entry per root than exists()-ing paths we just listed.
      const activeNames = new Set(readDirSafe(root.root));
      const inactiveNames = new Set(readDirSafe(disabledRoot));
      const names = [...activeNames, ...[...inactiveNames].filter(n => !activeNames.has(n))];
      for (const entry of names) {
        if (!entry || entry === NAME || entry.startsWith('.') || !SKILL_NAME_RE.test(entry)) continue;
        const activePath = path.join(root.root, entry);
        const inactivePath = path.join(disabledRoot, entry);
        const active = activeNames.has(entry);
        const inactive = inactiveNames.has(entry);
        if (!active && !inactive) continue;
        const probePath = active ? activePath : inactivePath;
        const probe = skillProbe(probePath);
        const mdFile = probe.file;
        if (!mdFile) continue; // ignore non-skill files/folders
        const rec = byName.get(entry) || {
          id: `skill:${entry}`,
          name: entry.replace(/\.md$/i, ''),
          entry,
          description: '',
          bundled: false,
          sources: [],
          paths: [],
          skillFile: '',
          activeCount: 0,
          totalCount: 0,
          conflict: false,
        };
        if (!rec.sources.includes(root.label)) rec.sources.push(root.label);
        rec.paths.push(active ? activePath : inactivePath);
        if (!rec.skillFile || active) rec.skillFile = mdFile;
        if (!rec.description) rec.description = cachedSkillDescription(mdFile, probe.mtimeMs !== undefined ? probe : null);
        rec.totalCount++;
        if (active) rec.activeCount++;
        if (active && inactive) rec.conflict = true;
        byName.set(entry, rec);
      }
    }
    const others = [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .map(r => ({
        id: r.id,
        name: r.name,
        description: r.description,
        bundled: false,
        sources: r.sources,
        path: r.paths.join('\n'),
        skillFile: r.skillFile,
        installed: true,
        enabled: r.activeCount > 0,
        conflict: r.conflict,
      }));
    return [bundled, ...others];
  }
  function setEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    if (typeof id !== 'string' || !id) throw new Error('Unknown skill provider');
    if (id === 'all') {
      if (details().some(r => r.conflict)) throw new Error('Both active and inactive copies exist. Resolve these copies before toggling.');
      for (const p of providers) setOne(p.id, enabled, NAME, true);
      return list();
    }
    if (id.startsWith('skill:')) {
      const entry = id.slice('skill:'.length);
      if (!entry || entry === NAME || entry.startsWith('.') || !SKILL_NAME_RE.test(entry)) throw new Error('Unknown skill');
      const roots = allRoots().map(r => locations(r.id, entry)).filter(p => exists(p.active) || exists(p.inactive));
      if (!roots.length) throw new Error('Unknown skill');
      if (roots.some(p => exists(p.active) && exists(p.inactive))) {
        throw new Error('Both active and inactive copies exist. Resolve these copies before toggling.');
      }
      for (const p of roots) setOne(p.id, enabled, entry, false);
      return list();
    }
    setOne(id, enabled, NAME, true);
    return list();
  }
  function setOne(id, enabled, skillName = NAME, allowInstall = true) {
    const p = locations(id, skillName);
    const from = enabled ? p.inactive : p.active;
    const to = enabled ? p.active : p.inactive;
    if (exists(from) && exists(to)) throw new Error('Both active and inactive copies exist. Resolve these copies before toggling.');
    if (exists(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (exists(from)) {
      // Rename also preserves manually installed skills and symlinks verbatim.
      fs.renameSync(from, to);
    } else if (enabled && allowInstall) {
      // Stage a complete copy so discovery never sees a partial installation.
      const staging = fs.mkdtempSync(path.join(path.dirname(p.root), '.terminalvibe-install-'));
      try {
        fs.cpSync(source, path.join(staging, skillName), { recursive: true, dereference: true });
        fs.renameSync(path.join(staging, skillName), to);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }
  }
  // Refresh bundled files inside already-installed active copies (skipping symlinks and preserving extra user files).
  function syncBundled() {
    if (!exists(source)) return;
    const bundledFiles = ['SKILL.md', path.join('scripts', 'tv.js'), path.join('agents', 'openai.yaml')];
    for (const provider of providers) {
      const p = locations(provider.id, NAME);
      let st;
      try { st = fs.lstatSync(p.active); } catch { continue; }
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      for (const rel of bundledFiles) {
        const srcFile = path.join(source, rel);
        if (!exists(srcFile)) continue;
        const dstFile = path.join(p.active, rel);
        try {
          const srcBuf = fs.readFileSync(srcFile);
          let same = false;
          try { same = fs.readFileSync(dstFile).equals(srcBuf); } catch {}
          if (!same) {
            fs.mkdirSync(path.dirname(dstFile), { recursive: true });
            fs.writeFileSync(dstFile, srcBuf, { mode: fs.statSync(srcFile).mode & 0o777 });
          }
        } catch {}
      }
    }
  }
  return { list, details, setEnabled, syncBundled };
}

module.exports = { createSkillManager };
