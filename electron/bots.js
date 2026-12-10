'use strict';
/**
 * TerminalVibe Bots — persistent specialized AI teammates inspired by Grok Bots & ChatGPT Dots.
 *
 * Each bot owns:
 *  - Identity & character avatar (shape, face, accessory, color, or custom image)
 *  - Structured persona: Job / Boundaries (Action Gates) / Communication Style
 *  - Dual-layer persistent memory on disk:
 *      ~/.terminalvibe/bots/<botId>/memory.md   (long-term rules, preferences, learned facts)
 *      ~/.terminalvibe/bots/<botId>/notes.md    (active working state & scratchpad)
 *  - Dedicated bot workspace (~/.terminalvibe/bots/<botId>/workspace/) plus a shared team
 *    workspace (~/.terminalvibe/bots/_shared/) so bots can hand off files cleanly.
 *  - Recurring schedules (interval, daily, weekly, or 5-field cron) & Proactive background mode
 *    (read-only sandboxed checks), plus headless run history (runs.json).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DEFAULT_ROOT = () => path.join(os.homedir(), '.terminalvibe', 'bots');
const MAX_RUNS = 50;
const VALID_ACCESS = new Set(['read-only', 'default', 'edits', 'full']);
const VALID_SCHEDULE_KINDS = new Set(['interval', 'daily', 'weekly', 'cron']);

// Curated starter roster seeded on first launch (editable and deletable by the user).
function defaultBots(now = Date.now()) {
  return [
    {
      id: 'bot-sentinel',
      name: 'Sentinel',
      role: 'Code reviewer & security watch',
      description: 'Reviews diffs, catches edge cases, race conditions, and security issues before they land.',
      avatar: { shape: 'hex', face: 'focused', accessory: 'glasses', color: 'cyan' },
      instructions: {
        job: 'Review git diffs, pull requests, and recent changes for bugs, race conditions, security flaws, and regressions.',
        boundaries: 'Stay read-only by default. Never edit files, commit, or push without explicit user approval.',
        style: 'Concise, severity-ranked findings with exact file paths, line numbers, and concrete fixes.',
      },
      harness: '',
      model: 'default',
      effort: 'default',
      access: 'read-only',
      cwd: '',
      proactive: false,
      schedules: [
        {
          id: 'sched-sentinel-daily',
          name: 'Morning diff review',
          prompt: 'Inspect git status and recent commits in the workspace. Flag any risky changes, TODOs, or potential regressions concisely.',
          kind: 'weekly',
          time: '09:00',
          days: [1, 2, 3, 4, 5],
          enabled: false,
          lastRunAt: null,
          nextRunAt: null,
          lastStatus: null,
          lastSummary: '',
        },
      ],
      starterPrompts: [
        'Review my uncommitted git diff for bugs and edge cases',
        'Audit recent changes for security or error-handling gaps',
        'Check if any tests are missing for my latest edits',
      ],
      pinned: true,
      unread: 0,
      lastActiveAt: now,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'bot-scout',
      name: 'Scout',
      role: 'Research & briefing agent',
      description: 'Explores codebases, tracks open work, and writes crisp briefings to its working notes.',
      avatar: { shape: 'owl', face: 'curious', accessory: 'antenna', color: 'amber' },
      instructions: {
        job: 'Investigate questions across the codebase and docs, synthesize findings, and keep crisp briefings in working notes.',
        boundaries: 'Read-only research mode. Save research artifacts only inside your bot workspace or shared workspace.',
        style: 'Lead with a 3-bullet executive summary, followed by structured evidence and file links.',
      },
      harness: '',
      model: 'default',
      effort: 'default',
      access: 'read-only',
      cwd: '',
      proactive: false,
      schedules: [],
      starterPrompts: [
        'Map how the main modules in this repo connect together',
        'Summarize recent git activity and open TODOs',
        'Research the best approach for a new feature and save notes',
      ],
      pinned: true,
      unread: 0,
      lastActiveAt: now - 1000,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'bot-pulse',
      name: 'Pulse',
      role: 'Ops & build monitor',
      description: 'Watches test suites, builds, and project health; reports failures with exact diagnostics.',
      avatar: { shape: 'crt', face: 'terminal', accessory: 'bolt', color: 'emerald' },
      instructions: {
        job: 'Run health checks, test suites, syntax checks, and build verifications. Diagnose failures down to the exact failing line.',
        boundaries: 'May run read-only diagnostics and test commands. Ask before modifying code or stopping running services.',
        style: 'Status-first: pass/fail line, compact metrics table, then exact failure output.',
      },
      harness: '',
      model: 'default',
      effort: 'default',
      access: 'default',
      cwd: '',
      proactive: false,
      schedules: [],
      starterPrompts: [
        'Run the project test suite and summarize any failures',
        'Check package dependencies and build health',
        'Diagnose why the latest build or test failed',
      ],
      pinned: false,
      unread: 0,
      lastActiveAt: now - 2000,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'bot-architect',
      name: 'Architect',
      role: 'System design & tech lead',
      description: 'Designs clean architectures, breaks down complex tasks, and coordinates peer bots.',
      avatar: { shape: 'visor', face: 'cool', accessory: 'halo', color: 'violet' },
      instructions: {
        job: 'Break down complex engineering goals into clear specs, weigh tradeoffs, and coordinate peer bots via ask_bot when specialized help fits.',
        boundaries: 'Propose clear plans and confirm breaking design decisions before large refactors.',
        style: 'Structured options with crisp tradeoffs, clear recommendation first, diagrams when helpful.',
      },
      harness: '',
      model: 'default',
      effort: 'default',
      access: 'edits',
      cwd: '',
      proactive: false,
      schedules: [],
      starterPrompts: [
        'Design the architecture for a new feature in this project',
        'Review our module boundaries and suggest simplifications',
        'Break a big task into steps and delegate research to Scout',
      ],
      pinned: false,
      unread: 0,
      lastActiveAt: now - 3000,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'bot-scribe',
      name: 'Scribe',
      role: 'Docs & changelog keeper',
      description: 'Keeps READMEs, changelogs, PR summaries, and architecture docs accurate and crisp.',
      avatar: { shape: 'cat', face: 'happy', accessory: 'headphones', color: 'coral' },
      instructions: {
        job: 'Draft and update documentation, changelogs, release notes, and PR descriptions so they match the real code.',
        boundaries: 'Only edit documentation and markdown files unless explicitly asked to touch source code.',
        style: 'Clear, scannable prose that matches the repository tone. No filler.',
      },
      harness: '',
      model: 'default',
      effort: 'default',
      access: 'edits',
      cwd: '',
      proactive: false,
      schedules: [],
      starterPrompts: [
        'Draft a clean changelog from recent git commits',
        'Check if README and docs match the current codebase',
        'Write a crisp PR description for my current branch',
      ],
      pinned: false,
      unread: 0,
      lastActiveAt: now - 4000,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

// ── Cron & schedule math ──
// Parses a single 5-field cron field (e.g. "*", "*/15", "1-5", "0,30", "1-5/2").
function parseCronField(field, min, max) {
  const set = new Set();
  const raw = String(field || '').trim();
  if (!raw) return null;
  for (const part of raw.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let start, end;
    if (m[1] === '*') { start = min; end = max; }
    else if (m[1].includes('-')) {
      const [a, b] = m[1].split('-').map(Number);
      start = a; end = b;
    } else {
      start = Number(m[1]);
      end = m[2] ? max : start;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) return null;
    for (let v = start; v <= end; v += step) set.add(v);
  }
  return set.size ? set : null;
}

