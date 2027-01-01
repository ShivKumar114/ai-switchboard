'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const http = require('http'); const https = require('https'); const net = require('net'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const S = '../vscode/src/';
const N = require(S + 'net'); const cat = require(S + 'providers/catalog'); const { completeApi, listOllamaModels } = require(S + 'providers/api');
const { Store, MemoryBackend, MemorySecrets } = require(S + 'store'); const { AccountPool } = require(S + 'pool');

// closeAllConnections: tunnels and keep-alive sockets would otherwise keep the test process alive
const stop = (...srvs) => srvs.forEach((s) => { if (s.closeAllConnections) s.closeAllConnections(); s.close(); });
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const text = async (res) => { let t = ''; const rd = res.body.getReader(); const d = new TextDecoder(); for (;;) { const { done, value } = await rd.read(); if (done) break; t += d.decode(value, { stream: true }); } return t; };

test('NO_PROXY and loopback rules', () => {
  assert.ok(N.bypass('localhost', '')); assert.ok(N.bypass('127.0.0.1', '')); assert.ok(N.bypass('::1', ''));
  assert.ok(N.bypass('api.corp.com', 'corp.com')); assert.ok(N.bypass('api.corp.com', '.corp.com')); assert.ok(N.bypass('x.corp.com', '*.corp.com:8443'));
  assert.ok(!N.bypass('corp.com.evil.io', 'corp.com')); assert.ok(!N.bypass('api.openai.com', 'corp.com')); assert.ok(N.bypass('anything.io', '*'));
});
test('proxy address parsing and environment fallback', () => {
  assert.deepEqual(N.parseProxy('proxy.corp:8080'), { host: 'proxy.corp', port: 8080, auth: '' });
  assert.match(N.parseProxy('http://bob:p%40ss@p:3128').auth, /^Basic /);
  assert.throws(() => N.parseProxy('socks5://p:1080'), /Only http/); assert.throws(() => N.parseProxy('http://[bad'), /not valid/);
  assert.equal(N.resolve({}, { HTTPS_PROXY: 'http://e:1' }).proxy, 'http://e:1'); assert.equal(N.resolve({ proxy: 'http://mine:2' }, { HTTPS_PROXY: 'http://e:1' }).proxy, 'http://mine:2');
  assert.equal(N.resolve({}, {}).strictSSL, true); assert.equal(N.resolve({ strictSSL: false }, {}).strictSSL, false);
});
test('with nothing configured the platform fetch is used unchanged', () => {
  const f = () => 1; assert.equal(N.makeFetch({ proxy: '', caFile: '', strictSSL: true }, { fetch: f }), f);
});
test('plain http through a proxy: absolute-form request, credentials sent, loopback bypasses it', async () => {
  const seen = []; const origin = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }); r.end('from-origin ' + q.url); });
  const oport = await listen(origin);
  const proxy = http.createServer((q, r) => {
    seen.push({ url: q.url, auth: q.headers['proxy-authorization'], host: q.headers.host });
    const u = new URL(q.url); const up = http.request({ host: '127.0.0.1', port: oport, path: u.pathname + u.search, method: q.method, headers: { host: u.host } }, (ur) => { r.writeHead(ur.statusCode, ur.headers); ur.pipe(r); }); q.pipe(up);
  });
  const pport = await listen(proxy);
  try {
    const f = N.makeFetch({ proxy: 'http://u:pw@127.0.0.1:' + pport, noProxy: '' }, {});
    const res = await f('http://example.test:' + oport + '/hello?x=1'); assert.equal(res.status, 200); assert.equal(await res.text(), 'from-origin /hello?x=1');
    assert.equal(seen.length, 1); assert.equal(seen[0].url, 'http://example.test:' + oport + '/hello?x=1'); assert.equal(seen[0].auth, 'Basic ' + Buffer.from('u:pw').toString('base64'));
    const direct = await f('http://127.0.0.1:' + oport + '/d'); assert.equal(await direct.text(), 'from-origin /d'); assert.equal(seen.length, 1, 'loopback must not use the proxy');
    const ctl = new AbortController(); const p = f('http://example.test:' + oport + '/z', { signal: ctl.signal }); ctl.abort(); await assert.rejects(p, (e) => e.name === 'AbortError');
  } finally { stop(origin, proxy); }
});

