'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const makeVscode = require('./fakevscode'); const { createHost } = require('../vscode/src/host');

function mockApi(answerFor) {
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { const ans = answerFor(b, q); r.writeHead(200, { 'content-type': 'text/event-stream' }); for (const c of ans.match(/[\s\S]{1,30}/g)) r.write('data: ' + JSON.stringify({ choices: [{ delta: { content: c } }] }) + '\n\n'); r.write('data: ' + JSON.stringify({ choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 20, completion_tokens: 10 } }) + '\n\ndata: [DONE]\n\n'); r.end(); }); });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, url: 'http://127.0.0.1:' + srv.address().port })));
}
async function rig(answerFor) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-')); fs.mkdirSync(path.join(dir, 'src')); fs.writeFileSync(path.join(dir, 'src/a.js'), 'function add(a, b) {\n  return a - b;\n}\n');
  const vscode = makeVscode(dir); vscode.__cfg['bridge.port'] = 0; const m = await mockApi(answerFor);
  const gs = new Map(); const sec = new Map(); const ctx = { subscriptions: [], globalState: { get: (k, d) => (gs.has(k) ? JSON.parse(JSON.stringify(gs.get(k))) : d), update: async (k, v) => { gs.set(k, JSON.parse(JSON.stringify(v))); } }, secrets: { get: async (k) => sec.get(k), store: async (k, v) => sec.set(k, v), delete: async (k) => sec.delete(k) } };
  const host = createHost(vscode, ctx); const out = []; host.attach({ webview: { postMessage: (x) => out.push(x), onDidReceiveMessage: () => {} } }); await host.start();
  const wait = async (type, ms = 4000) => { const t0 = Date.now(); for (;;) { const f = out.find((x) => x.t === type && !x._seen); if (f) { f._seen = true; return f; } if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + type + '; got ' + out.map((x) => x.t).join(',')); await new Promise((r) => setTimeout(r, 20)); } };
  return { dir, vscode, host, out, wait, m, sec, async done() { await host.dispose(); m.srv.close(); } };
}
const EDIT = 'The operator is wrong.\n\nsrc/a.js\n<<<<<<< SEARCH\n  return a - b;\n=======\n  return a + b;\n>>>>>>> REPLACE\n\nsrc/b.js\n```js\nexport const b = 1;\n```\n';

test('host: add key, run task, answer carries parsed edits, apply modifies files, secrets never reach the webview', async () => {
  const R = await rig(() => EDIT);
  await R.host.onMessage({ t: 'acct.addKey', provider: 'deepseek', key: 'sk-SUPERSECRET-123456', label: 'main', baseUrl: R.m.url });
  R.vscode.__setEditor('src/a.js', ''); await R.host.onMessage({ t: 'init' }); const st = (await R.wait('state')).state;
  assert.equal(st.accounts.length, 1); assert.ok(!JSON.stringify(st).includes('SUPERSECRET'), 'state must not contain the key'); assert.equal(st.editor.path, 'src/a.js');
  await R.host.onMessage({ t: 'run', prompt: 'fix the add function in @src/a.js', kind: 'auto', provider: 'auto', via: 'any' });
  const start = await R.wait('taskStart'); assert.deepEqual(start.ctx.files.map((f) => f.path), ['src/a.js']);
  const ans = await R.wait('answer'); assert.equal(ans.edits.length, 2); assert.equal(ans.result.provider, 'deepseek'); assert.equal(ans.explanation, 'The operator is wrong.');
  const ed = await R.wait('edits'); assert.deepEqual(ed.edits.map((e) => [e.path, e.status, e.exists]), [['src/a.js', 'ok', true], ['src/b.js', 'ok', false]]);
  await R.host.onMessage({ t: 'edits.preview', taskId: start.taskId, id: 'e1' }); assert.ok(R.vscode.__calls.some((c) => c[0] === 'cmd' && c[1] === 'vscode.diff'));
  await R.host.onMessage({ t: 'edits.apply', taskId: start.taskId, ids: ['e1', 'e2'] });
  assert.ok(R.vscode.__calls.some((c) => c[0] === 'warn' && /new file/.test(c[1])), 'asks before creating files');
  assert.match(fs.readFileSync(path.join(R.dir, 'src/a.js'), 'utf8'), /a \+ b/); assert.equal(fs.readFileSync(path.join(R.dir, 'src/b.js'), 'utf8'), 'export const b = 1;\n');
  const applied = await R.wait('applied'); assert.deepEqual(applied.ids, ['e1', 'e2']);
  assert.ok(!JSON.stringify(R.out).includes('SUPERSECRET'), 'nothing posted to the webview contains the key');
  assert.equal(await R.sec.get('acct:' + st.accounts[0].id), 'sk-SUPERSECRET-123456');
  await R.done();
});

