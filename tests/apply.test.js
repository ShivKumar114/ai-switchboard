'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { parseAnswer, resolveEdits, safePath, applyBlock } = require('../vscode/src/apply'); const { buildContext, mentions } = require('../vscode/src/context');
const files = { 'src/a.js': 'function add(a, b) {\n  return a - b;\n}\nmodule.exports = add;\n', 'src/crlf.js': 'let x = 1;\r\nlet y = 2;\r\n', 'src/dup.js': 'foo();\nfoo();\n', 'README.md': '# hi\n' };
const read = async (p) => (p in files ? files[p] : null);

test('safePath blocks traversal, absolute, excluded', () => {
  for (const bad of ['../x.js', '/etc/passwd', 'C:\\win\\x.js', 'a/../../b.js', '.git/config', 'node_modules/x/index.js', '.env', '.env.local', 'src//x.js', '~/x', 'a\0b']) assert.equal(safePath(bad), '', bad);
  assert.equal(safePath('./src\\ok.js'), 'src/ok.js'); assert.equal(safePath('src/.envrc.md'), 'src/.envrc.md');
});

test('parse: search/replace with plain path line, fenced, bold path, multiple blocks per file', () => {
  const ans = `Fix the operator.\n\nsrc/a.js\n<<<<<<< SEARCH\n  return a - b;\n=======\n  return a + b;\n>>>>>>> REPLACE\n\n**README.md**\n\`\`\`\n<<<<<<< SEARCH\n# hi\n=======\n# hello\n>>>>>>> REPLACE\n\`\`\`\n\n\`src/a.js\`\n<<<<<<< SEARCH\nmodule.exports = add;\n=======\nmodule.exports = { add };\n>>>>>>> REPLACE\n`;
  const p = parseAnswer(ans); assert.equal(p.edits.length, 2); assert.equal(p.edits[0].path, 'src/a.js'); assert.equal(p.edits[0].blocks.length, 2); assert.equal(p.edits[1].path, 'README.md'); assert.equal(p.explanation, 'Fix the operator.');
});

test('parse: full file forms (path line, info string, comment header); plain snippets ignored; unsafe rejected', () => {
  const ans = 'New files:\n\nsrc/new.js\n```js\nconsole.log(1);\n```\n\n```python title="tools/x.py"\nprint(1)\n```\n\n```js\n// file: lib/c.js\nexport const c = 1;\n```\n\nExample usage:\n```js\nfoo()\n```\n\n../evil.js\n```js\nboom\n```\n\n.env\n```\nSECRET=1\n```\n';
  const p = parseAnswer(ans); assert.deepEqual(p.edits.map((e) => e.path), ['src/new.js', 'tools/x.py', 'lib/c.js']); assert.equal(p.edits[2].content, 'export const c = 1;'); assert.equal(p.rejected.length, 2);
});

test('resolve: exact, trailing-space tolerant, indentation tolerant, ambiguous, missing, CRLF preserved', async () => {
  let p = parseAnswer('src/a.js\n<<<<<<< SEARCH\n  return a - b;\n=======\n  return a + b;\n>>>>>>> REPLACE\n'); let [r] = await resolveEdits(p, read);
  assert.equal(r.status, 'ok'); assert.ok(r.after.includes('a + b')); assert.equal(r.stats.add, 1); assert.equal(r.stats.del, 1);
  p = parseAnswer('src/a.js\n<<<<<<< SEARCH\nreturn a - b;   \n=======\nreturn a + b;\n>>>>>>> REPLACE\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'ok'); assert.ok(r.after.includes('  return a + b;'), 'reindented to file style: ' + JSON.stringify(r.after)); assert.equal(r.fuzzy, true);
  p = parseAnswer('src/dup.js\n<<<<<<< SEARCH\nfoo();\n=======\nbar();\n>>>>>>> REPLACE\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'error'); assert.match(r.errors[0].reason, /not unique/); assert.equal(r.after, r.before);
  p = parseAnswer('src/a.js\n<<<<<<< SEARCH\nnot there\n=======\nx\n>>>>>>> REPLACE\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'error'); assert.match(r.errors[0].reason, /not found/);
  p = parseAnswer('src/missing.js\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'error');
  p = parseAnswer('src/crlf.js\n<<<<<<< SEARCH\nlet y = 2;\n=======\nlet y = 3;\n>>>>>>> REPLACE\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'ok'); assert.equal(r.final, 'let x = 1;\r\nlet y = 3;\r\n');
  // partial: one good block + one bad block
  p = parseAnswer('src/a.js\n<<<<<<< SEARCH\n  return a - b;\n=======\n  return a + b;\n>>>>>>> REPLACE\n\nsrc/a.js\n<<<<<<< SEARCH\nnope\n=======\nx\n>>>>>>> REPLACE\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'partial'); assert.equal(r.errors.length, 1);
});

test('resolve: full-file replace and create; nochange detected', async () => {
  let p = parseAnswer('src/fresh.js\n```js\nexport default 1;\n```\n'); let [r] = await resolveEdits(p, read); assert.equal(r.exists, false); assert.equal(r.status, 'ok'); assert.equal(r.after, 'export default 1;\n');
  p = parseAnswer('README.md\n```md\n# hi\n```\n'); [r] = await resolveEdits(p, read); assert.equal(r.status, 'nochange');
});

test('applyBlock: empty search on empty file creates content', () => { assert.deepEqual(applyBlock('', '', 'hello'), { ok: true, text: 'hello' }); assert.equal(applyBlock('abc', '', 'x').ok, false); });

test('context: budget, mentions, excludes, binary, selection, ordering', async () => {
  const fs2 = { 'src/a.js': 'A'.repeat(30000), 'src/b.js': 'B'.repeat(30000), 'src/c.js': 'C'.repeat(30000), 'img.png': 'x\0y', '.env': 'SECRET=1' };
  const adapter = { read: async (p) => (p in fs2 ? fs2[p] : null), resolve: async (n) => (n === 'b.js' ? 'src/b.js' : null), active: { path: 'src/a.js', text: fs2['src/a.js'] }, selection: { path: 'src/a.js', startLine: 5, text: 'sel' }, openFiles: ['src/c.js', 'img.png', '.env'], attached: [] };
  const c = await buildContext({ prompt: 'look at @b.js and @.env and @img.png', adapter, budget: 60000 });
  assert.deepEqual(c.files.map((f) => f.path), ['src/b.js', 'src/a.js']); assert.ok(c.usedChars <= 60000);
  assert.ok(c.dropped.some((d) => d.path === '.env' && d.reason === 'excluded') && c.dropped.some((d) => d.reason === 'binary' || d.reason === 'budget'));
  assert.equal(c.selection.text, 'sel'); assert.ok(!/@b\.js/.test(c.prompt)); assert.deepEqual(mentions('see @src/x.ts, and @y.py.'), ['src/x.ts', 'y.py']);
  const tight = await buildContext({ prompt: 'x', adapter, budget: 35000 }); assert.ok(tight.files.some((f) => f.truncated) || tight.dropped.some((d) => d.reason === 'budget'));
});
