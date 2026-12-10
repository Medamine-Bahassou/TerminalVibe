'use strict';
// End-to-end tests for TerminalVibe Bots: signature character avatars, MCP bot tools
// (list_bots, bot_memory_read, bot_memory_write, ask_bot) and context note stripping.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');

// 1. Character avatar renderer (bot-avatars.js)
{
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'bot-avatars.js'), 'utf8'), sandbox);
  const TB = sandbox.window.TerminalVibeBots;
  assert.strictEqual(TB.SHAPES.length, 8);
  assert.strictEqual(TB.FACES.length, 8);
  assert.strictEqual(TB.ACCESSORIES.length, 9);
  assert.strictEqual(TB.COLORS.length, 8);
  assert.strictEqual(TB.PRESETS.length, 8);
  for (const s of TB.SHAPES) {
    for (const f of TB.FACES) {
      const html = TB.renderAvatar({ shape: s.id, face: f.id, accessory: 'halo', color: 'cyan' }, { size: 48 });
      assert.ok(html.includes('viewBox="0 0 16 16"') && html.includes('shape-rendering="crispEdges"'), `${s.id}+${f.id} 8-bit grid`);
      assert.ok(html.includes('ba-anim-body') && html.includes('ba-face-blink') && html.includes('ba-anim-spark'), `${s.id}+${f.id} 5s anim layers`);
    }
  }
  const css = fs.readFileSync(path.join(root, 'workspace.css'), 'utf8');
  assert.ok(css.includes('bot-8bit-hop 5s steps(1, end) infinite'), '5-second 8-bit animation present in CSS');
  const imgHtml = TB.renderAvatar({ customImage: 'data:image/png;base64,iVBORw0KGgo=' }, { size: 32 });
  assert.ok(imgHtml.includes('bot-av-img') && imgHtml.includes('<img'));
  const rnd = TB.randomAvatar();
  assert.ok(TB.SHAPES.some(x => x.id === rnd.shape));
}

// 2. Real JSON-RPC stdio test against electron/delegate-mcp.js bot tools
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-mcp-bots-'));
  const proc = spawn(process.execPath, [path.join(root, 'electron', 'delegate-mcp.js')], {
    env: { ...process.env, TERMINALVIBE_DATA_DIR: tmp, TERMINALVIBE_BOT_ID: 'bot-sentinel' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map();
  proc.stdout.setEncoding('utf8').on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  const rpc = (id, method, params = {}) => new Promise(resolve => {
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const tools = await rpc(1, 'tools/list');
    const names = tools.result.tools.map(t => t.name);
    for (const req of ['list_bots', 'ask_bot', 'bot_memory_read', 'bot_memory_write']) {
      assert.ok(names.includes(req), `missing MCP tool ${req}`);
    }

    const listRes = await rpc(2, 'tools/call', { name: 'list_bots', arguments: {} });
    const parsed = JSON.parse(listRes.result.content[0].text);
    assert.strictEqual(parsed.bots.length, 5);
    assert.ok(parsed.sharedWorkspace.includes('_shared'));

    const writeRes = await rpc(3, 'tools/call', {
      name: 'bot_memory_write',
      arguments: { appendMemory: 'Prefer strict TypeScript', appendNotes: 'Reviewing PR #42' },
    });
    assert.ok(!writeRes.result.isError);

    const readRes = await rpc(4, 'tools/call', { name: 'bot_memory_read', arguments: {} });
    const text = readRes.result.content[0].text;
    assert.ok(text.includes('Prefer strict TypeScript') && text.includes('Reviewing PR #42'));

    // Also verify dist/ contains bot-avatars.js and references it from dist/index.html
    assert.ok(fs.existsSync(path.join(root, 'dist', 'bot-avatars.js')), 'dist/bot-avatars.js shipped');
    assert.ok(fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf8').includes('bot-avatars.js'));
    console.log('PASS: bots avatars, MCP memory/roster tools, and dist assets');
  } finally {
    proc.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
