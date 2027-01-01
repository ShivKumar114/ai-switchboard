'use strict';
// Engine-level tests for v0.5: privacy filter, context fitting, overflow retry, Ollama, custom endpoints, audit.
const test = require('node:test'); const assert = require('node:assert/strict'); const http = require('http'); const fs = require('fs'); const os = require('os'); const path = require('path');
const S = '../vscode/src/';
const { Store, MemoryBackend, MemorySecrets } = require(S + 'store'); const { AccountPool } = require(S + 'pool'); const { Router } = require(S + 'router');
const { Engine } = require(S + 'engine'); const { Bridge } = require(S + 'bridge'); const { Audit } = require(S + 'audit'); const dlp = require(S + 'dlp');
const { registerCustom, clearCustom, PROVIDERS } = require(S + 'providers/catalog');

const SECRET = 'sk-proj-Zx9fQ2mL8vB7nR4tY6uP1wE3aS5dF0gH'; // fake-secret-fixture

// One server that speaks OpenAI SSE and Ollama NDJSON, records requests and lets a test script the replies.
function server() {
  const hits = []; const st = { script: [] };
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      let j = {}; try { j = JSON.parse(b); } catch (e) {} const rec = { url: req.url, headers: req.headers, body: b, json: j }; hits.push(rec);
      const step = st.script.length ? st.script.shift() : {};
      if (step.status) { res.writeHead(step.status, { 'content-type': 'application/json' }); return res.end(step.body || '{"error":"x"}'); }
      const text = typeof step.answer === 'function' ? step.answer(rec) : (step.answer || 'ok');
      if (req.url.startsWith('/api/chat')) { res.writeHead(200, { 'content-type': 'application/x-ndjson' }); res.write(JSON.stringify({ message: { content: text }, done: false }) + '\n'); res.end(JSON.stringify({ done: true, prompt_eval_count: 12, eval_count: 3, done_reason: 'stop' }) + '\n'); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const c of text.match(/[\s\S]{1,6}/g) || ['']) res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: c } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 9, completion_tokens: 3 } }) + '\n\n'); res.write('data: [DONE]\n\n'); res.end();
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, hits, st, url: 'http://127.0.0.1:' + srv.address().port, close: () => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(); } })));
}
// "Remote" hosts are rewritten onto the local test server, so the engine sees a non-loopback address.
const rewrite = (m) => (url, opts) => globalThis.fetch(String(url).replace(/^https?:\/\/[^/]+/, m.url), opts);

async function rig({ dlpCfg, fetchImpl, auditDir, trust } = {}) {
  clearCustom();
  const store = new Store(new MemoryBackend()); const secrets = new MemorySecrets(); const st = { maxAccountsPerProvider: 100, preferWeb: false, strategy: 'sticky', historyEnabled: true, historyMax: 50, timeoutSec: 20, maxConcurrentTasks: 2, contextBudget: 60000 };
  const pool = new AccountPool({ store, secrets, getSettings: () => st }); const router = new Router(store); const bridge = new Bridge({ port: 0, token: 'tok123' });
  const audit = auditDir ? new Audit({ dir: auditDir }) : null;
  const engine = new Engine({ store, pool, router, bridge, secrets, getSettings: () => st, getFetch: () => fetchImpl || globalThis.fetch, getDlp: () => dlp.sanitize(dlpCfg || {}, dlp.defaults()), audit, auditOptions: () => ({ enabled: true, includePaths: true }) });
  const events = []; engine.on('event', (e) => events.push(e));
  return { store, pool, router, engine, events, st, audit };
}
const REMOTE = 'https://api.example.com/v1';

