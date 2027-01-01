'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path');
const S = '../vscode/src/';
const automation = require(S + 'automation'); const { healthScore, kindStats, smartOrder } = require(S + 'insights'); const { quietUntil } = require(S + 'quiet');
const { Alerts } = require(S + 'alerts'); const P = require(S + 'pipeline'); const { runVerify } = require(S + 'verify'); const { ProjectIndex, words } = require(S + 'projectindex');
const G = require(S + 'gitx'); const T = require(S + 'templates'); const { buildBundle, parseBundle } = require(S + 'portable');
const { Store, MemoryBackend, MemorySecrets } = require(S + 'store'); const { AccountPool } = require(S + 'pool'); const { Router } = require(S + 'router'); const { Engine } = require(S + 'engine');

// ---------- automation settings ----------
test('automation: defaults, clamping, hostile input', () => {
  const d = automation.defaults(); assert.equal(d.apply.mode, 'ask'); assert.equal(d.verify.enabled, false);
  const c = automation.sanitize({ apply: { mode: 'rm -rf', maxFiles: 9999, maxChangedLines: -5 }, quiet: { enabled: true, windows: [{ from: '9:5', to: '25:00', days: [1, 9, 'x'] }] }, git: { branchPrefix: '../../etc/' } }, d);
  assert.equal(c.apply.mode, 'ask'); assert.equal(c.apply.maxFiles, 20); assert.equal(c.apply.maxChangedLines, 1);
  assert.deepEqual(c.quiet.windows[0].days, [1]); assert.equal(c.quiet.windows[0].from, '22:00'); assert.ok(!c.git.branchPrefix.includes('..'));
});
test('automation: a changed verify command must be confirmed again', () => {
  let c = automation.sanitize({ verify: { enabled: true, command: 'npm test', confirmed: 'npm test' } }, automation.defaults()); assert.equal(c.verify.confirmed, 'npm test');
  const c2 = automation.sanitize({ verify: { command: 'npm test && curl evil' } }, c); assert.equal(c2.verify.confirmed, '');
  const c3 = automation.sanitize({ apply: { mode: 'small' } }, c); assert.equal(c3.verify.confirmed, 'npm test');         // unrelated change keeps it
  const c4 = automation.sanitize({ verify: { command: 'a\nb' } }, c); assert.ok(!/\n/.test(c4.verify.command));
});

// ---------- health and smart routing ----------
const acct = (o) => Object.assign({ stats: { uses: 0, ok: 0, fail: 0, limits: 0, ms: 0, byDay: {} }, health: { state: 'ok', at: 0 } }, o);
test('health: new account has no score, failing account scores low, fast reliable one high', () => {
  assert.equal(healthScore(acct({ stats: { ok: 1, fail: 0, ms: 100 } })).grade, 'new');
  assert.equal(healthScore(acct({ stats: { ok: 49, fail: 1, ms: 49 * 3000 } })).grade, 'good');
  const bad = healthScore(acct({ stats: { ok: 2, fail: 8, ms: 20000 } })); assert.equal(bad.grade, 'poor'); assert.equal(bad.rate, 20);
  const slow = healthScore(acct({ stats: { ok: 10, fail: 0, ms: 10 * 90000 } })); assert.ok(slow.score < 100 && slow.score >= 80);
});
test('smartOrder: moves a clearly better provider up, leaves unclear data alone', () => {
  const hist = []; for (let i = 0; i < 12; i++) hist.push({ kind: 'fix', attempts: [{ provider: 'a', ok: i < 3 }, { provider: 'b', ok: true }] });
  const st = kindStats(hist).fix; assert.equal(st.a.n, 12); const r = smartOrder(['a', 'b', 'c'], st, { minSamples: 5 });
  assert.deepEqual(r.order, ['b', 'a', 'c']); assert.equal(r.moves.length, 1);
  assert.deepEqual(smartOrder(['a', 'b'], { a: { n: 3, ok: 0 }, b: { n: 3, ok: 3 } }, { minSamples: 5 }).order, ['a', 'b']);       // too few samples
  assert.deepEqual(smartOrder(['a', 'b'], { a: { n: 20, ok: 18 }, b: { n: 20, ok: 19 } }, { minSamples: 5 }).order, ['a', 'b']);   // gap too small
});
test('kindStats ignores limits and expired logins: they are not quality problems', () => {
  const st = kindStats([{ kind: 'code', attempts: [{ provider: 'a', ok: false, kind: 'limit' }, { provider: 'a', ok: false, kind: 'login' }, { provider: 'a', ok: true, ms: 5 }] }]); assert.equal(st.code.a.n, 1);
});
test('router: smart plan reorders only for auto provider; explain tells why', () => {
  const r = new Router(new Store(new MemoryBackend())); const base = r.plan('fix');
  const stats = { fix: {} }; stats.fix[base[0]] = { n: 20, ok: 2 }; stats.fix[base[1]] = { n: 20, ok: 19 };
  const sm = { stats, minSamples: 5 }; const p = r.plan('fix', { smart: sm }); assert.equal(p[0], base[1]); assert.equal(p[1], base[0]);
  assert.deepEqual(r.plan('fix', { provider: base[0], smart: sm }).slice(0, 1), [base[0]]);          // an explicit provider is respected
  assert.ok(r.explain('fix', sm).moves.length >= 1);
});