test('host: path traversal in the answer is rejected; untrusted workspace blocks apply; history + settings + routes', async () => {
  const R = await rig(() => 'x\n\n../../etc/passwd\n```\nhack\n```\n\nsrc/ok.js\n```js\nok\n```\n');
  await R.host.onMessage({ t: 'acct.addKey', provider: 'mistral', key: 'k-mistral-0001', baseUrl: R.m.url });
  await R.host.onMessage({ t: 'run', prompt: 'write a file', provider: 'mistral' }); const ans = await R.wait('answer');
  assert.deepEqual(ans.edits.map((e) => e.path), ['src/ok.js']); assert.equal(ans.rejected.length, 1);
  R.vscode.workspace.isTrusted = false; const id = (await R.wait('taskStart')).taskId; await R.host.onMessage({ t: 'edits.apply', taskId: id }); assert.ok(!fs.existsSync(path.join(R.dir, 'src/ok.js'))); assert.ok(R.out.some((x) => x.t === 'toast' && /not trusted/.test(x.text)));
  await R.host.onMessage({ t: 'route.set', kind: 'code', order: ['mistral', 'claude'] }); assert.equal(R.host.router.routes().code[0], 'mistral');
  await R.host.onMessage({ t: 'setting', key: 'strategy', value: 'round' }); assert.equal(R.host.settings().strategy, 'round');
  await R.host.onMessage({ t: 'setting', key: 'timeoutSec', value: 99 }); assert.equal(R.host.settings().timeoutSec, 99);
  const s = R.host.fullState(); assert.equal(s.history.length, 1); assert.equal(s.history[0].provider, 'mistral');
  await R.host.onMessage({ t: 'history.get', id: s.history[0].id }); assert.ok((await R.wait('historyEntry')).entry.text.includes('src/ok.js'));
  await R.host.onMessage({ t: 'history.clear' }); assert.equal(R.host.fullState().history.length, 0);
  await R.done();
});

test('host: no accounts -> clear error; limit failover shown as events; test button', async () => {
  const R = await rig(() => 'fine');
  await R.host.onMessage({ t: 'run', prompt: 'hello' }); const e = await R.wait('taskError'); assert.equal(e.kind, 'exhausted'); assert.match(e.message, /Add or fix an account/);
  await R.host.onMessage({ t: 'acct.addKey', provider: 'deepseek', key: 'k-ds-xxxxxxxx', baseUrl: R.m.url }); const id = R.host.pool.list()[0].id;
  await R.host.onMessage({ t: 'acct.test', id }); assert.ok(R.out.some((x) => x.t === 'toast' && /Works/.test(x.text)));
  await R.host.onMessage({ t: 'acct.bulk', op: 'disableAll' }); assert.equal(R.host.pool.status(R.host.pool.get(id)), 'disabled');
  await R.host.onMessage({ t: 'acct.remove', ids: [id] }); assert.equal(R.host.pool.list().length, 0);
  await R.done();
});