test('redact: the secret never reaches a remote provider, and is restored in the answer', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'redact' }, fetchImpl: rewrite(m) });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-aaaaaaaaaa', baseUrl: REMOTE, label: 'd1' });
  m.st.script.push({ answer: (rec) => { const ph = (rec.body.match(/\[REDACTED_[A-Z0-9_]+\]/) || [''])[0]; return 'Move ' + ph + ' to an env file.'; } });
  const r = await R.engine.run({ prompt: 'why does this fail? OPENAI=' + SECRET, kind: 'chat', provider: 'deepseek', fallback: false });
  assert.ok(!m.hits[0].body.includes(SECRET), 'the real key must not be in the request');
  assert.match(m.hits[0].body, /\[REDACTED_/);
  assert.ok(r.text.includes(SECRET), 'placeholder is put back: ' + r.text);
  assert.ok(r.protected && r.protected.count >= 1);
  assert.ok(R.events.some((e) => e.type === 'dlp' && !e.blocked), 'a dlp event is emitted');
  m.close();
});

test('local models are not filtered when "exempt local" is on, and are when it is off', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'redact', exemptLocal: true } });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-bbbbbbbbbb', baseUrl: m.url + '/v1', label: 'local' });
  await R.engine.run({ prompt: 'OPENAI=' + SECRET, kind: 'chat', provider: 'deepseek', fallback: false });
  assert.ok(m.hits[0].body.includes(SECRET), 'loopback address: sent as written');
  const R2 = await rig({ dlpCfg: { mode: 'redact', exemptLocal: false } });
  await R2.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-cccccccccc', baseUrl: m.url + '/v1', label: 'local' });
  await R2.engine.run({ prompt: 'OPENAI=' + SECRET, kind: 'chat', provider: 'deepseek', fallback: false });
  assert.ok(!m.hits[1].body.includes(SECRET), 'exemption off: filtered even on loopback');
  m.close();
});

test('block: nothing is sent to the remote provider, the task falls through to a local one', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'block' }, fetchImpl: rewrite(m) });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-dddddddddd', baseUrl: REMOTE, label: 'remote' });
  await R.pool.add({ provider: 'ollama', kind: 'api', baseUrl: 'http://127.0.0.1:' + new URL(m.url).port, model: 'llama3', label: 'mine' });
  m.st.script.push({ answer: 'local answer' });
  const r = await R.engine.run({ prompt: 'fix it. OPENAI=' + SECRET, kind: 'chat', provider: 'deepseek', fallback: true });
  assert.equal(r.provider, 'ollama'); assert.equal(r.text, 'local answer');
  assert.equal(m.hits.length, 1, 'only the local model was called'); assert.ok(m.hits[0].url.startsWith('/api/chat'));
  const f = R.events.find((e) => e.type === 'fail' && e.kind === 'blocked'); assert.ok(f, 'a blocked failure is shown'); assert.match(f.message, /Nothing was sent/);
  assert.equal(R.pool.get(R.pool.list().find((a) => a.provider === 'deepseek').id).stats.fail || 0, 0, 'a block is not an account failure');
  m.close();
});

test('block with only a remote provider: clear error, nothing sent', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'block' }, fetchImpl: rewrite(m) });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-eeeeeeeeee', baseUrl: REMOTE, label: 'remote' });
  await assert.rejects(() => R.engine.run({ prompt: 'OPENAI=' + SECRET, kind: 'chat', provider: 'deepseek', fallback: false }));
  assert.equal(m.hits.length, 0); m.close();
});

test('context fitting: an account with a small window gets a trimmed request and the answer says so', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'off' } });
  const a = await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-ffffffffff', baseUrl: m.url + '/v1', label: 'small' }); R.pool.update(a.id, { ctx: 2048 });
  const big = 'x = 1\n'.repeat(6000);
  const r = await R.engine.run({ prompt: 'explain', kind: 'chat', provider: 'deepseek', fallback: false, context: { files: [{ path: 'big.py', content: big }, { path: 'open.py', content: big, open: true }], selection: null }, history: [{ role: 'user', content: 'old '.repeat(3000) }, { role: 'assistant', content: 'ans '.repeat(3000) }] });
  assert.ok(m.hits[0].body.length < 14000, 'request is small: ' + m.hits[0].body.length);
  assert.ok(m.hits[0].body.includes('explain'), 'the question survives');
  assert.ok(r.trimmed && /trim|shorten|left out|dropped/i.test(r.trimmed), 'trim note: ' + r.trimmed);
  assert.ok(R.events.some((e) => e.type === 'trim'));
  m.close();
});

