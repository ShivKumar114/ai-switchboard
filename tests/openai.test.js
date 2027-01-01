'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const http = require('http');
const S = '../vscode/src/';
const { Store, MemoryBackend, MemorySecrets } = require(S + 'store'); const { AccountPool } = require(S + 'pool'); const { Router } = require(S + 'router');
const { Engine } = require(S + 'engine'); const { Bridge } = require(S + 'bridge'); const { OpenAIServer, normalize, parseModel, modelList } = require(S + 'openai');

function mock() {
  const hits = []; let mode = {};
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const key = req.headers.authorization || req.headers['x-api-key'] || req.headers['x-goog-api-key'] || ''; hits.push({ url: req.url, key, body: b });
      const m = mode[key] || mode['*'] || {};
      if (m.status) { res.writeHead(m.status, { 'content-type': 'application/json' }); return res.end('{"error":"x"}'); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n'); const ans = m.answer || 'hello world from the model';
      if (req.url.startsWith('/v1/messages')) { send({ type: 'message_start', message: { usage: { input_tokens: 11 } } }); for (const c of ans.match(/.{1,4}/g)) send({ type: 'content_block_delta', delta: { text: c } }); send({ type: 'message_delta', usage: { output_tokens: 5 } }); }
      else { for (const c of ans.match(/.{1,4}/g)) send({ choices: [{ delta: { content: c } }] }); send({ choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 9, completion_tokens: 4 } }); }
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: 'http://127.0.0.1:' + srv.address().port, hits, set: (k, v) => (mode[k] = v) })));
}
async function rig() {
  const store = new Store(new MemoryBackend()); const secrets = new MemorySecrets(); const st = { maxAccountsPerProvider: 100, preferWeb: true, strategy: 'sticky', historyEnabled: true, maxConcurrentTasks: 3, timeoutSec: 20 };
  const pool = new AccountPool({ store, secrets, getSettings: () => st }); const router = new Router(store); const bridge = new Bridge({ port: 0, token: 't' });
  const engine = new Engine({ store, pool, router, bridge, secrets, getSettings: () => st });
  const m = await mock(); const api = new OpenAIServer({ engine, getKey: () => 'sk-sb-test', port: 0 }); await api.start();
  return { store, pool, engine, m, api, base: 'http://127.0.0.1:' + api.port };
}
function call(rig_, { path = '/v1/chat/completions', method = 'POST', body, headers = {}, host } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: rig_.api.port, path, method, headers: Object.assign({ authorization: 'Bearer sk-sb-test', 'content-type': 'application/json' }, data ? { 'content-length': Buffer.byteLength(data) } : {}, host ? { host } : {}, headers) }, (res) => {
      let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: t, json: (() => { try { return JSON.parse(t); } catch (e) { return null; } })() }));
    }); req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const msgs = (t) => [{ role: 'system', content: 'You are Cline.' }, { role: 'user', content: t }];