function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const min = parseCronField(parts[0], 0, 59);
  const hour = parseCronField(parts[1], 0, 23);
  const dom = parseCronField(parts[2], 1, 31);
  const mon = parseCronField(parts[3], 1, 12);
  // Allow 7 as Sunday in cron dow
  const rawDow = parseCronField(parts[4].replace(/\b7\b/g, '0'), 0, 6);
  if (!min || !hour || !dom || !mon || !rawDow) return null;
  return { min, hour, dom, mon, dow: rawDow, domWild: parts[2] === '*', dowWild: parts[4] === '*' };
}

function nextCronTime(expr, fromMs = Date.now()) {
  const c = parseCron(expr);
  if (!c) return null;
  // Start at the next whole minute
  const d = new Date(fromMs);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  // Scan up to 1 year (525600 minutes), jumping by month/day/hour when non-matching for speed.
  const limit = fromMs + 366 * 86400000;
  let guard = 0;
  while (d.getTime() <= limit && guard++ < 50000) {
    if (!c.mon.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    const domMatch = c.dom.has(d.getDate());
    const dowMatch = c.dow.has(d.getDay());
    const dayOk = (c.domWild && c.dowWild) ? true
      : c.domWild ? dowMatch
      : c.dowWild ? domMatch
      : (domMatch || dowMatch);
    if (!dayOk) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.min.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d.getTime();
  }
  return null;
}

function parseTimeHHMM(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m) return { h: 9, m: 0 };
  return { h: Math.max(0, Math.min(23, +m[1])), m: Math.max(0, Math.min(59, +m[2])) };
}

function computeNextRun(schedule, fromMs = Date.now()) {
  if (!schedule || !schedule.enabled) return null;
  if (schedule.kind === 'interval') {
    const mins = Math.max(5, Math.min(10080, Number(schedule.intervalMinutes) || 60));
    const base = schedule.lastRunAt && schedule.lastRunAt > fromMs - mins * 60000 ? schedule.lastRunAt : fromMs;
    return base + mins * 60000;
  }
  if (schedule.kind === 'daily') {
    const { h, m } = parseTimeHHMM(schedule.time);
    const d = new Date(fromMs);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= fromMs) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  if (schedule.kind === 'weekly') {
    const { h, m } = parseTimeHHMM(schedule.time);
    const days = new Set((Array.isArray(schedule.days) && schedule.days.length ? schedule.days : [1, 2, 3, 4, 5]).map(Number));
    const d = new Date(fromMs);
    d.setHours(h, m, 0, 0);
    for (let i = 0; i < 8; i++) {
      if (days.has(d.getDay()) && d.getTime() > fromMs) return d.getTime();
      d.setDate(d.getDate() + 1);
    }
    return null;
  }
  if (schedule.kind === 'cron') {
    return nextCronTime(schedule.cron, fromMs);
  }
  return null;
}

