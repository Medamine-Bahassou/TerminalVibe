#!/usr/bin/env node
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const {
  validateSecretName,
  validateSecretNames,
  validateSecretRequestParams,
  validateSecretExecParams,
  createSecretStore,
} = require('../electron/secrets');
const { startAgentControl, validateLaunch, dispatchWithCapabilities } = require('../electron/agent-control');
const { createSkillManager } = require('../electron/skill-manager');
const { OPENUI_BRIEF, ORCHESTRATION_INSTRUCTIONS, subagentRules } = require('../electron/delegate-mcp');

const tvScript = path.join(__dirname, '..', 'skills', 'terminalvibe-orchestration', 'scripts', 'tv.js');

function runTv(args, env = {}) {
  return new Promise((resolve, reject) => {
    cp.execFile(process.execPath, [tvScript, ...args], {
      env: { ...process.env, ...env },
      timeout: 15000,
    }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout.trim());
    });
  });
}

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-secrets-'));
  let bridge;
  try {
    // 1. Validation & blocklist
    assert.equal(validateSecretName('STRIPE_API_KEY'), 'STRIPE_API_KEY');
    assert.equal(validateSecretName('_db_pass_2'), '_db_pass_2');
    for (const bad of ['', '1ABC', 'FOO-BAR', 'FOO BAR', 'a'.repeat(130), 'PATH', 'path', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'BASH_ENV', 'TERMINALVIBE_CONTROL_FILE', 'CLAUDE_CODE_SESSION_ID', 'ELECTRON_RUN_AS_NODE', 'HTTP_PROXY', 'HOME']) {
      assert.throws(() => validateSecretName(bad), `should reject ${bad}`);
    }
    assert.deepEqual(validateSecretNames(['API_KEY', 'API_KEY', 'DB_PASS']), ['API_KEY', 'DB_PASS']);
    assert.throws(() => validateSecretNames([]));
    assert.throws(() => validateSecretRequestParams({ name: 'API_KEY', reason: 'x'.repeat(501) }));
    assert.throws(() => validateSecretExecParams({ secrets: ['API_KEY'], cwd: temp, argv: ['node'], command: 'echo hi' }));
    assert.throws(() => validateSecretExecParams({ secrets: ['API_KEY'], cwd: 'relative', argv: ['node'] }));

    // 2. Vault scoping, isolation, redaction, and secret-exec
    const store = createSecretStore();
    const secretVal = 'sk_live_SuperSecret+Value/99=!';
    store.set('pane-a', 'STRIPE_API_KEY', secretVal);
    assert.deepEqual(store.listNames('pane-a'), ['STRIPE_API_KEY']);
    assert.deepEqual(store.listNames('pane-b'), [], 'secrets are isolated per pane');
    assert.throws(() => store.resolveEnv('pane-b', ['STRIPE_API_KEY']), /not available/);

    // Redaction covers raw, URL-encoded, base64, base64url, hex (lower/upper), and JSON-escaped
    const buf = Buffer.from(secretVal, 'utf8');
    const variants = [
      secretVal,
      encodeURIComponent(secretVal),
      buf.toString('base64'),
      buf.toString('base64url'),
      buf.toString('hex'),
      buf.toString('hex').toUpperCase(),
    ];
    for (const v of variants) {
      const redacted = store.redact(`leak=${v};ok`);
      assert(!redacted.includes(v), `failed to redact variant: ${v}`);
      assert.equal(redacted, 'leak=[REDACTED:STRIPE_API_KEY];ok');
    }

    // secret-exec injects the real value, strips TERMINALVIBE_CONTROL_FILE & TERMINALVIBE_PANE_ID, and redacts stdout + stderr
    const expectedHash = crypto.createHash('sha256').update(secretVal).digest('hex');
    const execRes = await store.exec({
      paneId: 'pane-a',
      secrets: ['STRIPE_API_KEY'],
      cwd: temp,
      argv: [
        process.execPath, '-e',
        [
          'const crypto = require("crypto");',
          'const v = process.env.STRIPE_API_KEY || "";',
          'console.log("HASH:" + crypto.createHash("sha256").update(v).digest("hex"));',
          'console.log("CTL:" + (process.env.TERMINALVIBE_CONTROL_FILE || "NONE"));',
          'console.log("PANE:" + (process.env.TERMINALVIBE_PANE_ID || "NONE"));',
          'console.log("RAW:" + v);',
          'console.log("B64:" + Buffer.from(v).toString("base64"));',
          'console.error("ERR:" + Buffer.from(v).toString("hex"));',
        ].join(' '),
      ],
    });
    assert.equal(execRes.exitCode, 0);
    assert(execRes.stdout.includes(`HASH:${expectedHash}`), 'child process received the real secret');
    assert(execRes.stdout.includes('CTL:NONE'), 'TERMINALVIBE_CONTROL_FILE stripped in secret-exec');
    assert(execRes.stdout.includes('PANE:NONE'), 'TERMINALVIBE_PANE_ID stripped in secret-exec');
    assert(!execRes.stdout.includes(secretVal), 'raw secret never leaks in stdout');
    assert(!execRes.stdout.includes(buf.toString('base64')), 'base64 secret never leaks in stdout');
    assert(!execRes.stderr.includes(buf.toString('hex')), 'hex secret never leaks in stderr');
    assert(execRes.stdout.includes('RAW:[REDACTED:STRIPE_API_KEY]'));
    assert(execRes.stdout.includes('B64:[REDACTED:STRIPE_API_KEY]'));
    assert(execRes.stderr.includes('ERR:[REDACTED:STRIPE_API_KEY]'));

    // Output cut at the size limit, or split inside a character, never shows part of a secret
    const edge = createSecretStore();
    const LIMIT = 256 * 1024;
    const edgeRun = (name, code) => edge.exec({ paneId: 'p', secrets: [name], cwd: temp, argv: [process.execPath, '-e', `const v = process.env.${name};${code}`] });
    edge.set('p', 'LONG_KEY', 'QZJWéKVYQZJWé');
    edge.set('p', 'SHORT_KEY', 'QZJ'); // starts LONG_KEY: redacting it first must not leave the rest of LONG_KEY
    const longBytes = Buffer.byteLength('QZJWéKVYQZJWé');
    await Promise.all(Array.from({ length: longBytes + 1 }, async (_, kept) => {
      for (const stream of ['stdout', 'stderr']) {
        const r = await edgeRun('LONG_KEY', `process.${stream}.write('x'.repeat(${LIMIT - kept}) + v + 'tail')`);
        assert.equal(r.truncated, true);
        assert.match(r[stream], /^x+$/, `${stream} leaked with ${kept} bytes before the limit`);
        assert.equal(r[stream].length, LIMIT - kept);
      }
    }));
    const overlap = createSecretStore();
    overlap.set('p', 'A_KEY', 'QZJWQ');
    const over = await overlap.exec({ paneId: 'p', secrets: ['A_KEY'], cwd: temp, argv: [process.execPath, '-e', `process.stdout.write('x'.repeat(${LIMIT - 5}) + process.env.A_KEY + 'more')`] });
    assert.match(over.stdout, /^x+$/, 'a whole secret at the limit whose end looks like its start');
    const splitRes = await edgeRun('LONG_KEY', 'const b = Buffer.from(v); process.stdout.write(b.subarray(0, 5)); setTimeout(() => process.stdout.write(b.subarray(5)), 200)');
    assert.equal(splitRes.stdout, '[REDACTED:LONG_KEY]');

    // Shell command mode ($VAR_NAME)
    if (process.platform !== 'win32') {
      const shRes = await store.exec({
        paneId: 'pane-a',
        secrets: ['STRIPE_API_KEY'],
        cwd: temp,
        command: 'printf "LEN=%d VAL=%s" "${#STRIPE_API_KEY}" "$STRIPE_API_KEY"',
      });
      assert.equal(shRes.exitCode, 0);
      assert.equal(shRes.stdout, `LEN=${secretVal.length} VAL=[REDACTED:STRIPE_API_KEY]`);
    }

    // Pane B cannot exec with Pane A's secret
    await assert.rejects(() => store.exec({
      paneId: 'pane-b',
      secrets: ['STRIPE_API_KEY'],
      cwd: temp,
      argv: [process.execPath, '-e', 'console.log("ok")'],
    }), /not available/);

    // 3. Launch validation & opaque single-use secretGrant
    const goodLaunch = {
      name: 'Secrets WS',
      paneId: 'pane-a',
      layout: { name: 'Worker', cwd: temp, argv: ['node', '-v'], secrets: ['STRIPE_API_KEY'] },
    };
    validateLaunch(goodLaunch);
    assert.throws(() => validateLaunch({
      name: 'Bad',
      layout: { name: 'Worker', cwd: temp, argv: ['node'], secrets: ['LD_PRELOAD'] },
    }), /reserved/);
    assert.throws(() => validateLaunch({
      name: 'Bad Browser',
      layout: { name: 'B', type: 'browser', url: 'https://example.com/', secrets: ['STRIPE_API_KEY'] },
    }), /Browser panes/);

    const prepared = store.prepareLaunch(goodLaunch);
    assert.equal(prepared.layout.secrets, undefined, 'secrets array stripped before renderer');
    assert.equal(typeof prepared.layout.secretGrant, 'string');
    assert(!JSON.stringify(prepared).includes(secretVal), 'secret value never appears in prepared launch plan');
    const consumed = store.consumeGrant(prepared.layout.secretGrant);
    assert.equal(consumed.STRIPE_API_KEY, secretVal);
    assert.equal(store.consumeGrant(prepared.layout.secretGrant), null, 'grant is single-use');

    // Revocation wipes secrets
    store.revokePane('pane-a');
    assert.deepEqual(store.listNames('pane-a'), []);

    // 4. End-to-end RPC + tv.js CLI test
    const rpcStore = createSecretStore();
    let supportsSecrets = true;
    let nextPromptBehavior = { approved: true, name: 'GH_TOKEN', value: 'ghp_TestSecretToken123456' };
    let promptCalls = 0;

    bridge = await startAgentControl({
      directory: temp,
      async dispatch(request) {
        if (request.method === 'secret-list') {
          return { secrets: rpcStore.listNames(request.params?.paneId) };
        }
        if (request.method === 'secret-exec') {
          return rpcStore.exec(request.params);
        }
        const res = await dispatchWithCapabilities(request, async req => {
          if (req.method === 'list') {
            return {
              capabilities: { launchAsTab: true, ...(supportsSecrets ? { secretRequest: true } : {}) },
              workspaces: [],
            };
          }
          if (req.method === 'secret-request') {
            const parsed = validateSecretRequestParams(req.params);
            if (!parsed.replace && rpcStore.has(parsed.paneId, parsed.name)) {
              return { approved: true, name: parsed.name, envVar: parsed.name, alreadySet: true };
            }
            promptCalls++;
            if (!nextPromptBehavior.approved) return { approved: false, denied: true };
            const finalName = validateSecretName(nextPromptBehavior.name || parsed.name);
            rpcStore.set(parsed.paneId, finalName, nextPromptBehavior.value);
            return { approved: true, name: finalName, envVar: finalName };
          }
          if (req.method === 'read') {
            return { paneId: req.params.paneId, text: `token is ghp_TestSecretToken123456 here` };
          }
          throw new Error('Unexpected method');
        });
        if (request.method === 'read' && typeof res?.text === 'string') {
          return { ...res, text: rpcStore.redact(res.text) };
        }
        return res;
      },
    });

    const cliEnv = { TERMINALVIBE_PANE_ID: 'pane-cli-1' };
    const tv = args => runTv([...args, '--instance', bridge.file], cliEnv);

    // Initially empty
    assert.deepEqual(JSON.parse(await tv(['secret-list'])), { secrets: [] });

    // Request secret -> returns ONLY variable name, NEVER value
    const reqOutRaw = await tv(['secret-request', JSON.stringify({ name: 'GITHUB_TOKEN', reason: 'Create PR' })]);
    assert(!reqOutRaw.includes('ghp_TestSecretToken123456'), 'CLI output must never contain secret value');
    assert.deepEqual(JSON.parse(reqOutRaw), { approved: true, name: 'GH_TOKEN', envVar: 'GH_TOKEN' });
    assert.equal(promptCalls, 1);

    // secret-list shows renamed var only
    assert.deepEqual(JSON.parse(await tv(['secret-list'])), { secrets: ['GH_TOKEN'] });

    // Re-requesting same var without replace reuses without re-prompting
    const reqAgain = JSON.parse(await tv(['secret-request', JSON.stringify({ name: 'GH_TOKEN', reason: 'Again' })]));
    assert.equal(reqAgain.alreadySet, true);
    assert.equal(promptCalls, 1);

    // Denial returns approved:false
    nextPromptBehavior = { approved: false };
    const denied = JSON.parse(await tv(['secret-request', JSON.stringify({ name: 'AWS_SECRET', reason: 'Deploy' })]));
    assert.deepEqual(denied, { approved: false, denied: true });

    // tv.js secret-exec works with the variable name and redacts leaked stdout
    const tvExec = JSON.parse(await tv(['secret-exec', JSON.stringify({
      secrets: ['GH_TOKEN'],
      cwd: temp,
      argv: [process.execPath, '-e', 'console.log("ok:" + (process.env.GH_TOKEN === "ghp_TestSecretToken123456") + " leak:" + process.env.GH_TOKEN)'],
    })]));
    assert.equal(tvExec.exitCode, 0);
    assert.equal(tvExec.stdout.trim(), 'ok:true leak:[REDACTED:GH_TOKEN]');

    // tv.js read redacts active secrets from terminal snapshots
    const readRes = JSON.parse(await tv(['read', JSON.stringify({ paneId: 'pane-cli-1' })]));
    assert.equal(readRes.text, 'token is [REDACTED:GH_TOKEN] here');

    // The same flow as MCP tools
    const mcp = async (name, args, env = {}) => {
      const child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'electron', 'delegate-mcp.js')], {
        env: { ...process.env, HOME: temp, USERPROFILE: temp, TERMINALVIBE_CONTROL_FILE: bridge.file, TERMINALVIBE_PANE_ID: 'pane-mcp',
          TERMINALVIBE_DELEGATE_ACCESS_FILE: '', TERMINALVIBE_DELEGATE_ACCESS: 'full', TERMINALVIBE_DELEGATE_HARNESS: 'codex', TERMINALVIBE_DELEGATE_CWD: temp, TERMINALVIBE_BROWSER_ONLY: '', ...env },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      try {
        return await new Promise((resolve, reject) => {
          let out = '';
          child.on('error', reject);
          child.on('exit', () => reject(new Error('MCP server exited without a reply')));
          child.stdout.setEncoding('utf8').on('data', c => { out += c; if (out.includes('\n')) resolve(JSON.parse(out)); });
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: name ? { name, arguments: args } : {} }) + '\n');
        });
      } finally { child.kill(); }
    };
    const toolNames = async env => (await mcp(null, null, env)).result.tools.map(t => t.name);
    assert.deepEqual((await toolNames()).filter(n => /secret/.test(n)), ['request_secret', 'run_with_secret']);
    assert(!(await toolNames({ TERMINALVIBE_BROWSER_ONLY: '1' })).some(n => /secret/.test(n)), 'browser workers get no secrets');
    nextPromptBehavior = { approved: true, name: 'MCP_TOKEN', value: 'mcp_TestSecretValue98765' };
    // A paneId in the arguments must not reach another pane's secrets.
    const asked = await mcp('request_secret', { name: 'MCP_TOKEN', reason: 'Test', paneId: 'pane-cli-1' });
    assert.deepEqual(JSON.parse(asked.result.content[0].text), { approved: true, name: 'MCP_TOKEN', envVar: 'MCP_TOKEN' });
    assert.deepEqual(rpcStore.listNames('pane-mcp'), ['MCP_TOKEN']);
    const useIt = { secrets: ['MCP_TOKEN'], argv: [process.execPath, '-e', 'console.log(process.env.MCP_TOKEN.length, process.env.MCP_TOKEN)'] };
    const ran = await mcp('run_with_secret', useIt);
    assert.equal(JSON.parse(ran.result.content[0].text).stdout.trim(), '24 [REDACTED:MCP_TOKEN]');
    assert.match((await mcp('run_with_secret', { ...useIt, secrets: ['GH_TOKEN'], paneId: 'pane-cli-1' })).result.content[0].text, /not available/);
    for (const [access, harness, allowed] of [['read-only', 'codex', false], ['edits', 'codex', false], ['read-only', 'claude', false], ['edits', 'claude', true]]) {
      const r = await mcp('run_with_secret', useIt, { TERMINALVIBE_DELEGATE_ACCESS: access, TERMINALVIBE_DELEGATE_HARNESS: harness });
      assert.equal(!r.result.isError, allowed, `${harness} ${access}`);
    }
    nextPromptBehavior = { approved: false };
    assert.deepEqual(JSON.parse((await mcp('request_secret', { name: 'OTHER_KEY', reason: 'Test' })).result.content[0].text), { approved: false, denied: true });

    // Missing capability fails fast
    supportsSecrets = false;
    await assert.rejects(() => tv(['secret-list']), /secretRequest/);
    await assert.rejects(() => tv(['secret-request', JSON.stringify({ name: 'FOO' })]), /secretRequest/);

    // 5. Skill manager syncBundled refreshes bundled files while preserving user additions & skipping symlinks
    const skillHome = path.join(temp, 'skill-home');
    const mgr = createSkillManager({ home: skillHome, env: {} });
    mgr.setEnabled('all', true);
    const claudeDir = mgr.details().find(r => r.id === 'claude').path;
    fs.writeFileSync(path.join(claudeDir, 'SKILL.md'), 'old content');
    fs.writeFileSync(path.join(claudeDir, 'custom.txt'), 'keep me');
    mgr.syncBundled();
    assert(fs.readFileSync(path.join(claudeDir, 'SKILL.md'), 'utf8').includes('secret-request'), 'syncBundled updated SKILL.md');
    assert.equal(fs.readFileSync(path.join(claudeDir, 'custom.txt'), 'utf8'), 'keep me', 'syncBundled preserved custom file');

    // 6. MCP instructions fit within Claude Code's 4096-char budget and mention secret requests
    const combined = `${ORCHESTRATION_INSTRUCTIONS}\n\n${OPENUI_BRIEF}`;
    assert(combined.length < 4096, `MCP instructions (${combined.length}) must stay under 4096 chars`);
    assert(/request_secret/.test(ORCHESTRATION_INSTRUCTIONS), 'MCP instructions must guide agents to use secret request flow');
    assert(/orchestration_guide/.test(ORCHESTRATION_INSTRUCTIONS));
    // When to use the browser and secret tools: said to every harness, and in the skill.
    assert(/e2e/.test(ORCHESTRATION_INSTRUCTIONS));
    const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'terminalvibe-orchestration', 'SKILL.md'), 'utf8');
    for (const text of [subagentRules('claude'), subagentRules('codex'), subagentRules('opencode'), skill]) {
      assert.match(text, /e2e/); assert.match(text, /all before you start/); assert.match(text, /refuse password\s+fields/);
    }

    console.log('PASS: secret vault, isolation, redaction, exec, launch grants, tv.js CLI, MCP tools, skill sync, and MCP instructions');
  } finally {
    if (bridge) bridge.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