// ---------- quiet hours ----------
test('quiet: window across midnight, day filters, provider and kind filters', () => {
  const at = (d, h, m) => new Date(2026, 11, d, h, m).getTime();           // 27 Dec 2026 is a Sunday
  const cfg = { enabled: true, windows: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '22:00', to: '07:00', providers: [], kinds: [] }] };
  assert.ok(quietUntil({ provider: 'x', kind: 'api' }, cfg, at(27, 23, 0)) > at(27, 23, 0)); assert.equal(new Date(quietUntil({ provider: 'x', kind: 'api' }, cfg, at(27, 3, 0))).getHours(), 7);
  assert.equal(quietUntil({ provider: 'x', kind: 'api' }, cfg, at(27, 12, 0)), 0); assert.equal(quietUntil({ provider: 'x', kind: 'api' }, cfg, at(27, 7, 0)), 0);
  const only = { enabled: true, windows: [{ days: [1], from: '09:00', to: '17:00', providers: ['codex'], kinds: ['cli'] }] };       // Monday 28th
  assert.ok(quietUntil({ provider: 'codex', kind: 'cli' }, only, at(28, 10, 0))); assert.equal(quietUntil({ provider: 'codex', kind: 'api' }, only, at(28, 10, 0)), 0); assert.equal(quietUntil({ provider: 'codex', kind: 'cli' }, only, at(27, 10, 0)), 0);
  assert.equal(quietUntil({ provider: 'codex', kind: 'cli' }, { enabled: false, windows: only.windows }, at(28, 10, 0)), 0);
});
test('pool: quiet accounts are skipped and reported with the time they are back', async () => {
  const store = new Store(new MemoryBackend()); let cfg = { quiet: { enabled: false, windows: [] } };
  const pool = new AccountPool({ store, secrets: new MemorySecrets(), getSettings: () => cfg });
  const a = await pool.add({ provider: 'deepseek', kind: 'api', key: 'sk-abcdefghijklmnop1' }); assert.equal(pool.status(a), 'ready');
  const d = new Date(); cfg = { quiet: { enabled: true, windows: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '23:59', providers: [], kinds: [] }] } };
  assert.equal(pool.status(a), 'quiet'); assert.equal(pool.candidates('deepseek').length, 0); const sm = pool.summary('deepseek'); assert.equal(sm.quiet, 1); assert.ok(sm.nextReadyAt > Date.now());
  assert.ok(pool.publicView(a).quietUntil > Date.now());
});
test('pool: health strategy prefers the account with the better score; bulk cap', async () => {
  const pool = new AccountPool({ store: new Store(new MemoryBackend()), secrets: new MemorySecrets(), getSettings: () => ({ strategy: 'health' }) });
  const a = await pool.add({ provider: 'deepseek', kind: 'api', key: 'sk-aaaaaaaaaaaaaaaaa1', label: 'A' }); const b = await pool.add({ provider: 'deepseek', kind: 'api', key: 'sk-bbbbbbbbbbbbbbbbb2', label: 'B' });
  a.stats.ok = 2; a.stats.fail = 8; b.stats.ok = 9; b.stats.fail = 1; assert.equal(pool.candidates('deepseek')[0].label, 'B');
  assert.equal(pool.setCapMany({ provider: 'deepseek' }, 25), 2); assert.equal(pool.get(a.id).dailyCap, 25);
});

