'use strict';
// OpenCode 2.x replaced the HTTP API (/api/*, new events). This is a client in the shape of the 1.x SDK that
// chat-sdk.js uses, with 2.x events translated to 1.x ones, so OpenCodeSession works with both.

// One translator per event stream. forms: requestID -> { sessionID, fields }, needed to reply.
function translator(asks = new Map()) {
  const tools = new Map(), inbox = new Map(); // inbox: sessionID -> inboxIDs not delivered yet
  const models = new Map(); // sessionID -> "provider/model" of its current step
  const shells = new Map(); // background shell id -> the file its output streams to
  const part = p => [{ type: 'message.part.updated', properties: { sessionID: p.sessionID, part: p } }];
  const text = content => (Array.isArray(content) ? content : []).filter(c => c?.type === 'text').map(c => c.text).join('\n');
  return event => {
    // A null/scalar/typeless SSE payload must not throw here: the consumer would tear the stream down.
    if (!event || typeof event !== 'object') return [];
    const { type, data: rawData } = event;
    const d = rawData && typeof rawData === 'object' ? rawData : {};
    if (typeof type !== 'string') return [];
    const sessionID = d.sessionID;
    const idle = { type: 'session.idle', properties: { sessionID } };
    if (type === 'session.text.ended' || type === 'session.reasoning.ended') {
      const kind = type.split('.')[1];
      return part({ id: `${d.assistantMessageID}:${kind}:${d.ordinal}`, messageID: d.assistantMessageID, sessionID, type: kind, text: d.text, time: { end: 1 } });
    }
    if (type.startsWith('session.tool.')) {
      let t = tools.get(d.id);
      if (type === 'session.tool.input.started') {
        // 2.x calls the task tool "subagent".
        tools.set(d.id, { id: d.id, sessionID, messageID: d.assistantMessageID, type: 'tool', tool: d.name === 'subagent' ? 'task' : d.name, state: { input: {}, metadata: {} } });
        return [];
      }
      if (!t) return [];
      const state = { ...t.state };
      if (type === 'session.tool.called') {
        Object.assign(state, { status: 'running', time: { start: Date.now() },
          input: t.tool === 'task' ? { ...d.input, subagent_type: d.input?.agent } : d.input });
      } else if (type === 'session.tool.progress' || type === 'session.tool.success') {
        const { sessionID: child, ...meta } = d.metadata || {};
        state.metadata = { ...state.metadata, ...meta, ...(child ? { sessionId: child } : {}) };
        if (state.metadata.shellID && shells.has(state.metadata.shellID)) state.metadata.file = shells.get(state.metadata.shellID);
        if (type === 'session.tool.success') {
          const out = text(d.content);
          // A subagent whose call returns while it still works runs in the background: it stays running until its job ends.
          if (t.tool === 'task' && meta.status === 'running') Object.assign(state.metadata, { background: true });
          else state.status = 'completed';
          state.output = t.tool === 'task' ? out.replace(/^<subagent [^>]*>\n?|\n?<\/subagent>\s*$/g, '') : out;
          tools.delete(d.id);
        }
      } else if (type === 'session.tool.failed') {
        Object.assign(state, { status: 'error', error: d.error?.message || 'The tool failed' });
      } else return [];
      if (state.status === 'completed' || state.status === 'error') { state.time = { ...state.time, end: Date.now() }; tools.delete(d.id); }
      t = { ...t, state };
      if (tools.has(d.id)) tools.set(d.id, t);
      return part(t);
    }
    // Usage: each model call's tokens when its step ends, then the session's running cost.
    if (type === 'session.step.started') { if (d.model) models.set(sessionID, `${d.model.providerID}/${d.model.id}`); return []; }
    if (type === 'session.step.ended') return [{ type: 'session.usage', properties: { sessionID, tokens: d.tokens, model: models.get(sessionID) } }];
    if (type === 'session.usage.updated') return [{ type: 'session.usage', properties: { sessionID, cost: d.cost } }];
    if (type === 'session.compaction.started') return [{ type: 'session.compacting', properties: { sessionID } }];
    if (type === 'session.compaction.ended') return [{ type: 'session.compacted', properties: { sessionID } }];
    if (type === 'session.compaction.failed') return [{ type: 'session.error', properties: { sessionID, error: d.error } }];
    if (type === 'permission.asked') {
      asks.set(d.id, { sessionID });
      return [{ type, properties: { id: d.id, sessionID, permission: d.action, patterns: d.resources, always: d.save, metadata: d.metadata || {} } }];
    }
    if (type === 'permission.replied') return [{ type, properties: d }];
    if (type === 'form.created') {
      const form = d.form || {}, fields = (Array.isArray(form.fields) ? form.fields : []).filter(f => f && !f.hidden);
      asks.set(form.id, { sessionID: form.sessionID, fields });
      return [{ type: 'question.asked', properties: { id: form.id, sessionID: form.sessionID, questions: fields.map(f => ({
        question: f.description || f.title || form.title, header: f.title || '', multiple: f.type === 'multiselect',
        options: f.type === 'boolean' ? [{ label: 'Yes' }, { label: 'No' }] : f.options || [] })) } }];
    }
    if (type === 'form.replied' || type === 'form.cancelled') return [{ type: 'question.replied', properties: { sessionID, requestID: d.id } }];
    if (type === 'session.step.failed' || type === 'session.execution.failed') {
      const error = d.error?.type === 'aborted' ? [] : [{ type: 'session.error', properties: { sessionID, error: d.error } }];
      return type === 'session.step.failed' ? error : [...error, idle];
    }
    // A prompt posted mid-execution waits in the session's inbox. A steer missed by the execution's last model call
    // (and every queued one) runs in a new execution right after this one ends, so the turn isn't over yet.
    if (type === 'session.inbox.enqueued') {
      inbox.set(sessionID, (inbox.get(sessionID) || new Set()).add(d.inboxID));
      // A background job's result (<background-result kind state …>output</…>) is posted as a message that starts a turn.
      const result = d.item?.type === 'synthetic' && /^<background-result ([^>]*)>\n?([\s\S]*?)\n?<\/background-result>\s*$/.exec(d.item.payload?.text || '');
      if (!result) return [];
      const attr = name => new RegExp(`\\b${name}="([^"]*)"`).exec(result[1])?.[1] || '';
      return [{ type: 'session.background', properties: { sessionID, kind: attr('kind'), id: attr('sessionID') || attr('id'), state: attr('state'),
        command: attr('command'), description: attr('description'), text: result[2] } }];
    }
    // Background jobs (a shell command run with background:true, a subagent): started, then ended.
    if (type === 'shell.created') { if (d.info?.id && d.info.file) shells.set(d.info.id, d.info.file); return []; }
    if (type === 'experimental.job.updated') {
      const j = d.info || {};
      return [{ type: 'session.job', properties: { sessionID: j.sessionID, job: { kind: j.kind, id: j.childSessionID || j.shellID || j.id, status: j.status,
        title: j.description || j.title || j.command || '', command: j.command || '', startedAt: j.time?.started || Date.now(), file: shells.get(j.shellID) || null } } }];
    }
    if (type === 'session.inbox.delivered' || type === 'session.inbox.cancelled') { inbox.get(sessionID)?.delete(d.inboxID); return []; }
    if (type === 'session.execution.succeeded') return inbox.get(sessionID)?.size ? [] : [idle];
    if (type === 'session.execution.interrupted') return d.reason === 'superseded' ? [] : [idle];
    return [];
  };
}