// ── File helpers ──
function safeId(id) {
  const s = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return s || ('bot-' + crypto.randomBytes(6).toString('hex'));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readText(file, fallback = '') {
  try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fallback; } catch { return fallback; }
}

function writeText(file, text) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, String(text ?? ''), 'utf8');
}

function readJson(file, fallback) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback; } catch { return fallback; }
}

function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function sanitizeAvatar(av = {}) {
  const SHAPES = new Set(['crt', 'visor', 'capsule', 'hex', 'cat', 'ghost', 'owl', 'cube']);
  const FACES = new Set(['happy', 'focused', 'curious', 'cool', 'wink', 'sleepy', 'alert', 'terminal']);
  const ACCESSORIES = new Set(['none', 'antenna', 'halo', 'glasses', 'headphones', 'crown', 'sprout', 'bolt', 'beanie']);
  const COLORS = new Set(['cyan', 'blue', 'violet', 'emerald', 'amber', 'coral', 'accent', 'mono']);
  const out = {
    shape: SHAPES.has(av?.shape) ? av.shape : 'crt',
    face: FACES.has(av?.face) ? av.face : 'happy',
    accessory: ACCESSORIES.has(av?.accessory) ? av.accessory : 'none',
    color: COLORS.has(av?.color) ? av.color : 'cyan',
  };
  if (typeof av?.customImage === 'string' && /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(av.customImage) && av.customImage.length < 512000) {
    out.customImage = av.customImage;
  }
  return out;
}

function sanitizeSchedule(s = {}, now = Date.now()) {
  const kind = VALID_SCHEDULE_KINDS.has(s.kind) ? s.kind : 'daily';
  const sched = {
    id: s.id ? safeId(s.id) : ('sched-' + crypto.randomBytes(5).toString('hex')),
    name: String(s.name || 'Routine').trim().slice(0, 80) || 'Routine',
    prompt: String(s.prompt || '').trim().slice(0, 4000),
    kind,
    intervalMinutes: kind === 'interval' ? Math.max(5, Math.min(10080, Number(s.intervalMinutes) || 60)) : undefined,
    time: (kind === 'daily' || kind === 'weekly') ? (typeof s.time === 'string' && /^\d{1,2}:\d{2}$/.test(s.time) ? s.time : '09:00') : undefined,
    days: kind === 'weekly' ? (Array.isArray(s.days) && s.days.length ? [...new Set(s.days.map(Number).filter(d => d >= 0 && d <= 6))].sort() : [1, 2, 3, 4, 5]) : undefined,
    cron: kind === 'cron' ? String(s.cron || '0 9 * * 1-5').trim().slice(0, 80) : undefined,
    enabled: !!s.enabled,
    lastRunAt: typeof s.lastRunAt === 'number' ? s.lastRunAt : null,
    nextRunAt: null,
    lastStatus: ['ok', 'error', 'running', 'stopped'].includes(s.lastStatus) ? s.lastStatus : null,
    lastSummary: String(s.lastSummary || '').slice(0, 300),
  };
  sched.nextRunAt = sched.enabled ? (typeof s.nextRunAt === 'number' && s.nextRunAt > now ? s.nextRunAt : computeNextRun(sched, now)) : null;
  return sched;
}