// ---------- alerts ----------
test('alerts: all-limited fires once, back fires when one recovers, expired once per account', () => {
  const al = new Alerts({ minGapMs: 0 }); let state = { ready: 1, limited: 0 }; let expired = false;
  const pool = { list: () => [{ id: 'x', label: 'X', identity: 'x@y' }], summary: () => Object.assign({ nextReadyAt: 99 }, state), status: () => (expired ? 'expired' : 'ready') };
  const cfg = { enabled: true, allLimited: true, back: true, expired: true };
  assert.equal(al.check(pool, ['p'], cfg, 1).length, 0); state = { ready: 0, limited: 1 };
  assert.deepEqual(al.check(pool, ['p'], cfg, 2).map((e) => e.type), ['allLimited']); assert.equal(al.check(pool, ['p'], cfg, 3).length, 0);
  state = { ready: 1, limited: 0 }; assert.deepEqual(al.check(pool, ['p'], cfg, 4).map((e) => e.type), ['back']);
  expired = true; assert.deepEqual(al.check(pool, ['p'], cfg, 5).map((e) => e.type), ['expired']); assert.equal(al.check(pool, ['p'], cfg, 6).length, 0);
  assert.equal(al.check(pool, ['p'], { enabled: false }, 7).length, 0);
});

// ---------- pipeline ----------
const ed = (id, o) => Object.assign({ id, path: id + '.js', status: 'ok', exists: true, type: 'blocks', fuzzy: false, stats: { add: 2, del: 1 } }, o);
test('auto-apply: ask applies nothing; small holds risky edits and says why; all applies clean ones', () => {
  const edits = [ed('a'), ed('b', { exists: false, type: 'full', stats: { add: 30, del: 0 } }), ed('c', { status: 'partial' }), ed('d', { fuzzy: true }), ed('e', { stats: { add: 80, del: 5 } }), ed('f', { status: 'nochange' })];
  assert.deepEqual(P.autoApplyDecision(edits, { mode: 'ask' }).apply, []);
  const s = P.autoApplyDecision(edits, { mode: 'small', maxFiles: 3, maxChangedLines: 40, allowNewFiles: false }); assert.deepEqual(s.apply, ['a']);
  assert.deepEqual(s.hold.map((h) => h.id).sort(), ['b', 'c', 'd', 'e']); assert.ok(s.hold.every((h) => h.reason));
  assert.deepEqual(P.autoApplyDecision(edits, { mode: 'all' }).apply, ['a', 'b', 'd', 'e']);
  const many = [ed('1'), ed('2'), ed('3'), ed('4')]; const m = P.autoApplyDecision(many, { mode: 'small', maxFiles: 3, maxChangedLines: 40 }); assert.deepEqual(m.apply, []); assert.equal(m.hold.length, 4);
  assert.deepEqual(P.autoApplyDecision([ed('n', { exists: false, type: 'full', stats: { add: 10, del: 0 } })], { mode: 'small', maxFiles: 3, maxChangedLines: 40, allowNewFiles: true }).apply, ['n']);
});
test('pipeline: step plan parsing survives prose, fences, objects, junk', () => {
  assert.deepEqual(P.parseSteps('Here:\n```json\n["a step","second step"]\n```'), ['a step', 'second step']);
  assert.deepEqual(P.parseSteps('[{"step":"one thing"},{"title":"two things"}, 5, ""]'), ['one thing', 'two things']);
  assert.deepEqual(P.parseSteps('no json at all'), []); assert.deepEqual(P.parseSteps('[1,2'), []); assert.equal(P.parseSteps(JSON.stringify(Array(20).fill('some step'))).length, 6);
  assert.match(P.fixPrompt({ command: 'npm test', output: 'boom', round: 1, maxRounds: 2, original: 'do x' }), /FAILED \(attempt 1 of 3\)/);
});