// The 2.x answer to a form: option labels back to their values, typed per field.
const formAnswer = (fields, answers) => Object.fromEntries(fields.map((f, i) => {
  const values = (answers[i] || []).map(label => f.options?.find(o => o.label === label)?.value ?? label);
  return [f.key, f.type === 'multiselect' ? values : f.type === 'boolean' ? values[0] === 'Yes'
    : f.type === 'number' || f.type === 'integer' ? Number(values[0]) : values[0] ?? ''];
}));

// The 1.x provider.list shape, grouped from the models: a provider the provider list doesn't show yet (OpenCode's own
// "opencode" provider loads late) still gets its models. Only providers the user turned off are left out.
function catalog(providers, models) {
  const known = new Map(providers.map(p => [p.id, p]));
  const all = new Map();
  for (const m of models) {
    const p = known.get(m.providerID);
    if (m.enabled === false || p?.activation === 'disabled') continue;
    if (!all.has(m.providerID)) all.set(m.providerID, { id: m.providerID, name: p?.name || m.providerID, models: {} });
    all.get(m.providerID).models[m.id] = m;
  }
  return { all: [...all.values()], connected: [...all.keys()] };
}

function createClient({ baseUrl, headers }) {
  const asks = new Map(), agents = new Map();
  async function api(method, route, { body, directory, signal } = {}) {
    const query = directory ? '?' + new URLSearchParams({ 'location[directory]': directory }) : '';
    const res = await fetch(baseUrl + route + query, { method, signal,
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    const raw = await res.text();
    let json = null; try { json = JSON.parse(raw); } catch {}
    if (!res.ok) throw Error(json?.message || json?.error?.message || `OpenCode request failed (${res.status})`);
    return json;
  }
  const at = id => '/api/session/' + encodeURIComponent(id);
  // In 2.x the model and agent belong to the session, not the prompt. model: { providerID, modelID } or "provider/model".
  async function select(sessionID, model, variant, agent = 'build') {
    if (typeof model === 'string') model = { providerID: model.slice(0, model.indexOf('/')), modelID: model.slice(model.indexOf('/') + 1) };
    if (model) await api('POST', at(sessionID) + '/model', { body: { model: {
      providerID: model.providerID, id: model.modelID, ...(variant ? { variant } : {}),
    } } });
    if (agent !== (agents.get(sessionID) || 'build') || !agents.has(sessionID)) {
      await api('POST', at(sessionID) + '/agent', { body: { agent } });
      agents.set(sessionID, agent);
    }
  }
  return {
    session: {
      create: ({ directory }) => api('POST', '/api/session', { body: { location: { directory } } }),
      get: ({ sessionID }) => api('GET', at(sessionID)),
      fork: ({ sessionID }) => api('POST', at(sessionID) + '/fork', { body: {} }),
      abort: ({ sessionID }) => api('POST', at(sessionID) + '/interrupt'),
      async promptAsync({ sessionID, model, variant, agent, parts }) {
        await select(sessionID, model, variant, agent);
        const files = parts.filter(p => p.type === 'file').map(p => ({ uri: p.url }));
        await api('POST', at(sessionID) + '/prompt', { body: { text: parts.find(p => p.type === 'text').text, ...(files.length ? { files } : {}) } });
        return {};
      },
      // A command (its template filled with the arguments) runs like a prompt; compact summarizes the session.
      async command({ sessionID, model, variant, agent, command, arguments: text = '' }) {
        await select(sessionID, model, variant, agent);
        await api('POST', at(sessionID) + '/command', { body: { name: command, text } });
        return {};
      },
      summarize: async ({ sessionID }) => { await api('POST', at(sessionID) + '/compact', { body: {} }); return {}; },
      contextLimit: async ({ sessionID }) => (await api('GET', `/api/experimental/session/${encodeURIComponent(sessionID)}/context/usage`))?.data?.window?.limit || 0,
    },
    permission: {
      reply: async ({ requestID, reply, message }) => {
        const sid = asks.get(requestID)?.sessionID;
        try { return await api('POST', `${at(sid)}/permission/${requestID}/reply`, { body: { decision: reply, ...(message ? { message } : {}) } }); }
        finally { asks.delete(requestID); }
      },
    },
    question: {
      reply: async ({ requestID, answers }) => {
        const entry = asks.get(requestID);
        try { return await api('POST', `${at(entry?.sessionID)}/form/${requestID}/reply`, { body: { answer: formAnswer(entry?.fields || [], answers) } }); }
        finally { asks.delete(requestID); }
      },
      reject: async ({ requestID }) => {
        const sid = asks.get(requestID)?.sessionID;
        try { return await api('DELETE', `${at(sid)}/form/${requestID}`); }
        finally { asks.delete(requestID); }
      },
    },
    event: {
      async subscribe({ directory }, { signal } = {}) {
        const res = await fetch(baseUrl + '/api/event?' + new URLSearchParams({ 'location[directory]': directory }), { headers, signal });
        if (!res.ok) throw Error(`OpenCode events failed (${res.status})`);
        const translate = translator(asks);
        return { stream: (async function* () {
          const decoder = new TextDecoder();
          let buffer = '';
          for await (const chunk of res.body) {
            buffer += decoder.decode(chunk, { stream: true });
            // Cursor scan + one remainder slice per chunk (a split() rescans the retained
            // partial line on every chunk; a long line arriving in small chunks is O(n^2)).
            let start = 0;
            for (let i; (i = buffer.indexOf('\n', start)) >= 0;) {
              const line = buffer.slice(start, i); start = i + 1;
              if (!line.startsWith('data:')) continue;
              let event; try { event = JSON.parse(line.slice(5)); } catch { continue; }
              yield* translate(event);
            }
            if (start) buffer = buffer.slice(start);
            if (buffer.length > 16 * 1024 * 1024) buffer = buffer.slice(-16 * 1024 * 1024); // a server streaming without newlines must not grow this without bound
          }
        })() };
      },
    },
    provider: {
      async list({ directory }, { signal } = {}) {
        let providers, models, last = '', same = 0;
        // The catalog fills in after the server starts listening (empty, then some providers, then each provider's
        // remote model list), with no "ready" signal: wait until it stops changing for two reads (~1s).
        // ponytail: a provider slower than that still comes in partial; the picker re-probes once the list is stale.
        for (let i = 0; i < 20; i++) {
          [providers, models] = await Promise.all(['/api/provider', '/api/model'].map(r => api('GET', r, { directory, signal })));
          const sig = providers.data.map(p => p.id).join() + '|' + models.data.length;
          same = models.data.length && sig === last ? same + 1 : 0;
          if (same >= 2) break;
          last = sig;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        return { data: catalog(providers.data, models.data) };
      },
    },
    app: { skills: ({ directory }, { signal } = {}) => api('GET', '/api/skill', { directory, signal }) },
    job: { cancel: ({ id }) => api('POST', `/api/experimental/job/${encodeURIComponent(id)}/cancel`, { body: {} }) },
  };
}

// The 2.x TUI takes only --session/--auto ("Unrecognized flag: --model"), so the chat's 1.x-style launch
// arguments become config. Only a --standalone TUI reads it: by default it attaches to the background service,
// which loaded its own. It has no --fork: a side chat forked from a session starts a new one.
function tuiLaunch(argv, configContent) {
  let config; try { config = JSON.parse(configContent || '{}') || {}; } catch { config = {}; }
  const out = ['--standalone'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model' || a === '-m') config.model = argv[++i];
    else if (a === '--agent') config.default_agent = argv[++i];
    else if (a === '--fork') { const s = out.lastIndexOf('--session'); if (s >= 0) out.splice(s, 2); }
    else out.push(a);
  }
  return { argv: out, config: JSON.stringify(config) };
}

module.exports = { createClient, translator, formAnswer, catalog, tuiLaunch };

if (require.main === module) {
  const assert = require('assert');
  const cat = catalog([{ id: 'nvidia', name: 'Nvidia', activation: 'auto' }, { id: 'off', name: 'Off', activation: 'disabled' }],
    [{ id: 'a', providerID: 'nvidia' }, { id: 'free', providerID: 'opencode' }, { id: 'x', providerID: 'off' }, { id: 'y', providerID: 'nvidia', enabled: false }]);
  assert.deepStrictEqual(cat.all.map(p => [p.id, p.name, Object.keys(p.models)]), [['nvidia', 'Nvidia', ['a']], ['opencode', 'opencode', ['free']]],
    'a provider missing from the provider list keeps its models; disabled ones stay out');
  assert.deepStrictEqual(tuiLaunch(['--model', 'p/m', '--agent', 'plan', '--session', 's1'], '{"mcp":{}}'),
    { argv: ['--standalone', '--session', 's1'], config: '{"mcp":{},"model":"p/m","default_agent":"plan"}' });
  assert.deepStrictEqual(tuiLaunch(['--auto', '--session', 'f', '--fork'], 'bad').argv, ['--standalone', '--auto'], 'no fork: a new session');
  const t = translator();
  const run =(type, data) => t({ type, data: { sessionID: 's', ...data } });
  run('session.tool.input.started', { id: 'c', name: 'subagent' });
  assert.strictEqual(run('session.tool.called', { id: 'c', input: { agent: 'general' } })[0].properties.part.tool, 'task');
  assert.strictEqual(run('session.tool.progress', { id: 'c', metadata: { sessionID: 'kid' } })[0].properties.part.state.metadata.sessionId, 'kid');
  const done = run('session.tool.success', { id: 'c', content: [{ type: 'text', text: '<subagent sessionID="kid" state="completed">\npong\n</subagent>' }] });
  assert.strictEqual(done[0].properties.part.state.output, 'pong');
  assert.deepStrictEqual(run('session.execution.failed', { error: { message: 'no' } }).map(e => e.type), ['session.error', 'session.idle']);
  assert.deepStrictEqual(run('session.step.failed', { error: { type: 'aborted' } }), []);
  run('session.inbox.enqueued', { inboxID: 'i1' });
  assert.deepStrictEqual(run('session.execution.succeeded'), [], 'a prompt still in the inbox keeps the turn going');
  assert.deepStrictEqual(run('session.execution.interrupted', { reason: 'superseded' }), [], 'a superseded execution is followed by a new one');
  run('session.inbox.delivered', { inboxID: 'i1' });
  assert.deepStrictEqual(run('session.execution.succeeded').map(e => e.type), ['session.idle']);
  assert.deepStrictEqual(run('session.execution.interrupted', { reason: 'user' }).map(e => e.type), ['session.idle']);
  run('session.step.started', { model: { providerID: 'opencode', id: 'big-pickle' } });
  const tokens = { input: 224, output: 10, reasoning: 4, cache: { read: 11508, write: 0 } };
  assert.deepStrictEqual(run('session.step.ended', { tokens })[0].properties, { sessionID: 's', tokens, model: 'opencode/big-pickle' });
  assert.deepStrictEqual(run('session.usage.updated', { cost: 0.5, tokens })[0].properties, { sessionID: 's', cost: 0.5 }, 'the running cost alone: the step was counted');
  assert.strictEqual(run('session.compaction.started', {})[0].type, 'session.compacting');
  assert.strictEqual(run('session.compaction.ended', {})[0].type, 'session.compacted');
  assert.strictEqual(run('session.compaction.failed', { error: { message: 'Nothing to compact yet' } })[0].type, 'session.error');
  assert.deepStrictEqual(formAnswer([{ key: 'q0', type: 'string', options: [{ label: 'Tea', value: 't' }] }, { key: 'q1', type: 'multiselect' }], [['Tea'], ['a', 'b']]),
    { q0: 't', q1: ['a', 'b'] });
  console.log('opencode-v2: ok');
}