function sanitizeBot(input = {}, existing = null, now = Date.now()) {
  const id = existing?.id || (input.id ? safeId(input.id) : ('bot-' + crypto.randomBytes(5).toString('hex')));
  const inst = input.instructions || existing?.instructions || {};
  return {
    id,
    name: String(input.name ?? existing?.name ?? 'New Bot').trim().slice(0, 48) || 'New Bot',
    role: String(input.role ?? existing?.role ?? 'AI teammate').trim().slice(0, 80),
    description: String(input.description ?? existing?.description ?? '').trim().slice(0, 240),
    avatar: sanitizeAvatar(input.avatar ?? existing?.avatar),
    instructions: {
      job: String(inst.job ?? existing?.instructions?.job ?? '').trim().slice(0, 3000),
      boundaries: String(inst.boundaries ?? existing?.instructions?.boundaries ?? '').trim().slice(0, 2000),
      style: String(inst.style ?? existing?.instructions?.style ?? '').trim().slice(0, 1500),
    },
    harness: typeof (input.harness ?? existing?.harness) === 'string' ? (input.harness ?? existing?.harness).trim() : '',
    model: typeof (input.model ?? existing?.model) === 'string' && (input.model ?? existing?.model).trim() ? (input.model ?? existing?.model).trim() : 'default',
    effort: typeof (input.effort ?? existing?.effort) === 'string' && (input.effort ?? existing?.effort).trim() ? (input.effort ?? existing?.effort).trim() : 'default',
    access: VALID_ACCESS.has(input.access) ? input.access : (VALID_ACCESS.has(existing?.access) ? existing.access : 'default'),
    cwd: typeof (input.cwd ?? existing?.cwd) === 'string' ? (input.cwd ?? existing?.cwd).trim() : '',
    proactive: Boolean(input.proactive ?? existing?.proactive ?? false),
    schedules: Array.isArray(input.schedules ?? existing?.schedules)
      ? (input.schedules ?? existing?.schedules).slice(0, 20).map(s => sanitizeSchedule(s, now))
      : [],
    starterPrompts: Array.isArray(input.starterPrompts ?? existing?.starterPrompts)
      ? (input.starterPrompts ?? existing?.starterPrompts).map(p => String(p || '').trim()).filter(Boolean).slice(0, 5)
      : [],
    pinned: Boolean(input.pinned ?? existing?.pinned ?? false),
    unread: Math.max(0, Number(input.unread ?? existing?.unread ?? 0) || 0),
    lastActiveAt: Number(input.lastActiveAt ?? existing?.lastActiveAt ?? now) || now,
    createdAt: Number(existing?.createdAt ?? input.createdAt ?? now) || now,
    updatedAt: now,
  };
}

// ── Bot Store & Execution Engine ──
class BotManager {
  constructor(rootDir = DEFAULT_ROOT(), hooks = {}) {
    this.root = rootDir;
    this.emit = typeof hooks.emit === 'function' ? hooks.emit : () => {};
    this.getEnv = typeof hooks.getEnv === 'function' ? hooks.getEnv : () => process.env;
    this.activeRuns = new Map(); // runId -> { botId, child, cancel }
    this.runningByBot = new Map(); // botId -> runId
    this._timer = null;
    this._proactiveLast = new Map(); // botId -> timestamp
  }

  botsFile() { return path.join(this.root, 'bots.json'); }
  sharedDir() { return ensureDir(path.join(this.root, '_shared')); }
  botDir(id) { return ensureDir(path.join(this.root, safeId(id))); }
  botWorkspace(id) { return ensureDir(path.join(this.botDir(id), 'workspace')); }
  memoryFile(id) { return path.join(this.botDir(id), 'memory.md'); }
  notesFile(id) { return path.join(this.botDir(id), 'notes.md'); }
  runsFile(id) { return path.join(this.botDir(id), 'runs.json'); }

  ensureInitialized() {
    ensureDir(this.root);
    this.sharedDir();
    if (!fs.existsSync(this.botsFile())) {
      const bots = defaultBots();
      writeJsonAtomic(this.botsFile(), bots);
      for (const b of bots) {
        this.botWorkspace(b.id);
        if (!fs.existsSync(this.memoryFile(b.id))) {
          writeText(this.memoryFile(b.id), `# ${b.name} — Long-term memory\n\n- Role: ${b.role}\n- Preferences and learned project rules are saved here across conversations.\n`);
        }
        if (!fs.existsSync(this.notesFile(b.id))) {
          writeText(this.notesFile(b.id), `# ${b.name} — Working notes\n\nNo active notes yet.\n`);
        }
      }
    }
  }

  list() {
    this.ensureInitialized();
    const raw = readJson(this.botsFile(), []);
    const list = Array.isArray(raw) ? raw : [];
    return list.map(b => ({
      ...b,
      running: this.runningByBot.has(b.id),
      activeRunId: this.runningByBot.get(b.id) || null,
      workspacePath: this.botWorkspace(b.id),
      sharedWorkspacePath: this.sharedDir(),
    }));
  }

  get(id) {
    if (!id) return null;
    return this.list().find(b => b.id === id) || null;
  }

  findByNameOrId(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return null;
    const all = this.list();
    return all.find(b => b.id.toLowerCase() === q)
      || all.find(b => b.name.toLowerCase() === q)
      || all.find(b => b.name.toLowerCase().includes(q))
      || null;
  }

  _saveAll(bots) {
    // Strip transient fields before saving
    const clean = bots.map(({ running, activeRunId, workspacePath, sharedWorkspacePath, ...rest }) => rest);
    writeJsonAtomic(this.botsFile(), clean);
  }