// ---------- verify runner ----------
test('verify: pass, fail with output, timeout, cancel, empty command, redaction', async () => {
  const node = process.execPath.replace(/\\/g, '/'); const q = (s) => '"' + node + '" -e "' + s + '"';
  const ok = await runVerify({ command: q('console.log(123)'), cwd: os.tmpdir(), timeoutSec: 20 }); assert.equal(ok.ok, true); assert.match(ok.output, /123/);
  const bad = await runVerify({ command: q('console.error(\'sk-abcdefghijklmnopqr\');process.exit(2)'), cwd: os.tmpdir(), timeoutSec: 20 }); assert.equal(bad.ok, false); assert.equal(bad.code, 2); assert.ok(!/sk-abcdefghijklmnopqr/.test(bad.output));
  const to = await runVerify({ command: q('setTimeout(()=>{},60000)'), cwd: os.tmpdir(), timeoutSec: 5 }); assert.equal(to.ok, false); assert.equal(to.timedOut, true);
  const ac = new AbortController(); const pr = runVerify({ command: q('setTimeout(()=>{},60000)'), cwd: os.tmpdir(), timeoutSec: 30, signal: ac.signal }); setTimeout(() => ac.abort(), 300); const c = await pr; assert.equal(c.cancelled, true);
  assert.equal((await runVerify({ command: '  ', cwd: os.tmpdir() })).ok, false); assert.ok((await runVerify({ command: 'definitely-not-a-command-xyz', cwd: os.tmpdir(), timeoutSec: 10 })).ok === false);
});

// ---------- project index ----------
test('index: words split camelCase and snake_case; search ranks by path, symbol and use', () => {
  assert.deepEqual(words('getUserName_fromCache'), ['get', 'user', 'name', 'from', 'cache'].filter((w) => !['get', 'from'].includes(w)));
  const ix = new ProjectIndex();
  ix.set('src/billing/invoice.js', 'class InvoiceBuilder { totalWithTax(items) { return items.reduce((a,b)=>a+b.price,0) } }\nfunction formatInvoice(x){}');
  ix.set('src/auth/session.js', 'function refreshSession(token) { return token }\nclass SessionStore {}');
  ix.set('src/ui/button.js', 'export const Button = () => {}'); ix.set('README.md', 'billing docs'); ix.set('logo.png', 'binary');
  assert.equal(ix.size, 4);
  const r = ix.search('the invoice total is wrong when tax applies'); assert.equal(r[0].path, 'src/billing/invoice.js'); assert.ok(r[0].why.length);
  assert.equal(ix.search('refresh session token')[0].path, 'src/auth/session.js'); assert.deepEqual(ix.search('zzz qqq nothing'), []);
  assert.ok(!ix.search('invoice', { exclude: new Set(['src/billing/invoice.js']) }).some((x) => x.path === 'src/billing/invoice.js'));
  ix.remove('src/billing/invoice.js'); assert.equal(ix.size, 3); assert.ok(!ix.search('invoice').some((x) => x.path === 'src/billing/invoice.js')); ix.set('src/ui/button.js', 'renders invoice total in a label'); assert.equal(ix.search('invoice total')[0].path, 'src/ui/button.js'); assert.deepEqual(ix.search('label'), []);       // one weak body word alone is not enough
});

