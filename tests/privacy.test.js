'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path');
const S = '../vscode/src/'; const D = require(S + 'dlp'); const F = require(S + 'ctxfit'); const { Audit } = require(S + 'audit');
const prot = (cfg) => new D.Protector(Object.assign(D.defaults(), cfg || {}));
const one = (text, cfg) => { const p = prot(cfg); const r = p.protect({ system: '', messages: [{ role: 'user', content: text }] }); return { p, out: r.built.messages[0].content, report: r.report }; };

// ---------- DLP ----------
test('dlp: finds the common secret formats and keeps the surrounding code', () => {
  const cases = {
    'aws-access-key': 'k = "AKIAIOSFODNN7EXAMPLE"', 'github-token': 'x ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', 'google-api-key': 'key=AIza' + 'SyA-1234567890abcdefghijklmnopqrstu',
    'slack-token': 'xoxb-123456789012-abcdefghijkl', 'stripe-key': 'sk_live_' + 'abcdEFGH1234ijklMNOP', 'npm-token': 'npm_' + 'a'.repeat(36).replace(/a/g, (c, i) => 'aB3xZ9'[i % 6]),
    'jwt': 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'bearer-token': 'Authorization: Bearer abcdEFGH1234567890xyzQRST',
    'private-key': '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\n-----END RSA PRIVATE KEY-----', 'api-key': 'OPENAI=sk-proj-' + 'Zx9fQ2mL8vB7nR4tY6uP1wE3aS5dF', // fake-secret-fixture
  };
  for (const [id, text] of Object.entries(cases)) { const { out, report } = one('before ' + text + ' after'); assert.ok(report.byId[id], id + ' not found; got ' + JSON.stringify(report.byId)); assert.match(out, /^before /); assert.match(out, / after$/); assert.match(out, /\[REDACTED_/, id); }
});
test('dlp: assignments and URLs hide only the value, not the name', () => {
  const { out, report } = one('const db = "postgres://admin:S3cr3tP4ss@db.internal:5432/app";\nconst password = "hunter2hunter2X";\nAPI_KEY=Zx9fQ2mL8vB7nR4tY6uP1wE3');
  assert.match(out, /postgres:\/\/admin:\[REDACTED_URL_PASSWORD_1\]@db\.internal/); assert.match(out, /const password = "\[REDACTED_SECRET_ASSIGNMENT_1\]"/); assert.match(out, /API_KEY=\[REDACTED_ENV_SECRET_1\]/); assert.equal(report.total, 3);
});
test('dlp: placeholders and code that only reads secrets are not touched', () => {
  const src = 'password = "changeme"\nconst t = process.env.API_TOKEN;\napi_key = "<your-key-here>"\nsecret = "${SECRET}"\ntoken = "xxxxxxxxxxxx"\nconst id = "sk-learn-pipeline"\nconst x = "aaaaaaaaaaaaaaaaaaaaaaaaa"';
  const { out, report } = one(src); assert.equal(out, src); assert.equal(report.total, 0);
});
test('dlp: the same secret always gets the same placeholder, and restore gives the original back exactly', () => {
  const src = 'a = "AKIAIOSFODNN7EXAMPLE"\nb = "AKIAIOSFODNN7EXAMPLE"\nc = "AKIAIOSFODNN7OTHER12"';
  const { p, out } = one(src); const ph = out.match(/\[REDACTED_AWS_ACCESS_KEY_\d+\]/g); assert.equal(ph[0], ph[1]); assert.notEqual(ph[0], ph[2]);
  assert.equal(p.restore(out), src); assert.equal(p.restore('no placeholders'), 'no placeholders'); assert.equal(p.restore('[REDACTED_UNKNOWN_9]'), '[REDACTED_UNKNOWN_9]');
  const answer = 'path\n<<<<<<< SEARCH\na = "' + ph[0] + '"\n=======\na = process.env.A\n>>>>>>> REPLACE'; assert.match(p.restore(answer), /a = "AKIAIOSFODNN7EXAMPLE"/);
});
test('dlp: modes off, warn, redact and block', () => {
  const t = 'k = "AKIAIOSFODNN7EXAMPLE"';
  assert.equal(one(t, { mode: 'off' }).out, t); assert.equal(one(t, { mode: 'off' }).report.total, 0);
  const w = one(t, { mode: 'warn' }); assert.equal(w.out, t); assert.equal(w.report.total, 1); assert.equal(w.report.blocked, false);
  const b = prot({ mode: 'block' }).protect({ system: '', messages: [{ role: 'user', content: t }] }); assert.equal(b.report.blocked, true); assert.equal(b.report.total, 1);
  assert.match(one(t, { mode: 'redact' }).out, /REDACTED/);
});
test('dlp: local destinations are exempt, but only when the setting says so', () => {
  const t = 'k = "AKIAIOSFODNN7EXAMPLE"'; const m = { system: '', messages: [{ role: 'user', content: t }] };
  assert.equal(prot().protect(m, { local: true }).built.messages[0].content, t);
  assert.match(prot({ exemptLocal: false }).protect(m, { local: true }).built.messages[0].content, /REDACTED/);
});
test('dlp: personal data is opt-in, and cards need a valid check digit', () => {
  const t = 'mail bob@corp.io or call +91 98765 43210, card 4111 1111 1111 1111, not a card 1234 5678 9012 3456, PAN ABCDE1234F, Aadhaar 2345 6789 0123';
  assert.deepEqual(Object.keys(one(t).report.byId), ['card']);
  const all = one(t, { pii: { email: true, phone: true, card: true, ids: true } }).report.byId; assert.deepEqual(Object.keys(all).sort(), ['aadhaar', 'card', 'email', 'pan', 'phone']);
  assert.equal(all.card, 1); assert.equal(one('2024-01-15 and 192.168.1.10 and 1700000000000 and v1.2.3', { pii: { phone: true } }).report.total, 0);
  assert.equal(one('noreply@x.com user@example.com', { pii: { email: true } }).report.total, 0);
});
test('dlp: custom patterns work, and unsafe or broken ones are refused', () => {
  const cfg = D.sanitize({ custom: [{ name: 'Project code', pattern: 'PRJ-\\d{4}' }] }); const p = new D.Protector(cfg);
  assert.match(p.protect({ system: '', messages: [{ role: 'user', content: 'see PRJ-1234 now' }] }).built.messages[0].content, /see \[REDACTED_CUSTOM_PROJECT_CODE_1\] now/);
  assert.throws(() => D.sanitize({ custom: [{ name: 'x', pattern: '(a+)+$' }] }), /slowly/); assert.throws(() => D.sanitize({ custom: [{ name: 'x', pattern: '[' }] }), /not a valid/);
  assert.throws(() => D.sanitize({ custom: [{ name: 'x', pattern: 'a*' }] }), /empty/); assert.throws(() => D.sanitize({ custom: [{ name: '', pattern: 'a' }] }), /name/); assert.throws(() => D.sanitize({ mode: 'nope' }), /Mode/);
});
test('dlp: findings never contain the secret value', () => {
  const { report } = one('k = "AKIAIOSFODNN7EXAMPLE" and ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'); assert.ok(!JSON.stringify(report).includes('AKIA') && !JSON.stringify(report).includes('ghp_'));
  assert.match(D.summarize(report), /AWS access key/);
});
test('dlp: large inputs finish quickly', () => { const big = ('const value = compute(a, b, c); // fine\n').repeat(60000); const t0 = Date.now(); one(big); assert.ok(Date.now() - t0 < 4000, 'took ' + (Date.now() - t0) + 'ms'); });

// ---------- context fitting ----------
const file = (path, n, why) => ({ path, content: 'x'.repeat(n), why, truncated: false });
test('ctxfit: nothing changes when it already fits', () => {
  const ctx = { files: [file('a.js', 1000, 'active')], selection: null }; const r = F.fitTask({ fixed: 'sys', prompt: 'q', context: ctx, history: [], budget: 5000 }); assert.equal(r.trimmed, false); assert.equal(r.context, ctx);
});
test('ctxfit: trims in a fixed order: old turns, open files, then shortens the rest, always keeping the question', () => {
  const hist = [1, 2, 3, 4, 5, 6].map((i) => ({ role: i % 2 ? 'user' : 'assistant', content: 'h'.repeat(2000) }));
  const ctx = { files: [file('open1.js', 30000, 'open'), file('open2.js', 20000, 'open'), file('att.js', 8000, 'attached'), file('act.js', 6000, 'active')], selection: { path: 'act.js', startLine: 1, text: 'sel' } };
  const base = { fixed: 's'.repeat(1500), prompt: 'Fix the bug in act.js', context: ctx, history: hist };
  const a = F.fitTask(Object.assign({}, base, { budget: 11000 })); assert.equal(a.trim.droppedTurns, 4); assert.equal(a.history.length, 2);
  const b = F.fitTask(Object.assign({}, base, { budget: 6000 })); assert.deepEqual(b.trim.droppedFiles.sort(), ['open1.js', 'open2.js']); assert.ok(b.trim.after <= 6000, 'after ' + b.trim.after);
  const c = F.fitTask(Object.assign({}, base, { budget: 3000 })); assert.ok(c.trim.after <= 3000); assert.ok(c.trim.truncatedFiles.length > 0 || c.trim.droppedFiles.length > 2); assert.match(c.prompt, /Fix the bug/);
  assert.ok(c.context.files.every((f) => f.truncated || !c.trim.truncatedFiles.includes(f.path))); assert.equal(ctx.files.length, 4, 'the input must not be modified');
});
test('ctxfit: the question itself is cut only as a last resort', () => {
  const r = F.fitTask({ fixed: '', prompt: 'q'.repeat(40000), context: null, history: [], budget: 2000 }); assert.equal(r.trim.truncatedPrompt, true); assert.ok(r.trim.after <= 2100); assert.match(r.prompt, /trimmed to fit/);
});
test('ctxfit: ready-made requests lose the oldest turns first and keep a user message first', () => {
  const msgs = [{ role: 'user', content: 'a'.repeat(4000) }, { role: 'assistant', content: 'b'.repeat(4000) }, { role: 'user', content: 'c'.repeat(4000) }, { role: 'assistant', content: 'd'.repeat(4000) }, { role: 'user', content: 'last question' }];
  const r = F.fitMessages({ system: 'sys', messages: msgs, budget: 2500 }); assert.equal(r.messages[0].role, 'user'); assert.equal(r.messages[r.messages.length - 1].content, 'last question'); assert.ok(r.trim.droppedTurns >= 2); assert.equal(msgs.length, 5);
  assert.equal(F.fitMessages({ system: '', messages: msgs, budget: 0 }).trimmed, false);
});
test('ctxfit: budgets and the description', () => {
  assert.equal(F.inputBudget(0), 0); assert.ok(F.inputBudget(4096) > 2000 && F.inputBudget(4096) < 3700); assert.ok(F.inputBudget(8192, 0.5) < F.inputBudget(8192));
  assert.equal(F.describeTrim({ droppedTurns: 2, droppedFiles: ['a', 'b'], truncatedFiles: ['c'], truncatedSelection: false, truncatedPrompt: false }), 'left out 2 earlier messages, dropped 2 files (a, b), shortened 1 file');
  assert.equal(F.estTokens('x'.repeat(350)), 100);
});

// ---------- audit log ----------
test('audit: metadata only, secrets scrubbed, paths optional, rotation and clearing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbaud-')); const a = new Audit({ dir, maxBytes: 600, keep: 2 });
  assert.ok(a.record({ task: 't1', provider: 'deepseek', account: 'work key', ok: true, chars: 1234, files: ['src/a.js', 'src/b.js'], dlp: { total: 2 }, prompt: 'SHOULD NOT BE STORED', error: 'bad key sk-' + 'a'.repeat(30) }));
  const e = a.tail(1)[0]; assert.equal(e.provider, 'deepseek'); assert.deepEqual(e.files, ['src/a.js', 'src/b.js']); assert.equal(e.prompt, undefined); assert.ok(!JSON.stringify(e).includes('a'.repeat(30))); assert.match(e.ts, /^\d{4}-/);
  a.record({ task: 't2', files: ['x', 'y', 'z'] }, { includePaths: false }); assert.equal(a.tail(1)[0].files, 3);
  for (let i = 0; i < 20; i++) a.record({ task: 'n' + i, provider: 'p', account: 'acct' + i, ok: true });
  const names = fs.readdirSync(dir).sort(); assert.ok(names.includes('audit.1.jsonl') && !names.includes('audit.3.jsonl'), names.join()); assert.ok(a.stats().entries > 0);
  assert.ok(a.clear() >= 2); assert.equal(a.stats().entries, 0); assert.equal(new Audit({}).record({ task: 'x' }), false);
});