// ---- HTTPS: a real TLS server with a throw-away certificate, reached through a CONNECT proxy ----
function makeCert(dir) {
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=example.test', '-addext', 'subjectAltName=DNS:example.test,IP:127.0.0.1'], { stdio: 'ignore' });
    return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')), caFile: path.join(dir, 'c.pem') };
  } catch (e) { return null; }
}
test('https through a CONNECT proxy with a private CA, strict TLS and its escape hatch', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbnet-')); const c = makeCert(dir); if (!c) return t.skip('openssl is not available');
  const origin = https.createServer({ key: c.key, cert: c.cert }, (q, r) => { r.writeHead(200); r.end('secure ' + q.url); }); const oport = await listen(origin);
  const tunnels = []; let refuse = false;
  const proxy = http.createServer((q, r) => { r.writeHead(500); r.end(); });
  proxy.on('connect', (q, sock, head) => {
    tunnels.push({ target: q.url, auth: q.headers['proxy-authorization'] });
    if (refuse) { sock.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
    const up = net.connect(oport, '127.0.0.1', () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.write(head); up.pipe(sock); sock.pipe(up); }); up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
  const pport = await listen(proxy);
  try {
    const url = 'https://example.test:' + oport + '/v1/x'; const px = 'http://127.0.0.1:' + pport;
    const ok = N.makeFetch({ proxy: px, caFile: c.caFile }, {}); const r1 = await ok(url); assert.equal(await r1.text(), 'secure /v1/x'); assert.equal(tunnels[0].target, 'example.test:' + oport);
    await assert.rejects(N.makeFetch({ proxy: px }, {})(url), /self.signed|certificate|unable to verify/i);             // strict TLS without the CA must fail
    assert.equal(await (await N.makeFetch({ proxy: px, strictSSL: false }, {})(url)).text(), 'secure /v1/x');       // explicit escape hatch
    assert.equal(await (await N.makeFetch({ caFile: c.caFile }, {})('https://127.0.0.1:' + oport + '/d')).text(), 'secure /d');   // CA without a proxy
    refuse = true; await assert.rejects(N.makeFetch({ proxy: px, caFile: c.caFile }, {})(url), /407|needs a user name/);
    await assert.rejects(N.makeFetch({ proxy: 'http://127.0.0.1:1', caFile: c.caFile }, {})(url), /Cannot reach the proxy/);
    assert.throws(() => N.makeFetch({ caFile: path.join(dir, 'nope.pem') }, {}), /file not found/);
  } finally { stop(origin, proxy); }
});

// ---- Ollama ----
function ollamaMock(opts = {}) {
  const seen = []; const srv = http.createServer((q, r) => {
    let b = ''; q.on('data', (x) => (b += x)); q.on('end', () => {
      seen.push({ url: q.url, auth: q.headers.authorization, body: b ? JSON.parse(b) : null });
      if (q.url === '/api/tags') { r.writeHead(200); return r.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b', size: 4e9, details: { parameter_size: '7B', family: 'qwen2' } }, { name: 'llama3.1:8b', size: 5e9, details: {} }] })); }
      if (q.url === '/api/show') { const m = JSON.parse(b).model; r.writeHead(200); return r.end(JSON.stringify({ model_info: m.startsWith('qwen') ? { 'qwen2.context_length': 32768 } : {} })); }
      if (opts.status) { r.writeHead(opts.status); return r.end(JSON.stringify({ error: opts.error || 'x' })); }
      r.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const c of (opts.answer || 'hello from ollama').match(/.{1,5}/g)) r.write(JSON.stringify({ message: { role: 'assistant', content: c }, done: false }) + '\n');
      r.end(JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: opts.promptTokens || 20, eval_count: 7 }) + '\n');
    });
  });
  return listen(srv).then((port) => ({ srv, seen, url: 'http://127.0.0.1:' + port }));
}
test('Ollama: streams, sends num_ctx, needs no key, reports usage', async () => {
  const o = await ollamaMock(); try {
    const toks = []; const r = await completeApi({ providerId: 'ollama', key: '', model: 'qwen2.5-coder:7b', system: 'sys', messages: [{ role: 'user', content: 'hi' }], baseUrl: o.url, numCtx: 4096, onToken: (t) => toks.push(t) });
    assert.equal(r.text, 'hello from ollama'); assert.deepEqual(r.usage, { in: 20, out: 7 }); assert.ok(toks.length > 1);
    const b = o.seen[0].body; assert.equal(b.options.num_ctx, 4096); assert.equal(b.messages[0].role, 'system'); assert.equal(b.stream, true); assert.equal(o.seen[0].auth, undefined);
    assert.equal(r.warning, '');
  } finally { stop(o.srv); }
});
test('Ollama: a gateway key is sent as a bearer token when one is saved', async () => {
  const o = await ollamaMock(); try { await completeApi({ providerId: 'ollama', key: 'gw-key', model: 'm', messages: [{ role: 'user', content: 'x' }], baseUrl: o.url }); assert.equal(o.seen[0].auth, 'Bearer gw-key'); } finally { stop(o.srv); }
});
test('Ollama: warns when the prompt filled the whole window (it cuts silently)', async () => {
  const o = await ollamaMock({ promptTokens: 4090 }); try { const r = await completeApi({ providerId: 'ollama', key: '', model: 'm', messages: [{ role: 'user', content: 'x' }], baseUrl: o.url, numCtx: 4096 }); assert.match(r.warning, /cut/); } finally { stop(o.srv); }
});
test('Ollama: clear errors for a missing model, a server that is not running, and an over-long input', async () => {
  const o = await ollamaMock({ status: 404, error: "model 'nope' not found, try pulling it first" });
  try { await assert.rejects(completeApi({ providerId: 'ollama', key: '', model: 'nope', messages: [{ role: 'user', content: 'x' }], baseUrl: o.url }), (e) => e.kind === 'other' && /ollama pull nope/.test(e.message)); } finally { stop(o.srv); }
  await assert.rejects(completeApi({ providerId: 'ollama', key: '', model: 'm', messages: [{ role: 'user', content: 'x' }], baseUrl: 'http://127.0.0.1:1' }), (e) => e.kind === 'network' && /ollama serve/.test(e.message));
  const big = await ollamaMock({ status: 400, error: 'input exceeds the context length' });
  try { await assert.rejects(completeApi({ providerId: 'ollama', key: '', model: 'm', messages: [{ role: 'user', content: 'x' }], baseUrl: big.url }), (e) => e.kind === 'context'); } finally { stop(big.srv); }
  await assert.rejects(completeApi({ providerId: 'ollama', key: '', model: '', messages: [{ role: 'user', content: 'x' }], baseUrl: 'http://127.0.0.1:1' }), /Choose a model/);
});
test('Ollama: detect installed models and their maximum context', async () => {
  const o = await ollamaMock(); try {
    const list = await listOllamaModels({ baseUrl: o.url }); assert.deepEqual(list.map((m) => m.name), ['llama3.1:8b', 'qwen2.5-coder:7b']);
    assert.equal(list.find((m) => m.name.startsWith('qwen')).ctxMax, 32768); assert.equal(list.find((m) => m.name.startsWith('llama')).ctxMax, undefined);
  } finally { stop(o.srv); }
  await assert.rejects(listOllamaModels({ baseUrl: 'http://127.0.0.1:1' }), /not reachable/);
});
test('Ollama accounts: no key needed, duplicates by address and model are refused, context size is editable', async () => {
  const store = new Store(new MemoryBackend()); const pool = new AccountPool({ store, secrets: new MemorySecrets(), getSettings: () => ({ maxAccountsPerProvider: 100 }) });
  const a = await pool.add({ provider: 'ollama', kind: 'api', model: 'qwen2.5-coder:7b' }); assert.equal(a.keyless, true); assert.equal(await pool.key(a.id), '');
  await assert.rejects(pool.add({ provider: 'ollama', kind: 'api', model: 'qwen2.5-coder:7b' }), /already saved/);
  await pool.add({ provider: 'ollama', kind: 'api', model: 'qwen2.5-coder:7b', baseUrl: 'http://gpu-box:11434' });       // same model on another machine is fine
  pool.update(a.id, { ctx: 16384 }); assert.equal(pool.get(a.id).ctx, 16384); pool.update(a.id, { ctx: 10 }); assert.equal(pool.get(a.id).ctx, 0);
  assert.equal(pool.publicView(pool.get(a.id)).keyless, true);
  await assert.rejects(pool.add({ provider: 'deepseek', kind: 'api', key: '' }), /empty/);
});

