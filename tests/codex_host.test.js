'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path');
const makeVscode = require('./fakevscode'); const { createHost } = require('../vscode/src/host'); const { CodexManager } = require('../vscode/src/codex');
const FAKE = path.join(__dirname, 'fx', 'fakecodex.js');

async function rig(plan = {}, bin = FAKE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxh-')); const store = path.join(dir, 'storage'); fs.mkdirSync(store);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  const setPlan = (p) => fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(p)); const getPlan = () => JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
  const vscode = makeVscode(dir); vscode.__cfg['bridge.port'] = 0;
  const gs = new Map(); const sec = new Map();
  const ctx = { subscriptions: [], globalStorageUri: { fsPath: store }, globalState: { get: (k, d) => (gs.has(k) ? JSON.parse(JSON.stringify(gs.get(k))) : d), update: async (k, v) => { gs.set(k, JSON.parse(JSON.stringify(v))); } }, secrets: { get: async (k) => sec.get(k), store: async (k, v) => { sec.set(k, v); }, delete: async (k) => { sec.delete(k); } } };
  const codex = new CodexManager({ baseDir: store, getBin: () => bin, env: Object.assign({}, process.env, { FAKE_CODEX_DIR: dir }) });
  const host = createHost(vscode, ctx, { codex }); const out = []; host.attach({ webview: { postMessage: (x) => out.push(x), onDidReceiveMessage: () => {} } }); await host.start();
  const toasts = () => out.filter((x) => x.t === 'toast').map((x) => x.kind + ': ' + x.text);
  const state = () => host.fullState();
  const queue = (...emails) => setPlan(Object.assign(getPlan(), { logins: (getPlan().logins || []).concat(emails) }));
  return { dir, store, host, vscode, codex, out, toasts, state, queue, setPlan, getPlan, calls: () => { try { return fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } }, async done() { await host.dispose(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const cx = (R) => R.state().accounts.filter((a) => a.provider === 'codex');

test('host: detect, sign in two accounts, duplicates are refused, state shows emails and plans', async () => {
  const R = await rig({ version: '2.0.1' });
  try {
    await R.host.refreshCodex(true); let st = R.state().codex; assert.deepEqual([st.installed, st.version, st.checked], [true, '2.0.1', true]); assert.ok(st.guide.steps.length);
    R.queue('alice@example.com|pro|a1', 'bob@example.com|plus|b1', 'alice@example.com|pro|a1');
    await R.host.onMessage({ t: 'codex.login', label: 'Work' }); await R.host.onMessage({ t: 'codex.login', label: '' });
    let a = cx(R); assert.equal(a.length, 2); assert.deepEqual(a.map((x) => [x.label, x.identity, x.plan, x.kind, x.status]), [['Work', 'alice@example.com', 'pro', 'cli', 'ready'], ['bob@example.com', 'bob@example.com', 'plus', 'cli', 'ready']]);
    await R.host.onMessage({ t: 'codex.login', label: 'again' }); assert.equal(cx(R).length, 2, 'same email and workspace is not added twice'); assert.ok(R.toasts().some((t) => /already saved as "Work"/.test(t)));
    assert.equal(fs.readdirSync(path.join(R.store, 'codex-homes')).length, 2, 'the refused login left no folder behind');
    const json = JSON.stringify(R.state()); assert.ok(!/SECRET/.test(json), 'no token in state'); assert.ok(!/SECRET|refresh/i.test(R.host.diagnostics()), 'no token in diagnostics');
    assert.equal(R.state().providers.codex.cli, true); assert.equal(R.state().providers.codex.summary.ready, 2); assert.equal(R.state().codex.order.length, 2);
    assert.deepEqual(R.codex.loginState().active, false);
  } finally { await R.done(); }
});

test('host: a failed or cancelled sign-in adds nothing and removes its folder', async () => {
  const R = await rig({ logins: [] });
  try {
    await R.host.refreshCodex(true); await R.host.onMessage({ t: 'codex.login' });       // fake reports port 1455 busy
    assert.equal(cx(R).length, 0); assert.ok(R.toasts().some((t) => /^error: .*1455/.test(t)), R.toasts().join('|')); assert.equal(fs.existsSync(path.join(R.store, 'codex-homes')) ? fs.readdirSync(path.join(R.store, 'codex-homes')).length : 0, 0);
    R.queue('__hang__'); const p = R.host.onMessage({ t: 'codex.login' }); await new Promise((r) => setTimeout(r, 500)); assert.equal(R.state().codex.login.active, true); assert.match(R.state().codex.login.url, /auth\.openai\.com/);
    await R.host.onMessage({ t: 'codex.login' }); assert.ok(R.toasts().some((t) => /already open/.test(t)), 'a second login is refused while one is open');
    await R.host.onMessage({ t: 'codex.cancel' }); await p; assert.equal(R.state().codex.login.active, false); assert.equal(cx(R).length, 0);
  } finally { await R.done(); }
});

test('host: limit tracking, re-login, wrong-account re-login is refused, remove deletes the folder', async () => {
  const R = await rig({});
  try {
    await R.host.refreshCodex(true); R.queue('alice@example.com|pro|a1', 'bob@example.com|plus|b1');
    await R.host.onMessage({ t: 'codex.login' }); await R.host.onMessage({ t: 'codex.login' }); const [A, B] = cx(R);
    R.setPlan(Object.assign(R.getPlan(), { accounts: { 'alice@example.com': { mode: 'limit', msg: "You've hit your usage limit. Try again in 3 hours." }, 'bob@example.com': { mode: 'ok', text: 'bob answers' } } }));
    const r = await R.host.engine.run({ prompt: 'hello', kind: 'code', provider: 'codex', via: 'any', context: null }); assert.equal(r.text, 'bob answers');
    const a = cx(R).find((x) => x.id === A.id); assert.equal(a.status, 'limited'); assert.ok(a.limitHitAt > 0); assert.ok(Math.abs(a.blockedUntil - (Date.now() + 3 * 3600e3)) < 8000);
    assert.equal(R.state().codex.order.length, 1, 'the limited login drops out of the fallback order');
    // login expires -> sign in again as the SAME account works, as another account is refused
    R.setPlan(Object.assign(R.getPlan(), { accounts: { 'bob@example.com': { mode: 'expired' } } })); await assert.rejects(R.host.engine.run({ prompt: 'x', kind: 'code', provider: 'codex', via: 'any', context: null, fallback: false }), /./);
    assert.equal(cx(R).find((x) => x.id === B.id).status, 'expired');
    R.queue('mallory@example.com|plus|m1'); await R.host.onMessage({ t: 'codex.relogin', id: B.id }); assert.ok(R.toasts().some((t) => /signed in as mallory@example\.com/.test(t)), R.toasts().join('|')); assert.equal(cx(R).find((x) => x.id === B.id).status, 'expired');
    R.setPlan(Object.assign(R.getPlan(), { accounts: { 'bob@example.com': { mode: 'ok' } } })); R.queue('bob@example.com|plus|b1'); await R.host.onMessage({ t: 'codex.relogin', id: B.id });
    assert.equal(cx(R).find((x) => x.id === B.id).status, 'ready'); assert.equal(cx(R).length, 2);
    const home = R.codex.homeFor(A.id); assert.ok(fs.existsSync(home)); await R.host.onMessage({ t: 'acct.remove', id: A.id }); assert.equal(fs.existsSync(home), false, 'removing an account deletes its saved login'); assert.equal(cx(R).length, 1);
  } finally { await R.done(); }
});

test('host: missing Codex shows the install guide, never starts anything, and the router moves on', async () => {
  const R = await rig({}, '/nonexistent/codex');
  try {
    await R.host.refreshCodex(true); const st = R.state().codex; assert.equal(st.installed, false); assert.equal(st.checked, true); assert.match(st.error, /not found/i); assert.ok(st.guide.steps.some((s) => s.cmd));
    await R.host.onMessage({ t: 'codex.login' }); assert.equal(cx(R).length, 0); assert.ok(R.toasts().some((t) => /^error: .*not installed/i.test(t)));
    await R.host.onMessage({ t: 'codex.copy', index: 0 }); assert.ok(R.vscode.__calls.length >= 0);
    assert.equal(R.calls().length, 0, 'no process was started');
  } finally { await R.done(); }
});

test('host: logins that lost their folder are flagged on start-up, and the status bar counts only usable ones', async () => {
  const R = await rig({});
  try {
    await R.host.refreshCodex(true); R.queue('alice@example.com'); await R.host.onMessage({ t: 'codex.login' }); const A = cx(R)[0]; assert.equal(A.status, 'ready');
    fs.rmSync(R.codex.homeFor(A.id), { recursive: true, force: true }); await R.host.refreshCodex(true); assert.equal(cx(R)[0].status, 'expired'); assert.match(cx(R)[0].health.note, /no saved Codex login/);
    await new Promise((r) => setTimeout(r, 300)); assert.match(R.vscode.__status.text, /Switchboard 0/);
  } finally { await R.done(); }
});