test('normalize / parseModel / modelList', () => {
  const n = normalize([{ role: 'system', content: 'S1' }, { role: 'developer', content: 'S2' }, { role: 'assistant', content: 'stray' }, { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url', image_url: {} }, { type: 'text', text: 'b' }] }, { role: 'user', content: 'c' }, { role: 'assistant', content: 'd' }, { role: 'tool', content: 'result' }]);
  assert.equal(n.system, 'S1\n\nS2'); assert.deepEqual(n.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.match(n.messages[0].content, /^a\[image omitted\]b\n\nc$/); assert.match(n.messages[2].content, /\[tool result\]\nresult/);
  assert.deepEqual(parseModel('switchboard-claude'), { provider: 'claude', kind: 'auto' }); assert.deepEqual(parseModel('switchboard-fix'), { provider: 'auto', kind: 'fix' }); assert.deepEqual(parseModel('gpt-4'), { provider: 'auto', kind: 'auto' });
  const ids = modelList().map((x) => x.id); for (const x of ['switchboard-auto', 'switchboard-deepseek', 'switchboard-gemini', 'switchboard-fix', 'switchboard-review']) assert.ok(ids.includes(x), x);
});

test('auth: key required, browser origins and foreign hosts refused', async () => {
  const R = await rig();
  try {
    assert.equal((await call(R, { path: '/v1/models', method: 'GET', headers: { authorization: '' } })).status, 401);
    assert.equal((await call(R, { path: '/v1/models', method: 'GET', headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await call(R, { path: '/v1/models', method: 'GET', headers: { origin: 'https://evil.example' } })).status, 401);
    assert.equal((await call(R, { path: '/v1/models', method: 'GET', host: 'evil.example' })).status, 401);
    const ok = await call(R, { path: '/v1/models', method: 'GET' }); assert.equal(ok.status, 200); assert.equal(ok.json.object, 'list');
    assert.equal((await call(R, { path: '/v1/embeddings', body: {} })).status, 404);
    assert.equal((await call(R, { path: '/v1/models', method: 'GET', headers: { authorization: '', 'x-api-key': 'sk-sb-test' } })).status, 200, 'x-api-key also accepted');
  } finally { R.api.stop(); R.m.srv.close(); }
});

test('chat completions: non-stream, raw prompt untouched, provider header', async () => {
  const R = await rig();
  try {
    await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-ds', label: 'DS1', baseUrl: R.m.url }); R.m.set('*', { answer: 'Here is the answer.' });
    const r = await call(R, { body: { model: 'switchboard-auto', messages: msgs('explain what a mutex is') } });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.object, 'chat.completion'); assert.equal(r.json.choices[0].message.content, 'Here is the answer.'); assert.equal(r.json.choices[0].finish_reason, 'stop');
    assert.ok(r.json.usage.total_tokens > 0); assert.equal(r.headers['x-switchboard-provider'], 'deepseek');
    const sent = JSON.parse(R.m.hits[0].body); const all = JSON.stringify(sent.messages);
    assert.match(all, /You are Cline\./); assert.ok(!/senior engineer working inside a code editor/.test(all), "the editor's own system prompt must not be injected for API clients");
    assert.equal((await call(R, { body: { messages: [] } })).status, 400);
    assert.equal((await call(R, { body: { messages: msgs('x'), tools: [{ type: 'function', function: { name: 'f' } }] } })).status, 400);
    assert.equal((await call(R, { body: { messages: [{ role: 'system', content: 's' }] } })).status, 400);
  } finally { R.api.stop(); R.m.srv.close(); }
});

test('chat completions: SSE streaming matches the full answer', async () => {
  const R = await rig();
  try {
    await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-ds', label: 'DS1', baseUrl: R.m.url }); R.m.set('*', { answer: 'Streaming text that arrives in several pieces.' });
    const r = await call(R, { body: { model: 'switchboard-deepseek', stream: true, messages: msgs('hi') } });
    assert.equal(r.status, 200); assert.match(r.headers['content-type'], /text\/event-stream/);
    const events = r.text.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
    assert.equal(events[events.length - 1], '[DONE]');
    const objs = events.slice(0, -1).map((e) => JSON.parse(e)); assert.equal(objs[0].choices[0].delta.role, 'assistant');
    const text = objs.map((o) => o.choices[0].delta.content || '').join(''); assert.equal(text, 'Streaming text that arrives in several pieces.');
    assert.ok(objs.filter((o) => o.choices[0].delta.content).length > 2, 'delivered in pieces'); assert.equal(objs[objs.length - 1].choices[0].finish_reason, 'stop');
  } finally { R.api.stop(); R.m.srv.close(); }
});

test('failover across accounts and providers; exhausted -> 429 with Retry-After', async () => {
  const R = await rig();
  try {
    await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-ds', label: 'DS1', baseUrl: R.m.url }); await R.pool.add({ provider: 'claude', kind: 'api', key: 'k-cl', label: 'CL1', baseUrl: R.m.url });
    R.m.set('k-ds', { status: 429 }); R.m.set('Bearer k-ds', { status: 429 }); R.m.set('k-cl', { answer: 'from claude' });
    const r = await call(R, { body: { model: 'switchboard-chat', messages: msgs('hello there') } });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.choices[0].message.content, 'from claude'); assert.equal(r.headers['x-switchboard-provider'], 'claude');
    R.m.set('k-cl', { status: 429 });
    const r2 = await call(R, { body: { model: 'switchboard-auto', messages: msgs('hello again') } });
    assert.equal(r2.status, 429); assert.equal(r2.json.error.type, 'rate_limit_exceeded'); assert.ok(+r2.headers['retry-after'] > 0, 'Retry-After tells the client when to come back');
  } finally { R.api.stop(); R.m.srv.close(); }
});

test('client disconnect cancels the upstream task', async () => {
  const R = await rig();
  const slow = http.createServer(() => { /* never answers */ }); await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  try {
    await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k', label: 'DS', baseUrl: 'http://127.0.0.1:' + slow.address().port });
    const req = http.request({ host: '127.0.0.1', port: R.api.port, path: '/v1/chat/completions', method: 'POST', headers: { authorization: 'Bearer sk-sb-test', 'content-type': 'application/json' } }); req.on('error', () => {});
    req.end(JSON.stringify({ model: 'switchboard-deepseek', stream: true, messages: msgs('wait') }));
    for (let i = 0; i < 30 && R.engine.running.size === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(R.engine.running.size, 1, 'task started'); req.destroy();
    for (let i = 0; i < 40 && R.engine.running.size > 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(R.engine.running.size, 0, 'task cancelled after the client went away'); assert.equal(R.api.status().active, 0);
  } finally { R.api.stop(); R.m.srv.close(); slow.close(); slow.closeAllConnections && slow.closeAllConnections(); }
});