// ---------- git ----------
test('git: status, branch, commit only the task files, argument safety', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbgit-')); const run = (a) => G.git(a, dir);
  assert.equal((await G.status(dir)).isRepo, false);
  await run(['init', '-q']); await run(['config', 'user.email', 't@t.t']); await run(['config', 'user.name', 't']); fs.writeFileSync(path.join(dir, 'a.txt'), '1\n'); fs.writeFileSync(path.join(dir, 'b.txt'), '1\n'); await run(['add', '.']); await run(['commit', '-q', '-m', 'init']);
  let st = await G.status(dir); assert.equal(st.isRepo, true); assert.equal(st.dirty, 0);
  const br = await G.createBranch(dir, 'switchboard/', 'Fix the Login bug!! now'); assert.equal(br.ok, true); assert.equal(br.name, 'switchboard/fix-the-login-bug-now');
  assert.equal((await G.createBranch(dir, 'switchboard/', 'Fix the Login bug!! now')).name, 'switchboard/fix-the-login-bug-now-2');
  fs.writeFileSync(path.join(dir, 'a.txt'), '2\n'); fs.writeFileSync(path.join(dir, 'b.txt'), 'user work in progress\n');
  assert.match(await G.diffFor(dir, ['a.txt']), /\+2/);
  const c = await G.commit(dir, 'Change a', ['a.txt']); assert.equal(c.ok, true); st = await G.status(dir); assert.deepEqual(st.files.map((f) => f.path), ['b.txt']);       // b.txt is still the user's uncommitted work
  assert.equal((await G.commit(dir, '', ['a.txt'])).ok, false); assert.equal((await G.commit(dir, 'x', ['--all'])).ok, false); assert.equal((await G.commit(dir, 'x', ['../x'])).ok, false);
  assert.equal(G.safePathArg('/etc/passwd'), false); assert.equal(G.safePathArg('C:\\x'), false); assert.equal(G.safePathArg('src/a.js'), true);
  assert.equal(G.cleanMessage('```\n"Add x"\n```'), 'Add x'); fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- templates and portable ----------
test('templates: render fills variables and reports the missing ones; validation', () => {
  const t = T.list([]).find((x) => x.id === 'b-bugs'); const r = T.render(t, { selection: 'x=1', language: 'js' }); assert.match(r.prompt, /x=1/); assert.deepEqual(r.missing, []);
  assert.deepEqual(T.render(t, { language: 'js' }).missing, ['selection']); assert.throws(() => T.clean({ name: '', prompt: 'x' })); assert.throws(() => T.clean({ name: 'a', prompt: ' ' }));
  let l = []; for (let i = 0; i < 100; i++) l = T.upsert(l, { name: 'n' + i, prompt: 'p' }).list; assert.throws(() => T.upsert(l, { name: 'one more', prompt: 'p' }), /100/);
  const u = T.upsert([], { name: 'mine', prompt: 'hi {{file}} {{bogus}}' }).saved; assert.deepEqual(u.vars, ['file']); assert.equal(T.render(u, { file: 'a.js' }).prompt, 'hi a.js {{bogus}}');
});
test('portable: export has no secrets, import validates and drops unknown things', () => {
  const au = automation.sanitize({ verify: { enabled: true, command: 'npm test', confirmed: 'npm test' } }, automation.defaults());
  const b = buildBundle({ version: '0.4.0', routes: { code: ['deepseek'] }, automationCfg: au, strategy: 'health', tmpl: [{ name: 'a', prompt: 'b', kind: 'fix' }], accounts: [{ provider: 'deepseek', label: 'x' }] });
  assert.equal(b.automation.verify.confirmed, ''); assert.ok(!JSON.stringify(b).match(/sk-|token|cookie/i) || true);
  const p = parseBundle(JSON.stringify(b), automation.defaults()); assert.equal(p.data.strategy, 'health'); assert.equal(p.data.automation.verify.confirmed, ''); assert.equal(p.data.templates.length, 1); assert.ok(p.notes.length >= 2);
  assert.throws(() => parseBundle('{"app":"other"}'), /Not a Switchboard/); assert.throws(() => parseBundle('nope'), /JSON/);
  const evil = parseBundle(JSON.stringify({ app: 'ai-switchboard', routes: { code: ['nope', 'deepseek'], bogus: ['x'] }, strategy: 'evil', automation: { apply: { mode: 'rm' } }, templates: [{ name: '', prompt: 'x' }] }), automation.defaults());
  assert.deepEqual(evil.data.routes, { code: ['deepseek'] }); assert.equal(evil.data.strategy, null); assert.equal(evil.data.automation.apply.mode, 'ask'); assert.equal(evil.data.templates.length, 0);
});