test('no trimming when it already fits', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'off' } });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-gggggggggg', baseUrl: m.url + '/v1', label: 'big' });
  const r = await R.engine.run({ prompt: 'hello', kind: 'chat', provider: 'deepseek', fallback: false, context: { files: [{ path: 'a.py', content: 'print(1)\n' }], selection: null } });
  assert.equal(r.trimmed, ''); assert.ok(!R.events.some((e) => e.type === 'trim')); m.close();
});

test('too long: the same account is retried with less before giving up on the provider', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'off' } });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-hhhhhhhhhh', baseUrl: m.url + '/v1', label: 'd' });
  m.st.script.push({ status: 400, body: '{"error":{"message":"maximum context length is 1000 tokens"}}' }, { answer: 'fits now' });
  const big = 'y = 2\n'.repeat(9000);
  const r = await R.engine.run({ prompt: 'explain', kind: 'chat', provider: 'deepseek', fallback: false, context: { files: [{ path: 'big.py', content: big }], selection: null } });
  assert.equal(r.text, 'fits now'); assert.equal(m.hits.length, 2);
  assert.ok(m.hits[1].body.length < m.hits[0].body.length * 0.85, 'second request is smaller: ' + m.hits[0].body.length + ' -> ' + m.hits[1].body.length);
  assert.ok(R.events.some((e) => e.type === 'fail' && e.kind === 'context' && /less context/.test(e.action)));
  m.close();
});

test('too long every time: retries are bounded and the error is clear', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'off' } });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-iiiiiiiiii', baseUrl: m.url + '/v1', label: 'd' });
  for (let i = 0; i < 6; i++) m.st.script.push({ status: 400, body: '{"error":{"message":"maximum context length"}}' });
  await assert.rejects(() => R.engine.run({ prompt: 'explain ' + 'word '.repeat(2000), kind: 'chat', provider: 'deepseek', fallback: false }));
  assert.ok(m.hits.length <= 4, 'bounded: ' + m.hits.length); m.close();
});

test('Ollama through the engine: no key, native API, num_ctx sent', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'redact' } });
  const a = await R.pool.add({ provider: 'ollama', kind: 'api', baseUrl: 'http://127.0.0.1:' + new URL(m.url).port, model: 'qwen2.5-coder', label: 'ollama' }); R.pool.update(a.id, { ctx: 16384 });
  m.st.script.push({ answer: 'from ollama' });
  const r = await R.engine.run({ prompt: 'say hi. OPENAI=' + SECRET, kind: 'chat', provider: 'ollama', fallback: false });
  assert.equal(r.text, 'from ollama'); assert.equal(m.hits[0].json.model, 'qwen2.5-coder'); assert.equal(m.hits[0].json.options.num_ctx, 16384);
  assert.ok(!m.hits[0].headers.authorization, 'no auth header'); assert.ok(m.hits[0].body.includes(SECRET), 'local model: not filtered');
  m.close();
});

test('custom endpoint: header auth reaches the server, models resolve, listed as a provider', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'off' } });
  const def = registerCustom({ name: 'Azure box', baseUrl: m.url + '/v1', style: 'openai', models: 'gpt-x', auth: { type: 'header', name: 'api-key' } }, []);
  assert.ok(PROVIDERS[def.id], 'registered'); assert.match(def.id, /^x-/);
  await R.pool.add({ provider: def.id, kind: 'api', key: 'azure-key-123456', label: 'az' });
  const r = await R.engine.run({ prompt: 'hi', kind: 'chat', provider: def.id, fallback: false });
  assert.equal(r.provider, def.id); assert.equal(m.hits[0].headers['api-key'], 'azure-key-123456'); assert.ok(!m.hits[0].headers.authorization);
  assert.ok(R.router.routes().chat.includes(def.id), 'appears in routes without being added by hand');
  clearCustom(); m.close();
});

