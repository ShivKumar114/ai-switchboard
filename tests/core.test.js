'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const http = require('http');
const S = '../vscode/src/';
const { Store, MemoryBackend, MemorySecrets } = require(S + 'store'); const { AccountPool } = require(S + 'pool'); const { Router, classify } = require(S + 'router');
const { Engine } = require(S + 'engine'); const { Bridge } = require(S + 'bridge'); const { completeApi } = require(S + 'providers/api');
const { parseResetTime, redact } = require(S + 'util');

// ---- mock provider servers ----
function mock() {
  const hits = []; let mode = {};
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const key = req.headers.authorization || req.headers['x-api-key'] || req.headers['x-goog-api-key'] || ''; hits.push({ url: req.url, key, body: b });
      const m = mode[key] || mode['*'] || {};
      if (m.status) { res.writeHead(m.status, Object.assign({ 'content-type': 'application/json' }, m.headers || {})); return res.end(m.body || '{"error":"x"}'); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
      const ans = m.answer || 'hello world';
      if (req.url.startsWith('/v1/messages')) { send({ type: 'message_start', message: { usage: { input_tokens: 11 } } }); for (const c of ans.match(/.{1,4}/g)) send({ type: 'content_block_delta', delta: { text: c } }); send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }); }
      else if (req.url.includes(':streamGenerateContent')) { for (const c of ans.match(/.{1,4}/g)) send({ candidates: [{ content: { parts: [{ text: c }] } }] }); send({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '' }] } }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 } }); }
      else { for (const c of ans.match(/.{1,4}/g)) send({ choices: [{ delta: { content: c } }] }); send({ choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 9, completion_tokens: 4 } }); }
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: 'http://127.0.0.1:' + srv.address().port, hits, set: (k, v) => (mode[k] = v), reset: () => (mode = {}) })));
}
async function rig(settings = {}) {
  const store = new Store(new MemoryBackend()); const secrets = new MemorySecrets(); const st = Object.assign({ maxAccountsPerProvider: 100, preferWeb: true, strategy: 'sticky', historyEnabled: true, maxConcurrentTasks: 3, timeoutSec: 10 }, settings);
  const pool = new AccountPool({ store, secrets, getSettings: () => st }); const router = new Router(store); const bridge = new Bridge({ port: 0, token: 'tok123' });
  const engine = new Engine({ store, pool, router, bridge, secrets, getSettings: () => st }); const events = []; engine.on('event', (e) => events.push(e));
  return { store, secrets, pool, router, bridge, engine, events, st };
}

test('util: reset time + redact', () => {
  const now = new Date(2026, 11, 25, 20, 0, 0).getTime();
  const t = parseResetTime('Usage limit reached. Your limit will reset at 22:30', now); assert.equal(new Date(t).getHours(), 22); assert.equal(new Date(t).getMinutes(), 30);
  assert.ok(parseResetTime('try again in 5 hours', now) - now === 5 * 3600e3);
  assert.equal(parseResetTime('nothing here', now), 0);
  const r = redact('Bearer abcdefghijklmnop1234 and sk-abcdefghijklmnopqrstuvwx and ?key=SECRETVALUE'); assert.ok(!/abcdefghijklmnop1234|sk-abcdefghij|SECRETVALUE/.test(r), r);
});

test('classify routes the right kinds', () => {
  const c = [['fix the crash in login', 'fix'], ['explain what does this regex do', 'explain'], ['write unit tests for parser', 'test'], ['refactor this to be simpler', 'refactor'], ['review this for security issues', 'review'], ['add a docstring', 'docs'], ['implement a debounce function', 'code'], ['hello there', 'chat']];
  for (const [t, k] of c) assert.equal(classify(t), k, t);
});

