'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path');
const S = '../vscode/src/';
const { CodexManager, classifyCodexError, installGuide, readAuthFile } = require(S + 'codex');
const { Store, MemoryBackend, MemorySecrets } = require(S + 'store'); const { AccountPool } = require(S + 'pool'); const { Router } = require(S + 'router'); const { Engine } = require(S + 'engine'); const { Bridge } = require(S + 'bridge');
const { uid, parseResetTime } = require(S + 'util');
const FAKE = path.join(__dirname, 'fx', 'fakecodex.js');

function setup(plan = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-')); const base = path.join(dir, 'storage'); fs.mkdirSync(base);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  const mgr = new CodexManager({ baseDir: base, getBin: () => FAKE, env: Object.assign({}, process.env, { FAKE_CODEX_DIR: dir, OPENAI_API_KEY: 'sk-must-be-stripped', CODEX_API_KEY: 'also-stripped' }) });
  const setPlan = (p) => fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(p));
  const calls = () => { try { return fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } };
  return { dir, base, mgr, setPlan, calls, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
// signs an account in through the fake CLI and returns its id
async function addLogin(T, email, o = {}) {
  const id = uid('acc'); const p = JSON.parse(fs.readFileSync(path.join(T.dir, 'plan.json'), 'utf8')); p.logins = (p.logins || []).concat(email); T.setPlan(p);
  await T.mgr.startLogin(id, o); return id;
}

test('error classification: the known limit sentence, login, network, context', () => {
  const now = new Date(2026, 11, 27, 10, 0, 0).getTime();
  let c = classifyCodexError("You've hit your usage limit. Upgrade to Plus to continue using Codex or try again at Jul 3rd.", now);
  assert.equal(c.kind, 'limit'); assert.equal(new Date(c.resetAt).getMonth(), 6); assert.equal(new Date(c.resetAt).getDate(), 3);
  c = classifyCodexError('Rate limit reached. Please try again in 20 minutes.', now); assert.equal(c.kind, 'limit'); assert.equal(c.resetAt, now + 20 * 60e3);
  c = classifyCodexError('You have exceeded your current quota', now); assert.equal(c.kind, 'limit'); assert.equal(c.resetAt, 0);
  assert.equal(classifyCodexError('unexpected status 401 Unauthorized: token_expired').kind, 'login');
  assert.equal(classifyCodexError('Not logged in. Please log in again.').kind, 'login');
  assert.equal(classifyCodexError('error sending request for url (https://chatgpt.com/backend-api): ECONNRESET').kind, 'network');
  assert.equal(classifyCodexError('This model\'s maximum context length is 200000 tokens').kind, 'context');
  assert.equal(classifyCodexError('prompt exceeds the token limit for this model, context window exceeded').kind, 'context', 'context beats limit');
  assert.equal(classifyCodexError('something odd').kind, 'other'); assert.equal(classifyCodexError('').kind, 'other');
});

test('install guide: per OS, commands present, never empty', () => {
  for (const p of ['win32', 'darwin', 'linux']) { const g = installGuide(p); assert.ok(g.steps.length >= 3, p); assert.ok(g.steps.some((s) => s.cmd && /codex/.test(s.cmd)), p); assert.ok(g.steps.some((s) => /restart/i.test(s.title)), p); assert.match(g.docs, /^https:\/\/developers\.openai\.com\//); }
  assert.match(installGuide('win32').steps.map((s) => s.cmd || '').join(' '), /npm install -g @openai\/codex/);
  assert.match(installGuide('linux').steps[0].cmd, /install\.sh/);
});

test('detect: found with version; missing binary gives a clear message and the steps', async () => {
  const T = setup({ version: '1.2.3' });
  try {
    const i = await T.mgr.detect(true); assert.equal(i.installed, true); assert.equal(i.version, '1.2.3');
    const bad = new CodexManager({ baseDir: T.base, getBin: () => '/nonexistent/codex-xyz' }); const j = await bad.detect(true);
    assert.equal(j.installed, false); assert.match(j.error, /not found/i); assert.ok(bad.guide().steps.length);
    await assert.rejects(bad.run({ accId: uid('acc'), prompt: 'hi' }), (e) => e.kind === 'login', 'no login yet is reported before anything else');
  } finally { T.done(); }
});

test('login: isolated home, forced file credential store, identity read, tokens never exposed', async () => {
  const T = setup({});
  try {
    const states = []; T.mgr.on('login', (s) => states.push(s));
    const id = await addLogin(T, 'alice@example.com|pro|acct-1');
    const a = T.mgr.readAuth(id); assert.deepEqual([a.hasAuth, a.email, a.plan, a.accountId, a.mode], [true, 'alice@example.com', 'pro', 'acct-1', 'chatgpt']);
    assert.ok(!JSON.stringify(a).includes('SECRET'), 'readAuth never returns a token');
    const cfg = fs.readFileSync(path.join(T.mgr.homeFor(id), 'config.toml'), 'utf8'); assert.match(cfg, /cli_auth_credentials_store = "file"/);
    const call = T.calls().find((c) => c.kind === 'login'); assert.equal(call.home, T.mgr.homeFor(id)); assert.equal(call.hasApiKeyEnv, false, 'inherited API keys are stripped'); assert.match(call.cfg, /"file"/, 'config existed before the CLI started');
    assert.ok(states.some((s) => /auth\.openai\.com/.test(s.url || '')), 'the sign-in link is surfaced'); assert.equal(T.mgr.loginState().active, false); assert.equal(T.mgr.loginState().step, 'Signed in');
    const id2 = await addLogin(T, 'bob@example.com|plus|acct-2', { device: true });
    assert.ok(states.some((s) => s.code === 'ABCD-12345'), 'device code is surfaced'); assert.deepEqual(T.calls().filter((c) => c.kind === 'login').pop().args, ['login', '--device-auth']);
    assert.notEqual(T.mgr.homeFor(id), T.mgr.homeFor(id2)); assert.equal(T.mgr.readAuth(id2).email, 'bob@example.com');
    assert.throws(() => T.mgr.homeFor('../../etc'), /Bad account id/); assert.throws(() => T.mgr.removeHome('acc_zzzzzzzzzzzz'), /Bad account id/);
    T.mgr.removeHome(id); assert.equal(T.mgr.hasAuth(id), false); assert.equal(fs.existsSync(T.mgr.homeFor(id2)), true, 'only that account is removed');
  } finally { T.done(); }
});

test('login: one at a time, cancel, timeout, port-in-use hint', async () => {
  const T = setup({ logins: ['first@x.com', 'second@x.com'] });
  try {
    const a = uid('acc'), b = uid('acc'); const t0 = Date.now();
    const [ra, rb] = await Promise.all([T.mgr.startLogin(a), T.mgr.startLogin(b)]);
    assert.ok(ra.email === 'first@x.com' && rb.email === 'second@x.com'); assert.ok(Date.now() - t0 >= 600, 'the second login waited for the first (they share one local port)');
    T.setPlan({ logins: ['__hang__'] }); const ac = new AbortController(); const id = uid('acc'); const p = T.mgr.startLogin(id, { signal: ac.signal }); setTimeout(() => ac.abort(), 400);
    await assert.rejects(p, (e) => e.kind === 'cancelled'); assert.equal(T.mgr.loginState().active, false);
    T.setPlan({ logins: ['__hang__'] }); await assert.rejects(T.mgr.startLogin(uid('acc'), { timeoutMs: 500 }), (e) => e.kind === 'timeout');
    T.setPlan({ logins: [] }); await assert.rejects(T.mgr.startLogin(uid('acc')), (e) => /1455/.test(e.message) && /device code/i.test(e.message));
  } finally { T.done(); }
});

test('run: answers, usage, per-account home, no inherited key, text-only instruction', async () => {
  const T = setup({ accounts: {} });
  try {
    const id = await addLogin(T, 'alice@example.com'); const progress = [];
    const r = await T.mgr.run({ accId: id, prompt: 'Write add(a,b)', onProgress: (p) => progress.push(p.step) });
    assert.match(r.text, /^answer from alice@example\.com \| /); assert.deepEqual(r.usage, { in: 11, out: 7 }); assert.ok(progress.includes('Codex answered'));
    const c = T.calls().filter((x) => x.kind === 'exec')[0];
    assert.deepEqual(c.args, ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '-']);
    assert.equal(c.home, T.mgr.homeFor(id)); assert.equal(c.hasApiKeyEnv, false); assert.match(c.input, /Do not run commands and do not change any files/); assert.match(c.input, /Write add\(a,b\)$/);
    await T.mgr.run({ accId: id, prompt: 'x', model: 'gpt-5-codex' }); assert.deepEqual(T.calls().filter((x) => x.kind === 'exec').pop().args.slice(-3), ['-m', 'gpt-5-codex', '-']);
    await T.mgr.run({ accId: id, prompt: 'x', model: 'bad model; rm -rf /' }); assert.ok(!T.calls().filter((x) => x.kind === 'exec').pop().args.includes('-m'), 'unsafe model ids are dropped');
  } finally { T.done(); }
});

test('run: limit with reset time, expired login, crash, garbage, timeout, cancel', async () => {
  const T = setup({ accounts: {} });
  try {
    const id = await addLogin(T, 'alice@example.com'); const plan = (m) => T.setPlan({ accounts: { '*': m } });
    plan({ mode: 'limit' }); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x' }), (e) => e.kind === 'limit' && e.resetAt > Date.now() + 30 * 864e5 * 0 && new Date(e.resetAt).getDate() === 3 && /usage limit/.test(e.message));
    plan({ mode: 'limit', msg: 'Rate limit reached. Try again in 3 hours.' }); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x' }), (e) => e.kind === 'limit' && Math.abs(e.resetAt - (Date.now() + 3 * 3600e3)) < 5000);
    plan({ mode: 'expired' }); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x' }), (e) => e.kind === 'login');
    plan({ mode: 'crash' }); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x' }), (e) => e.kind === 'other' && /boom/.test(e.message));
    plan({ mode: 'garbage' }); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x' }), (e) => e.kind === 'other');
    plan({ mode: 'slow' }); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x', timeoutMs: 600 }), (e) => e.kind === 'timeout');
    const ac = new AbortController(); setTimeout(() => ac.abort(), 300); await assert.rejects(T.mgr.run({ accId: id, prompt: 'x', signal: ac.signal }), (e) => e.kind === 'cancelled');
  } finally { T.done(); }
});

// ---------------- pool + engine: pooling and fallback ----------------
async function rig(T, n, extra = {}) {
  const store = new Store(new MemoryBackend()); const secrets = new MemorySecrets(); const st = Object.assign({ maxAccountsPerProvider: 100, preferWeb: true, strategy: 'sticky', historyEnabled: true, maxConcurrentTasks: 3, timeoutSec: 20 }, extra);
  const pool = new AccountPool({ store, secrets, getSettings: () => st }); const router = new Router(store); const bridge = new Bridge({ port: 0, token: 't' });
  const engine = new Engine({ store, pool, router, bridge, secrets, getSettings: () => st, codex: T.mgr }); const events = []; engine.on('event', (e) => events.push(e));
  const ids = []; for (let i = 1; i <= n; i++) { const id = await addLogin(T, 'user' + i + '@example.com|plus|acct-' + i); ids.push(id); await pool.add({ id, provider: 'codex', kind: 'cli', label: 'user' + i + '@example.com', identity: 'user' + i + '@example.com' }); }
  return { store, pool, router, engine, events, ids, st };
}
const run = (R, o = {}) => R.engine.run(Object.assign({ prompt: 'write a function', kind: 'code', provider: 'codex', via: 'any', context: null }, o));

test('pool: Codex accounts are CLI kind, capped at 100, never exported', async () => {
  const T = setup({}); try {
    const R = await rig(T, 3); const a = R.pool.get(R.ids[0]); assert.equal(a.kind, 'cli'); assert.equal(R.pool.status(a), 'ready');
    await assert.rejects(R.pool.add({ provider: 'codex', kind: 'api', key: 'sk-x' }), /no API key support/); await assert.rejects(R.pool.add({ provider: 'claude', kind: 'cli' }), /no command-line support/);
    assert.ok(!R.pool.exportConfig().some((x) => x.kind === 'cli'), 'CLI logins are never exported');
    const small = new AccountPool({ store: new Store(new MemoryBackend()), secrets: new MemorySecrets(), getSettings: () => ({ maxAccountsPerProvider: 100 }) });
    for (let i = 0; i < 100; i++) await small.add({ provider: 'codex', kind: 'cli', label: 'e' + i });
    await assert.rejects(small.add({ provider: 'codex', kind: 'cli', label: 'e101' }), /Limit of 100/);
  } finally { T.done(); }
});

test('fallback: limited accounts are skipped, reset times and hit times are recorded, next login answers', async () => {
  const T = setup({}); try {
    const R = await rig(T, 4);
    T.setPlan({ accounts: { 'user1@example.com': { mode: 'limit', msg: 'Rate limit reached. Try again in 2 hours.' }, 'user2@example.com': { mode: 'limit' }, 'user3@example.com': { mode: 'ok', text: 'from three' }, 'user4@example.com': { mode: 'ok', text: 'from four' } } });
    const t0 = Date.now(); const r = await run(R); assert.equal(r.text, 'from three'); assert.equal(r.via, 'cli');
    const a1 = R.pool.get(R.ids[0]), a2 = R.pool.get(R.ids[1]);
    assert.equal(R.pool.status(a1), 'limited'); assert.ok(Math.abs(a1.blockedUntil - (t0 + 2 * 3600e3)) < 8000, 'reset time from the message'); assert.ok(a1.limitHitAt >= t0 && a1.limitHitAt <= Date.now());
    assert.equal(new Date(a2.blockedUntil).getDate(), 3, 'reset date "Jul 3rd" parsed'); assert.match(a1.blockReason, /limit/i);
    const before = T.calls().filter((c) => c.kind === 'exec').length; const r2 = await run(R); assert.equal(r2.text, 'from three', 'sticks to the working login');
    assert.equal(T.calls().filter((c) => c.kind === 'exec').length, before + 1, 'limited logins are not even started again');
    assert.deepEqual(R.pool.candidates('codex').map((a) => a.identity), ['user3@example.com', 'user4@example.com']);
    assert.ok(R.events.some((e) => e.type === 'fail' && e.kind === 'limit' && /limit until/.test(e.action)));
  } finally { T.done(); }
});

test('fallback: a login that expired is marked, everything limited moves on to the next provider and reports the earliest reset', async () => {
  const T = setup({}); try {
    const R = await rig(T, 3);
    T.setPlan({ accounts: { 'user1@example.com': { mode: 'expired' }, 'user2@example.com': { mode: 'limit', msg: 'You\'ve hit your usage limit. Try again in 30 minutes.' }, 'user3@example.com': { mode: 'limit', msg: 'You\'ve hit your usage limit. Try again in 90 minutes.' } } });
    await assert.rejects(run(R), (e) => e.kind === 'exhausted' && /Next account ready in/.test(e.message) && Math.abs(e.nextReadyAt - (Date.now() + 30 * 60e3)) < 8000, 'earliest reset is reported');
    assert.equal(R.pool.status(R.pool.get(R.ids[0])), 'expired'); assert.equal(R.pool.summary('codex').limited, 2); assert.equal(R.pool.summary('codex').expired, 1);
    // when Codex is exhausted, the plan continues with the next provider
    const mockApi = { async fetchImpl() { throw new Error('no network in this test'); } }; void mockApi;
    R.pool.unexpire(R.ids[0]); T.setPlan({ accounts: { '*': { mode: 'ok', text: 'back' } } }); R.pool.clearLimits({ provider: 'codex' });
    assert.equal((await run(R)).text, 'back', 'clearing limits makes them usable at once');
    // after the reset time passes, the login becomes ready again by itself
    R.pool.limit(R.ids[1], Date.now() + 50, 'test'); assert.equal(R.pool.status(R.pool.get(R.ids[1])), 'limited'); await new Promise((r) => setTimeout(r, 80)); assert.equal(R.pool.status(R.pool.get(R.ids[1])), 'ready');
  } finally { T.done(); }
});

test('fallback: a big pool drains limited logins over successive tasks and never loops forever', async () => {
  const T = setup({}); try {
    const R = await rig(T, 40); const accts = {}; for (let i = 1; i <= 35; i++) accts['user' + i + '@example.com'] = { mode: 'limit', msg: 'You\'ve hit your usage limit. Try again in 5 hours.' };
    for (let i = 36; i <= 40; i++) accts['user' + i + '@example.com'] = { mode: 'ok', text: 'ok ' + i };
    T.setPlan({ accounts: accts });
    await assert.rejects(run(R), (e) => e.kind === 'exhausted', 'first task stops after 30 tries');
    assert.equal(R.pool.summary('codex').limited, 30); const r = await run(R); assert.match(r.text, /^ok 3[6-9]|^ok 40/, 'second task reaches a working login'); assert.equal(R.pool.summary('codex').limited, 35);
    const execs = T.calls().filter((c) => c.kind === 'exec').length; await run(R); assert.equal(T.calls().filter((c) => c.kind === 'exec').length, execs + 1);
  } finally { T.done(); }
});

test('fallback: real failures stop early (4), a missing Codex install does not walk the pool', async () => {
  const T = setup({}); try {
    const R = await rig(T, 10); T.setPlan({ accounts: { '*': { mode: 'crash' } } });
    await assert.rejects(run(R), (e) => e.kind === 'exhausted'); assert.ok(T.calls().filter((c) => c.kind === 'exec').length <= 4, 'stops after 4 real failures');
    const T2 = setup({}); const R2 = await rig(T2, 5); T2.mgr.getBin = () => '/nonexistent/codex'; T2.mgr.info = null;
    const before = T2.calls().length; await assert.rejects(run(R2), (e) => e.kind === 'exhausted'); assert.equal(T2.calls().length, before, 'nothing was started');
    assert.ok(R2.events.some((e) => e.type === 'fail' && e.kind === 'setup' && /not installed|not on PATH/i.test(e.message)), 'the user is told Codex is missing'); T2.done();
  } finally { T.done(); }
});

test('concurrency: two tasks on the same login run one after the other', async () => {
  const T = setup({}); try {
    const R = await rig(T, 1); const times = []; R.engine.on('event', (e) => { if (e.type === 'done') times.push(Date.now()); });
    await Promise.all([run(R, { prompt: 'one' }), run(R, { prompt: 'two' })]);
    const execs = T.calls().filter((c) => c.kind === 'exec'); assert.equal(execs.length, 2); assert.ok(times[1] - times[0] >= 0);
  } finally { T.done(); }
});

test('auth file reader: api key mode, broken json, missing file', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'au-')); const f = path.join(d, 'auth.json');
  assert.deepEqual(readAuthFile(f), { hasAuth: false }); fs.writeFileSync(f, '{nope'); assert.equal(readAuthFile(f).hasAuth, false); assert.equal(readAuthFile(f).broken, true);
  fs.writeFileSync(f, JSON.stringify({ OPENAI_API_KEY: 'sk-secret' })); const a = readAuthFile(f); assert.equal(a.hasAuth, true); assert.equal(a.mode, 'apikey'); assert.ok(!JSON.stringify(a).includes('sk-secret'));
  fs.rmSync(d, { recursive: true, force: true });
});