  save(input) {
    this.ensureInitialized();
    const all = readJson(this.botsFile(), []);
    const idx = input?.id ? all.findIndex(b => b.id === input.id) : -1;
    const bot = sanitizeBot(input, idx >= 0 ? all[idx] : null);
    if (idx >= 0) all[idx] = bot;
    else all.unshift(bot);
    this._saveAll(all);
    this.botWorkspace(bot.id);
    if (!fs.existsSync(this.memoryFile(bot.id))) {
      writeText(this.memoryFile(bot.id), `# ${bot.name} — Long-term memory\n\n- Role: ${bot.role}\n`);
    }
    if (!fs.existsSync(this.notesFile(bot.id))) {
      writeText(this.notesFile(bot.id), `# ${bot.name} — Working notes\n\n`);
    }
    const hydrated = this.get(bot.id);
    this.emit({ type: 'bot-updated', bot: hydrated });
    return hydrated;
  }

  delete(id) {
    this.ensureInitialized();
    const runId = this.runningByBot.get(id);
    if (runId) this.stopRun(runId);
    const all = readJson(this.botsFile(), []);
    const next = all.filter(b => b.id !== id);
    if (next.length === all.length) return { ok: false, error: 'Bot not found' };
    this._saveAll(next);
    try { fs.rmSync(path.join(this.root, safeId(id)), { recursive: true, force: true }); } catch {}
    this.emit({ type: 'bot-deleted', botId: id });
    return { ok: true };
  }

  markRead(id) {
    this.ensureInitialized();
    const all = readJson(this.botsFile(), []);
    const b = all.find(x => x.id === id);
    if (!b || !b.unread) return { ok: true };
    b.unread = 0;
    this._saveAll(all);
    this.emit({ type: 'bot-updated', bot: this.get(id) });
    return { ok: true };
  }

  getMemory(id) {
    const bot = this.get(id);
    if (!bot) return null;
    return {
      botId: bot.id,
      memory: readText(this.memoryFile(bot.id), ''),
      notes: readText(this.notesFile(bot.id), ''),
      memoryPath: this.memoryFile(bot.id),
      notesPath: this.notesFile(bot.id),
      workspacePath: this.botWorkspace(bot.id),
      sharedWorkspacePath: this.sharedDir(),
    };
  }

  saveMemory(id, { memory, notes, appendMemory, appendNotes } = {}) {
    const bot = this.get(id);
    if (!bot) return { ok: false, error: 'Bot not found' };
    if (typeof memory === 'string') writeText(this.memoryFile(bot.id), memory);
    else if (typeof appendMemory === 'string' && appendMemory.trim()) {
      const cur = readText(this.memoryFile(bot.id), '');
      const sep = cur && !cur.endsWith('\n') ? '\n' : '';
      writeText(this.memoryFile(bot.id), `${cur}${sep}- [${new Date().toISOString().slice(0, 16).replace('T', ' ')}] ${appendMemory.trim()}\n`);
    }
    if (typeof notes === 'string') writeText(this.notesFile(bot.id), notes);
    else if (typeof appendNotes === 'string' && appendNotes.trim()) {
      const cur = readText(this.notesFile(bot.id), '');
      const sep = cur && !cur.endsWith('\n') ? '\n' : '';
      writeText(this.notesFile(bot.id), `${cur}${sep}- [${new Date().toISOString().slice(0, 16).replace('T', ' ')}] ${appendNotes.trim()}\n`);
    }
    this.emit({ type: 'memory-updated', botId: bot.id });
    return { ok: true, ...this.getMemory(bot.id) };
  }

  listRuns(id) {
    const runs = readJson(this.runsFile(id), []);
    return Array.isArray(runs) ? runs : [];
  }

  _saveRuns(id, runs) {
    writeJsonAtomic(this.runsFile(id), runs.slice(0, MAX_RUNS));
  }

  /**
   * Builds the structured persona + dual-memory + peer-roster preamble for a bot.
   * Used both for interactive bot chats (wrapped in <terminalvibe_context bot="...">)
   * and headless background/scheduled/handoff runs.
   */
  buildBotContext(id, { includePeers = true, mode = 'chat' } = {}) {
    const bot = this.get(id);
    if (!bot) return '';
    const mem = readText(this.memoryFile(bot.id), '').trim().slice(0, 6000);
    const notes = readText(this.notesFile(bot.id), '').trim().slice(0, 4000);
    const peers = includePeers ? this.list().filter(p => p.id !== bot.id) : [];
    const lines = [
      `You are "${bot.name}", a persistent TerminalVibe Bot (${bot.role || 'AI teammate'}).`,
      bot.instructions?.job ? `Job: ${bot.instructions.job}` : '',
      bot.instructions?.boundaries ? `Boundaries & action gates: ${bot.instructions.boundaries}` : '',
      bot.instructions?.style ? `Communication style: ${bot.instructions.style}` : '',
      mode === 'proactive' ? 'Mode: PROACTIVE READ-ONLY CHECK. Inspect and report findings concisely; do not modify files or execute destructive commands.' : '',
      `Your dedicated workspace folder: ${this.botWorkspace(bot.id)}`,
      `Shared team workspace folder (for handoffs with peer bots): ${this.sharedDir()}`,
      'Memory tools: Use TerminalVibe MCP tools `bot_memory_read` and `bot_memory_write` to remember user preferences/rules in long-term memory and keep active task state in working notes.',
      peers.length ? `Peer bots available via \`ask_bot\`: ${peers.map(p => `${p.name} (${p.role})`).join('; ')}.` : '',
      mem ? `\n--- Long-term memory (memory.md) ---\n${mem}` : '',
      notes ? `\n--- Active working notes (notes.md) ---\n${notes}` : '',
    ].filter(Boolean);
    return lines.join('\n');
  }