// ---- custom endpoints ----
test('custom endpoints: Azure-style header auth, query string kept, no Authorization header', async () => {
  const seen = []; const srv = http.createServer((q, r) => { let b = ''; q.on('data', (x) => (b += x)); q.on('end', () => { seen.push({ url: q.url, h: q.headers }); r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'az ok' } }] }) + '\n\ndata: [DONE]\n\n'); r.end(); }); });
  const port = await listen(srv); cat.clearCustom();
  try {
    const v = cat.registerCustom({ name: 'Azure GPT', style: 'openai', baseUrl: 'http://127.0.0.1:' + port + '/openai/deployments/d1/chat/completions?api-version=2024-02-01', auth: { type: 'header', name: 'api-key' }, models: 'd1', headers: { 'x-team': 'core' } });
    const r = await completeApi({ providerId: v.id, key: 'AZKEY', model: 'd1', messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.text, 'az ok'); assert.equal(seen[0].url, '/openai/deployments/d1/chat/completions?api-version=2024-02-01'); assert.equal(seen[0].h['api-key'], 'AZKEY'); assert.equal(seen[0].h.authorization, undefined); assert.equal(seen[0].h['x-team'], 'core');
    const g = cat.registerCustom({ name: 'Open gateway', style: 'openai', baseUrl: 'http://127.0.0.1:' + port, auth: { type: 'none' } });
    assert.equal(g.keyless, true); await completeApi({ providerId: g.id, key: '', model: 'm', messages: [{ role: 'user', content: 'x' }] }); assert.equal(seen[1].h.authorization, undefined); assert.equal(seen[1].url, '/v1/chat/completions');
  } finally { stop(srv); cat.clearCustom(); }
});
test('custom endpoints: validation, limits and cleanup', () => {
  cat.clearCustom();
  assert.throws(() => cat.registerCustom({ name: '', baseUrl: 'http://h' }), /name/); assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'nope' }), /not valid/);
  assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'ftp://h' }), /http/); assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'https://u:p@h' }), /user name/);
  assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'http://h', headers: { Host: 'evil' } }), /not allowed/); assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'http://h', headers: { 'x-a': 'v\r\nInjected: 1' } }), /invalid value/);
  assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'http://h', style: 'gemini' }), /Style/); assert.throws(() => cat.registerCustom({ name: 'a', baseUrl: 'http://h', auth: { type: 'header', name: 'bad name' } }), /header name/);
  const a = cat.registerCustom({ name: 'Same', baseUrl: 'http://h' }); const b = cat.registerCustom({ name: 'Same', baseUrl: 'http://h2' }, [a]); assert.notEqual(a.id, b.id);
  assert.ok(cat.isCustom(a.id) && !cat.isCustom('deepseek')); assert.ok(cat.PROVIDERS[a.id].custom);
  assert.ok(cat.unregisterCustom(a.id)); assert.equal(cat.PROVIDERS[a.id], undefined); assert.equal(cat.unregisterCustom('deepseek'), false);
  cat.clearCustom(); assert.ok(!Object.keys(cat.PROVIDERS).some((k) => k.startsWith('x-')));
});