test('api adapters: stream + usage for openai/anthropic/gemini', async () => {
  const m = await mock();
  for (const [prov, base] of [['deepseek', m.url], ['claude', m.url], ['gemini', m.url]]) {
    m.reset(); m.set('*', { answer: 'stream-ok-' + prov }); const seen = [];
    const r = await completeApi({ providerId: prov, key: 'k-' + prov, system: 's', messages: [{ role: 'user', content: 'hi' }], baseUrl: base, onToken: (t) => seen.push(t) });
    assert.equal(r.text, 'stream-ok-' + prov); assert.ok(seen.length > 1, 'streamed in pieces'); assert.ok(r.usage.in > 0 && r.usage.out > 0, JSON.stringify(r.usage));
  }
  assert.ok(m.hits.some((h) => h.url.startsWith('/v1/messages') && h.key === 'k-claude') && m.hits.some((h) => h.url.includes('gemini-flash-latest') && h.key === 'k-gemini'));
  m.srv.close();
});

test('api adapters: error classification', async () => {
  const m = await mock(); const call = () => completeApi({ providerId: 'deepseek', key: 'kk', messages: [{ role: 'user', content: 'x' }], baseUrl: m.url });
  m.set('*', { status: 401 }); await assert.rejects(call, (e) => e.kind === 'auth');
  m.set('*', { status: 429, headers: { 'retry-after': '30' } }); await assert.rejects(call, (e) => e.kind === 'limit' && e.resetAt > Date.now() + 25000);
  m.set('*', { status: 400, body: '{"error":"maximum context length exceeded"}' }); await assert.rejects(call, (e) => e.kind === 'context');
  m.set('*', { status: 400, body: '{"error":"blocked by content policy"}' }); await assert.rejects(call, (e) => e.kind === 'refused');
  m.set('*', { status: 503 }); await assert.rejects(call, (e) => e.kind === 'server');
  m.srv.close(); await assert.rejects(call, (e) => e.kind === 'network');
  await assert.rejects(() => completeApi({ providerId: 'deepseek', key: '', messages: [] }), (e) => e.kind === 'auth');
});

test('pool: add/dup/limit of 100/bulk import/secrets never leak', async () => {
  const { pool, secrets } = await rig({ maxAccountsPerProvider: 100 });
  const a = await pool.add({ provider: 'deepseek', kind: 'api', key: 'sk-secret-key-0001', label: 'one' });
  assert.equal(JSON.stringify(pool.publicView(a)).includes('secret-key'), false); assert.equal(await pool.key(a.id), 'sk-secret-key-0001');
  await assert.rejects(() => pool.add({ provider: 'deepseek', kind: 'api', key: 'sk-secret-key-0001' }), /already saved/);
  const text = Array.from({ length: 120 }, (_, i) => 'acct' + i + ',sk-bulk-key-' + String(i).padStart(4, '0') + '-xxxxxxxx').join('\n');
  const r = await pool.addKeys('deepseek', text); assert.equal(pool.count('deepseek'), 100); assert.equal(r.added, 99); assert.ok(r.errors.some((e) => /Limit of 100/.test(e)));
  await assert.rejects(() => pool.add({ provider: 'mistral', kind: 'web' }), /no web login/);
  await pool.remove(a.id); assert.equal(await secrets.get('acct:' + a.id), undefined);
});

test('engine: success path, history, usage stats', async () => {
  const m = await mock(); const { pool, engine, store, events } = await rig();
  const a = await pool.add({ provider: 'deepseek', kind: 'api', key: 'sk-d1-aaaaaaaa', baseUrl: m.url, label: 'd1' });
  m.set('*', { answer: 'the answer' });
  const r = await engine.run({ prompt: 'write a debounce function', kind: 'auto' });
  assert.equal(r.text, 'the answer'); assert.equal(r.provider, 'deepseek'); assert.equal(r.kind, 'code');
  assert.ok(events.some((e) => e.type === 'progress') && events.some((e) => e.type === 'done'));
  const v = pool.publicView(pool.get(a.id)); assert.equal(v.stats.ok, 1); assert.ok(v.stats.tout > 0);
  const h = store.get('history', []); assert.equal(h.length, 1); assert.equal(h[0].provider, 'deepseek');
  assert.ok(JSON.parse(m.hits[0].body).messages[0].content.includes('SEARCH'), 'system prompt carries edit format');
  m.srv.close();
});