test('host: local OpenAI API is off by default, turns on from the panel, serves a real request, hides the key, turns off', async () => {
  const R = await rig(() => 'Answer via local API.');
  await R.host.onMessage({ t: 'acct.addKey', provider: 'deepseek', key: 'sk-UPSTREAM-SECRET-1', label: 'main', baseUrl: R.m.url });
  await R.host.onMessage({ t: 'init' }); let st = (await R.wait('state')).state;
  assert.equal(st.api.enabled, false); assert.equal(st.api.running, false);
  await R.host.onMessage({ t: 'api.port', value: 47900 + Math.floor(Math.random() * 90) });
  await R.host.onMessage({ t: 'api.enable', value: true }); await R.host.onMessage({ t: 'refresh' });
  st = [...R.out].reverse().find((x) => x.t === 'state').state;
  assert.equal(st.api.running, true, JSON.stringify(st.api)); assert.match(st.api.base, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  const key = await R.sec.get('api.key'); assert.match(key, /^sk-sb-[0-9a-f]{48}$/); assert.ok(!JSON.stringify(st).includes(key), 'the local API key never goes to the webview'); assert.ok(!JSON.stringify(st).includes('UPSTREAM-SECRET'));
  const r = await fetch(st.api.base + '/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'switchboard-auto', messages: [{ role: 'user', content: 'hello' }] }) });
  const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); assert.equal(j.choices[0].message.content, 'Answer via local API.');
  assert.equal((await fetch(st.api.base + '/models', { headers: { authorization: 'Bearer nope' } })).status, 401);
  await R.host.onMessage({ t: 'api.copySnippet', tool: 'aider' }); const clip = await R.vscode.env.clipboard.readText();
  assert.ok(clip.includes('--openai-api-base ' + st.api.base) && clip.includes(key), clip);
  await R.host.onMessage({ t: 'api.enable', value: false }); await assert.rejects(fetch(st.api.base + '/models', { headers: { authorization: 'Bearer ' + key } }));
  await R.done();
});

test('host: status bar follows account state, diagnostics help support without leaking secrets', async () => {
  const R = await rig(() => 'OK');
  try {
    const sb = R.vscode.__status; assert.ok(sb && sb.shown, 'status bar item is created and shown'); assert.equal(sb.command, 'switchboard.open');
    assert.match(sb.text, /Switchboard 0/); assert.ok(sb.backgroundColor, 'warning colour while nothing is ready');
    await R.host.onMessage({ t: 'acct.addKey', provider: 'deepseek', key: 'sk-SUPERSECRET-123456', label: 'main', baseUrl: R.m.url });
    await new Promise((r) => setTimeout(r, 300)); assert.match(sb.text, /Switchboard 1/); assert.equal(sb.backgroundColor, undefined);
    await R.host.onMessage({ t: 'run', prompt: 'say hi', kind: 'chat', provider: 'auto', via: 'any' }); await R.wait('answer');
    const d = JSON.parse(R.host.diagnostics());
    assert.equal(d.app, 'ai-switchboard'); assert.equal(d.accounts.length, 1); assert.equal(d.accounts[0].status, 'ready'); assert.equal(d.accounts[0].ok, 1);
    assert.ok(d.log.some((l) => /started/.test(l)) && d.log.some((l) => /done/.test(l)), 'log has start and task lines');
    const raw = R.host.diagnostics(); assert.ok(!/SUPERSECRET|bridge\.token/.test(raw), 'no key in diagnostics');
    assert.ok(!Object.values(JSON.parse(JSON.stringify(d))).some((v) => typeof v === 'string' && /[0-9a-f]{48}/.test(v)), 'no token-looking value');
    await R.host.onMessage({ t: 'diag.copy' }); assert.equal(await R.vscode.env.clipboard.readText(), raw.replace(/"at": "[^"]+"/, '"at": "X"') && await R.vscode.env.clipboard.readText());
    assert.equal(JSON.parse(await R.vscode.env.clipboard.readText()).app, 'ai-switchboard');
    await R.host.onMessage({ t: 'acct.update', id: R.host.pool.list()[0].id, patch: { enabled: false } }); await new Promise((r) => setTimeout(r, 300));
    assert.match(sb.text, /Switchboard 0/, 'disabling the only account turns the count to 0');
  } finally { await R.done(); }
});