  /**
   * Executes a bot headless (for schedules, manual Run Now, Proactive checks, or peer ask_bot handoffs).
   */
  runBot(id, { prompt, trigger = 'manual', scheduleId = null, cwdOverride = null, harnessOverride = null, modelOverride = null, accessOverride = null } = {}) {
    const bot = this.get(id);
    if (!bot) return Promise.resolve({ ok: false, error: 'Bot not found' });
    const text = String(prompt || '').trim() || `Perform a routine check aligned with your role (${bot.role}) and report key findings.`;

    // Resolve installed CLI harness
    const providers = require('./providers');
    const env = { ...this.getEnv() };
    const found = providers.detect(['claude', 'codex', 'opencode'], env);
    const pickHarness = () => {
      const want = harnessOverride || bot.harness;
      if (want && found[want]) return want;
      for (const h of ['claude', 'codex', 'opencode']) if (found[h]) return h;
      return null;
    };
    const harness = pickHarness();
    if (!harness) {
      return Promise.resolve({ ok: false, error: 'No supported agent CLI (Claude Code, Codex, or OpenCode) is installed on PATH.' });
    }
    const { resolveLaunch } = require('./chat-sdk');
    const launch = resolveLaunch(found[harness], [], process.platform);
    if (!launch?.file) {
      return Promise.resolve({ ok: false, error: `Could not resolve executable for ${harness}` });
    }

    const cwd = (cwdOverride && fs.existsSync(cwdOverride)) ? cwdOverride
      : (bot.cwd && fs.existsSync(bot.cwd)) ? bot.cwd
      : this.botWorkspace(bot.id);

    // Proactive checks are always forced read-only (ChatGPT Dots safety gate).
    const rawAccess = trigger === 'proactive' ? 'read-only' : (accessOverride || bot.access || 'read-only');
    const access = rawAccess === 'full' ? 'full' : rawAccess === 'edits' ? 'edits' : 'read-only';
    const model = (modelOverride || bot.model) && (modelOverride || bot.model) !== 'default' ? (modelOverride || bot.model) : null;

    const { childArgs } = require('./delegate-mcp');
    const fullPrompt = `${this.buildBotContext(bot.id, { mode: trigger === 'proactive' ? 'proactive' : 'background' })}\n\n--- Task (${trigger}) ---\n${text}`;

    // Inject provider env overrides if configured
    const provFile = path.join(os.homedir(), '.terminalvibe', 'providers.json');
    const provCfg = readJson(provFile, {})?.[harness] || {};
    if (provCfg.env && typeof provCfg.env === 'object') {
      for (const [k, v] of Object.entries(provCfg.env)) {
        if (/^[A-Za-z_]\w{0,127}$/.test(k) && typeof v === 'string') env[k] = v;
      }
    }
    const configEnv = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' }[harness];
    if (configEnv && typeof provCfg.configDir === 'string' && provCfg.configDir.trim()) {
      env[configEnv] = provCfg.configDir.trim().replace(/^~(?=$|[\\/])/, os.homedir());
    }

    const runId = 'run-' + crypto.randomBytes(6).toString('hex');
    const runRecord = {
      id: runId,
      botId: bot.id,
      scheduleId: scheduleId || null,
      trigger,
      prompt: text,
      status: 'running',
      harness,
      model: model || 'default',
      access,
      cwd,
      startedAt: Date.now(),
      endedAt: null,
      summary: '',
      report: '',
      error: null,
      sessionId: null,
    };

    const runs = [runRecord, ...this.listRuns(bot.id)];
    this._saveRuns(bot.id, runs);
    this.runningByBot.set(bot.id, runId);
    this._updateScheduleRunState(bot.id, scheduleId, { lastStatus: 'running', lastRunAt: runRecord.startedAt });
    this.emit({ type: 'run-started', botId: bot.id, run: runRecord });

    const viaStdin = harness !== 'opencode';
    const args = childArgs(harness, { prompt: viaStdin ? null : fullPrompt, model }, access);

    return new Promise(resolve => {
      let child;
      try {
        child = spawn(launch.file, [...(launch.args || []), ...args], {
          cwd,
          env,
          stdio: [viaStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32',
        });
      } catch (err) {
        this._finishRun(bot.id, runId, scheduleId, { status: 'error', error: err.message });
        resolve({ ok: false, error: err.message, runId });
        return;
      }

      const killTree = () => {
        if (child.exitCode !== null || child.killed) return;
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
        } else {
          try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
        }
      };

      let finished = false;
      const done = (result) => {
        if (finished) return;
        finished = true;
        this.activeRuns.delete(runId);
        if (this.runningByBot.get(bot.id) === runId) this.runningByBot.delete(bot.id);
        const finalRun = this._finishRun(bot.id, runId, scheduleId, result);
        resolve({ ok: finalRun.status === 'ok', run: finalRun, report: finalRun.report, error: finalRun.error });
      };

      this.activeRuns.set(runId, {
        botId: bot.id,
        child,
        cancel: () => {
          killTree();
          done({ status: 'stopped', error: 'Stopped by user' });
        },
      });

      if (viaStdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(fullPrompt);
      }

      let buf = '', stderr = '', report = '', runErr = null, sessionId = null;
      const onLine = (line) => {
        let ev;
        try { ev = JSON.parse(line); } catch { return; }
        if (harness === 'codex') {
          if (ev.type === 'thread.started' && ev.thread_id) sessionId = ev.thread_id;
          else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && ev.item.text) report = ev.item.text;
          else if (ev.type === 'turn.failed' || ev.type === 'error') runErr = ev.error?.message || ev.message || 'Codex failed';
        } else if (harness === 'opencode') {
          if (ev.sessionID && !sessionId) sessionId = ev.sessionID;
          if (ev.type === 'text' && ev.part?.text?.trim()) report = ev.part.text.trim();
          else if (ev.type === 'error') runErr = ev.error?.data?.message || ev.error?.message || 'OpenCode failed';
        } else {
          if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) sessionId = ev.session_id;
          else if (ev.type === 'result') {
            report = String(ev.result || '');
            if (ev.is_error) runErr = report || ev.subtype || 'Claude Code failed';
          }
        }
      };

      child.stdout.setEncoding('utf8').on('data', chunk => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) onLine(line);
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
      child.on('error', err => done({ status: 'error', error: err.message, report, sessionId }));
      child.on('close', code => {
        if (buf.trim()) onLine(buf.trim());
        const err = runErr || (code ? (stderr.trim().split('\n').filter(Boolean).pop() || `${harness} exited with code ${code}`) : null);
        done({ status: err ? 'error' : 'ok', error: err, report: report || '(no reply)', sessionId });
      });
    });
  }

  stopRun(runId) {
    const active = this.activeRuns.get(runId);
    if (!active) return { ok: false, error: 'Run is not active' };
    active.cancel();
    return { ok: true };
  }

  stopBot(botId) {
    const runId = this.runningByBot.get(botId);
    if (!runId) return { ok: false, error: 'Bot is not running' };
    return this.stopRun(runId);
  }

  _updateScheduleRunState(botId, scheduleId, patch) {
    if (!scheduleId) return;
    const all = readJson(this.botsFile(), []);
    const b = all.find(x => x.id === botId);
    const s = b?.schedules?.find(x => x.id === scheduleId);
    if (!s) return;
    Object.assign(s, patch);
    if (patch.lastStatus && patch.lastStatus !== 'running') {
      s.nextRunAt = s.enabled ? computeNextRun(s, Date.now()) : null;
    }
    this._saveAll(all);
  }

  _finishRun(botId, runId, scheduleId, { status, error = null, report = '', sessionId = null }) {
    const runs = this.listRuns(botId);
    const rec = runs.find(r => r.id === runId) || { id: runId, botId, startedAt: Date.now() };
    const summarySource = error ? String(error) : String(report || '');
    const summary = summarySource.replace(/\s+/g, ' ').trim().slice(0, 220);
    Object.assign(rec, {
      status,
      error: error || null,
      report: String(report || ''),
      summary,
      sessionId: sessionId || rec.sessionId || null,
      endedAt: Date.now(),
    });
    this._saveRuns(botId, runs);

    const all = readJson(this.botsFile(), []);
    const b = all.find(x => x.id === botId);
    if (b) {
      b.lastActiveAt = rec.endedAt;
      b.unread = (Number(b.unread) || 0) + 1;
      if (scheduleId) {
        const s = b.schedules?.find(x => x.id === scheduleId);
        if (s) {
          s.lastRunAt = rec.endedAt;
          s.lastStatus = status;
          s.lastSummary = summary;
          s.nextRunAt = s.enabled ? computeNextRun(s, rec.endedAt) : null;
        }
      }
      this._saveAll(all);
    }
    this.emit({ type: 'run-finished', botId, run: rec, bot: this.get(botId) });
    return rec;
  }

  // ── Background Scheduler Ticker (every 30s) ──
  startScheduler(intervalMs = 30000) {
    if (this._timer) return;
    this._timer = setInterval(() => this.tickSchedules(), intervalMs);
    this._timer.unref?.();
  }

  stopScheduler() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    for (const active of this.activeRuns.values()) {
      try { active.cancel(); } catch {}
    }
  }

  tickSchedules(now = Date.now()) {
    const all = readJson(this.botsFile(), []);
    let changed = false;
    for (const bot of all) {
      if (this.runningByBot.has(bot.id)) continue;
      for (const s of (bot.schedules || [])) {
        if (!s.enabled || !s.prompt) continue;
        if (!s.nextRunAt) {
          s.nextRunAt = computeNextRun(s, now);
          changed = true;
          continue;
        }
        if (s.nextRunAt <= now) {
          // Advance nextRunAt immediately so the next tick won't double-fire while running
          s.nextRunAt = computeNextRun(s, now + 1000);
          changed = true;
          void this.runBot(bot.id, { prompt: s.prompt, trigger: 'schedule', scheduleId: s.id });
          break; // one run per bot at a time
        }
      }
    }
    if (changed) this._saveAll(all);
  }
}