test('audit log: metadata only, never the prompt, answer or key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-audit-')); const m = await server(); const R = await rig({ dlpCfg: { mode: 'redact' }, fetchImpl: rewrite(m), auditDir: dir });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-jjjjjjjjjj-VERYSECRETKEY', baseUrl: REMOTE, label: 'd1' });
  m.st.script.push({ answer: 'SECRET ANSWER TEXT' });
  await R.engine.run({ prompt: 'PRIVATE QUESTION. OPENAI=' + SECRET, kind: 'chat', provider: 'deepseek', fallback: false, context: { files: [{ path: 'src/app.py', content: 'a=1' }], selection: null } });
  const raw = fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8'); const row = JSON.parse(raw.trim().split('\n').pop());
  assert.equal(row.provider, 'deepseek'); assert.equal(row.ok, true); assert.equal(row.host, 'api.example.com'); assert.deepEqual(row.files, ['src/app.py']); assert.ok(row.dlp && row.dlp.total >= 1);
  for (const bad of ['PRIVATE QUESTION', 'SECRET ANSWER', 'VERYSECRETKEY', SECRET]) assert.ok(!raw.includes(bad), 'audit must not contain: ' + bad);
  fs.rmSync(dir, { recursive: true, force: true }); m.close();
});

test('audit log: failures are recorded too, and a broken audit never breaks a task', async () => {
  const blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-blk-')), 'file'); fs.writeFileSync(blocker, 'x');   // a directory cannot be created under a file
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'off' }, auditDir: path.join(blocker, 'sub') });
  await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-kkkkkkkkkk', baseUrl: m.url + '/v1', label: 'd' });
  const r = await R.engine.run({ prompt: 'hi', kind: 'chat', provider: 'deepseek', fallback: false }); assert.equal(r.ok, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-audit2-')); const R2 = await rig({ dlpCfg: { mode: 'off' }, auditDir: dir });
  await R2.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-llllllllll', baseUrl: m.url + '/v1', label: 'd' }); m.st.script.push({ status: 401 });
  await assert.rejects(() => R2.engine.run({ prompt: 'hi', kind: 'chat', provider: 'deepseek', fallback: false }));
  const row = JSON.parse(fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8').trim().split('\n')[0]); assert.equal(row.ok, false); assert.equal(row.error, 'auth');
  fs.rmSync(dir, { recursive: true, force: true }); m.close();
});

test('local API (raw messages) goes through the same filter and fitting', async () => {
  const m = await server(); const R = await rig({ dlpCfg: { mode: 'redact', exemptLocal: false } });
  const a = await R.pool.add({ provider: 'deepseek', kind: 'api', key: 'k-mmmmmmmmmm', baseUrl: m.url + '/v1', label: 'd' }); R.pool.update(a.id, { ctx: 2048 });
  const msgs = []; for (let i = 0; i < 30; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: 'turn ' + i + ' ' + 'z'.repeat(600) }); msgs.push({ role: 'user', content: 'final question OPENAI=' + SECRET });
  const r = await R.engine.run({ raw: { system: 'be brief', messages: msgs }, prompt: 'raw', kind: 'chat', provider: 'deepseek', fallback: false });
  assert.equal(r.ok, true); assert.ok(!m.hits[0].body.includes(SECRET)); assert.ok(m.hits[0].json.messages.length < msgs.length, 'older turns dropped');
  assert.ok(m.hits[0].json.messages[m.hits[0].json.messages.length - 1].content.includes('final question'));
  m.close();
});