test('engine: limit on key 1 -> key 2; all limited -> next provider; refused -> next provider w/o penalty', async () => {
  const m = await mock(); const { pool, engine, events } = await rig();
  const d1 = await pool.add({ provider: 'deepseek', kind: 'api', key: 'k-d1-xxxxxxxx', baseUrl: m.url, label: 'd1' });
  const d2 = await pool.add({ provider: 'deepseek', kind: 'api', key: 'k-d2-xxxxxxxx', baseUrl: m.url, label: 'd2' });
  const c1 = await pool.add({ provider: 'claude', kind: 'api', key: 'k-c1-xxxxxxxx', baseUrl: m.url, label: 'c1' });
  m.set('Bearer k-d1-xxxxxxxx', { status: 429, body: '{"error":"quota, reset at 23:59"}' }); m.set('Bearer k-d2-xxxxxxxx', { answer: 'from d2' });
  let r = await engine.run({ prompt: 'write a function', provider: 'deepseek' });
  assert.equal(r.label, 'd2'); assert.equal(pool.status(pool.get(d1.id)), 'limited'); assert.ok(pool.get(d1.id).blockedUntil > Date.now());
  // d2 also limited -> falls to claude
  m.set('Bearer k-d2-xxxxxxxx', { status: 429 }); m.set('k-c1-xxxxxxxx', { answer: 'from claude' });
  r = await engine.run({ prompt: 'write a function', provider: 'deepseek' }); assert.equal(r.provider, 'claude'); assert.equal(r.text, 'from claude');
  // refused: provider-level skip, account not penalised
  pool.clearLimits(); m.reset(); m.set('Bearer k-d1-xxxxxxxx', { status: 400, body: 'blocked by content policy' }); m.set('Bearer k-d2-xxxxxxxx', { status: 400, body: 'blocked by content policy' }); m.set('k-c1-xxxxxxxx', { answer: 'claude ok' });
  r = await engine.run({ prompt: 'write a function', provider: 'deepseek' }); assert.equal(r.provider, 'claude');
  assert.equal(pool.status(pool.get(d1.id)), 'ready', 'refusal must not disable the account');
  assert.equal(events.filter((e) => e.type === 'fail' && e.kind === 'refused').length >= 1, true);
  m.srv.close();
});

test('engine: auth marks expired, exhaustion error carries next-ready time, cancel works', async () => {
  const m = await mock(); const { pool, engine } = await rig();
  const d = await pool.add({ provider: 'deepseek', kind: 'api', key: 'k-bad-xxxxxxxx', baseUrl: m.url }); m.set('*', { status: 401 });
  await assert.rejects(() => engine.run({ prompt: 'x', provider: 'deepseek', fallback: false }), (e) => e.kind === 'exhausted');
  assert.equal(pool.status(pool.get(d.id)), 'expired');
  // limited-only -> nextReadyAt set
  pool.unexpire(d.id); pool.limit(d.id, Date.now() + 3600e3, 'x');
  await assert.rejects(() => engine.run({ prompt: 'x', provider: 'deepseek', fallback: false }), (e) => e.kind === 'exhausted' && e.nextReadyAt > Date.now() && /ready in/.test(e.message));
  // cancel mid-flight
  pool.clearLimits(); m.set('*', { answer: 'slow' }); const slow = http.createServer((q, s) => { setTimeout(() => { s.writeHead(200); s.end(); }, 3000); });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r)); pool.update(d.id, { baseUrl: 'http://127.0.0.1:' + slow.address().port });
  const p = engine.run({ id: 'tc', prompt: 'x', provider: 'deepseek', fallback: false }); setTimeout(() => engine.cancel('tc'), 200);
  await assert.rejects(() => p, (e) => e.kind === 'cancelled'); slow.close(); m.srv.close();
});