module.exports = {
  BotManager,
  defaultBots,
  parseCron,
  nextCronTime,
  computeNextRun,
  sanitizeBot,
  sanitizeAvatar,
  sanitizeSchedule,
};

// ── Self-test (node electron/bots.js) ──
if (require.main === module) {
  const assert = require('assert');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-bots-test-'));
  try {
    // 1. Cron parser & next run math
    assert.ok(parseCron('0 9 * * 1-5'), 'weekday cron parses');
    assert.ok(parseCron('*/15 * * * *'), 'step cron parses');
    assert.strictEqual(parseCron('99 9 * * *'), null, 'out-of-range cron rejected');
    assert.strictEqual(parseCron('bad'), null, 'invalid cron rejected');

    const base = new Date(2026, 11, 10, 8, 30, 0, 0).getTime(); // Thu Dec 10 2026 08:30
    const next9 = nextCronTime('0 9 * * 1-5', base);
    const d9 = new Date(next9);
    assert.strictEqual(d9.getHours(), 9);
    assert.strictEqual(d9.getMinutes(), 0);
    assert.strictEqual(d9.getDate(), 10);

    const nextInterval = computeNextRun({ kind: 'interval', intervalMinutes: 30, enabled: true }, base);
    assert.strictEqual(nextInterval, base + 30 * 60000);

    const nextDaily = computeNextRun({ kind: 'daily', time: '08:00', enabled: true }, base);
    assert.strictEqual(new Date(nextDaily).getDate(), 11, 'past daily time advances to tomorrow');

    // 2. BotManager CRUD, default seeding, dual memory, workspaces
    const events = [];
    const mgr = new BotManager(tmp, { emit: e => events.push(e) });
    const initial = mgr.list();
    assert.strictEqual(initial.length, 5, 'seeds 5 curated starter bots');
    assert.ok(fs.existsSync(path.join(tmp, '_shared')), 'creates shared team workspace');
    assert.ok(fs.existsSync(path.join(tmp, 'bot-sentinel', 'workspace')), 'creates per-bot workspace');

    const created = mgr.save({
      name: 'Debugger',
      role: 'Bug hunter',
      avatar: { shape: 'ghost', face: 'alert', accessory: 'bolt', color: 'coral' },
      instructions: { job: 'Hunt race conditions', boundaries: 'Read-only', style: 'Short' },
      access: 'read-only',
      proactive: true,
      schedules: [{ name: 'Hourly scan', prompt: 'Scan logs', kind: 'interval', intervalMinutes: 60, enabled: true }],
    });
    assert.strictEqual(created.name, 'Debugger');
    assert.strictEqual(created.avatar.shape, 'ghost');
    assert.strictEqual(created.schedules.length, 1);
    assert.ok(created.schedules[0].nextRunAt > Date.now(), 'enabled schedule computes nextRunAt');

    // Dual-layer memory read & append
    mgr.saveMemory(created.id, { appendMemory: 'Always run npm test before reporting' });
    mgr.saveMemory(created.id, { appendNotes: 'Investigating flaky websocket test' });
    const mem = mgr.getMemory(created.id);
    assert.ok(mem.memory.includes('Always run npm test'), 'long-term memory persisted');
    assert.ok(mem.notes.includes('flaky websocket test'), 'working notes persisted');

    // Bot context prompt includes identity, dual memory, shared workspace, and peers
    const ctx = mgr.buildBotContext(created.id);
    assert.ok(ctx.includes('Debugger'));
    assert.ok(ctx.includes('Hunt race conditions'));
    assert.ok(ctx.includes('Always run npm test'));
    assert.ok(ctx.includes('flaky websocket test'));
    assert.ok(ctx.includes('Sentinel'), 'includes peer roster for multi-bot delegation');

    // Find by name or id
    assert.strictEqual(mgr.findByNameOrId('sentinel').id, 'bot-sentinel');
    assert.strictEqual(mgr.findByNameOrId('Debugger').id, created.id);

    // Delete cleans up disk & roster
    assert.strictEqual(mgr.delete(created.id).ok, true);
    assert.strictEqual(mgr.get(created.id), null);
    assert.strictEqual(fs.existsSync(path.join(tmp, created.id)), false);

    console.log('bots: ok');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