test('engine: concurrency limit queues extra tasks', async () => {
  const m = await mock(); const { pool, engine, events } = await rig({ maxConcurrentTasks: 2 }); await pool.add({ provider: 'deepseek', kind: 'api', key: 'k-xxxxxxxxxx', baseUrl: m.url }); m.set('*', { answer: 'ok' });
  const rs = await Promise.all([1, 2, 3, 4].map((i) => engine.run({ prompt: 'write ' + i, provider: 'deepseek', fallback: false })));
  assert.equal(rs.length, 4); assert.ok(events.some((e) => e.type === 'queued')); m.srv.close();
});

test('bridge: auth, origin, host rules; job round trip with progress; limit error mapping; cancel', async () => {
  const { bridge } = await rig(); const port = await bridge.start(); const base = 'http://127.0.0.1:' + port;
  const call = (path, o = {}) => fetch(base + path, Object.assign({ headers: { authorization: 'Bearer tok123', 'content-type': 'application/json' } }, o, { headers: Object.assign({ authorization: 'Bearer tok123', 'content-type': 'application/json' }, o.headers || {}) }));
  assert.equal((await fetch(base + '/v1/ping')).status, 401); assert.equal((await call('/v1/ping', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await call('/v1/ping', { headers: { origin: 'https://evil.example' } })).status, 401, 'web page origin rejected');
  assert.equal((await call('/v1/ping', { headers: { origin: 'chrome-extension://abcdef' } })).status, 200);
  const rawStatus = await new Promise((res) => { const q = http.request({ host: '127.0.0.1', port, path: '/v1/ping', headers: { host: 'evil.example', authorization: 'Bearer tok123' } }, (r) => { r.resume(); res(r.statusCode); }); q.end(); });
  assert.equal(rawStatus, 401, 'rebinding host rejected');
  await call('/v1/hello', { method: 'POST', body: JSON.stringify({ name: 'chrome-bridge', version: '1' }) });
  // worker loop
  const worker = (async () => {
    const r = await call('/v1/poll?wait=5'); const { job } = await r.json(); assert.equal(job.provider, 'gemini'); assert.equal(job.sid, 's1');
    await call('/v1/jobs/' + job.id + '/progress', { method: 'POST', body: JSON.stringify({ text: 'par', step: 'typing' }) });
    await call('/v1/jobs/' + job.id + '/result', { method: 'POST', body: JSON.stringify({ ok: true, text: 'full answer' }) });
  })();
  const prog = []; const res = await bridge.ask({ provider: 'gemini', sid: 's1', prompt: 'p', onProgress: (p) => prog.push(p.text) }); await worker;
  assert.equal(res.text, 'full answer'); assert.deepEqual(prog, ['par']);
  // error mapping
  const w2 = (async () => { const { job } = await (await call('/v1/poll?wait=5')).json(); await call('/v1/jobs/' + job.id + '/result', { method: 'POST', body: JSON.stringify({ ok: false, error: { kind: 'limit', message: 'Usage limit reached', resetAt: Date.now() + 5000 } }) }); })();
  await assert.rejects(() => bridge.ask({ provider: 'claude', sid: 's2', prompt: 'p' }), (e) => e.kind === 'limit' && e.resetAt > Date.now()); await w2;
  // cancel: progress reply tells browser to stop
  const ctl = new AbortController(); let cancelSeen = null;
  const w3 = (async () => { const { job } = await (await call('/v1/poll?wait=5')).json(); await new Promise((r) => setTimeout(r, 400)); const pr = await (await call('/v1/jobs/' + job.id + '/progress', { method: 'POST', body: '{}' })).json(); cancelSeen = pr.cancel; })();
  const pa = bridge.ask({ provider: 'claude', sid: 's2', prompt: 'p', signal: ctl.signal }); setTimeout(() => ctl.abort(), 150); await assert.rejects(() => pa, (e) => e.kind === 'cancelled'); await w3; assert.equal(cancelSeen, true);
  bridge.stop();
});

test('bridge down: ask fails fast with kind bridge; engine skips web and uses API', async () => {
  const m = await mock(); const { pool, engine, bridge, events } = await rig(); await bridge.start();
  const w = await pool.add({ provider: 'deepseek', kind: 'web', sid: 'sess1' }); const k = await pool.add({ provider: 'deepseek', kind: 'api', key: 'k-api-xxxxxxxx', baseUrl: m.url }); m.set('*', { answer: 'via api' });
  const t0 = Date.now(); const r = await engine.run({ prompt: 'write a thing', provider: 'deepseek', fallback: false });
  assert.equal(r.via, 'api'); assert.ok(Date.now() - t0 < 8000); assert.ok(events.some((e) => e.type === 'fail' && e.kind === 'bridge'));
  assert.equal(pool.status(pool.get(w.id)), 'ready', 'bridge outage must not mark the web account expired'); bridge.stop(); m.srv.close();
});

test('web account through the bridge, then session sync + strategy + dailyCap', async () => {
  const { pool, engine, bridge } = await rig(); const port = await bridge.start(); const base = 'http://127.0.0.1:' + port; const H = { authorization: 'Bearer tok123', 'content-type': 'application/json' };
  await fetch(base + '/v1/sessions', { method: 'POST', headers: H, body: JSON.stringify({ sessions: [{ sid: 'sA', provider: 'claude', label: 'me@x.com', state: 'ok' }, { sid: 'sB', provider: 'claude', label: 'work', state: 'expired' }] }) });
  assert.equal(pool.syncWeb(bridge.sessions), 2); const list = pool.list({ provider: 'claude' }); assert.equal(pool.status(list.find((a) => a.sid === 'sB')), 'expired'); assert.equal(pool.syncWeb(bridge.sessions), 0, 'idempotent');
  (async () => { const { job } = await (await fetch(base + '/v1/poll?wait=5', { headers: H })).json(); assert.equal(job.sid, 'sA'); await fetch(base + '/v1/jobs/' + job.id + '/result', { method: 'POST', headers: H, body: JSON.stringify({ ok: true, text: 'web says hi' }) }); })();
  const r = await engine.run({ prompt: 'write x', provider: 'claude', fallback: false }); assert.equal(r.text, 'web says hi'); assert.equal(r.via, 'web');
  // dailyCap
  const a = pool.list({ provider: 'claude' }).find((x) => x.sid === 'sA'); pool.update(a.id, { dailyCap: 1 }); assert.equal(pool.status(pool.get(a.id)), 'capped');
  bridge.stop();
});

test('pool strategies: round-robin rotates, least picks least used, priority wins', async () => {
  const { pool, st } = await rig({ strategy: 'round' }); const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await pool.add({ provider: 'mistral', kind: 'api', key: 'k-m' + i + '-xxxxxxxx' })).id);
  const seq = []; for (let i = 0; i < 6; i++) { const c = pool.candidates('mistral')[0]; seq.push(ids.indexOf(c.id)); pool.begin(c.id); await new Promise((r) => setTimeout(r, 3)); }
  assert.deepEqual(seq, [0, 1, 2, 0, 1, 2]);
  pool.update(ids[2], { priority: 1 }); assert.equal(pool.candidates('mistral')[0].id, ids[2]);
  st.strategy = 'least'; pool.update(ids[2], { priority: 50 }); for (let i = 0; i < 3; i++) pool.begin(ids[0]); pool.begin(ids[1]); assert.equal(pool.candidates('mistral')[0].id, ids[2]);
});
