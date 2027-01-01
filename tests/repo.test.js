'use strict';
// Repository hygiene: things that silently rot in an open-source project.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..'); const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const pkg = JSON.parse(read('vscode/package.json'));

test('version agrees across package.json, host.js and the changelog', () => {
  assert.match(read('vscode/src/host.js'), new RegExp("VERSION = '" + pkg.version.replace(/\./g, '\\.') + "'"));
  assert.match(read('vscode/CHANGELOG.md'), new RegExp('^## ' + pkg.version.replace(/\./g, '\\.') + '\\b', 'm'));
});
test('every contributed command is registered by the extension', () => {
  const src = read('vscode/extension.js');
  for (const c of pkg.contributes.commands) assert.ok(src.includes("'" + c.command + "'"), 'not registered: ' + c.command);
});
test('settings that choose a program or a port cannot be set by a repository', () => {
  const props = pkg.contributes.configuration.properties;
  for (const k of ['switchboard.codex.path', 'switchboard.bridge.port']) assert.equal(props[k].scope, 'machine', k + ' must be machine-scoped');
});
test('workspace trust is declared', () => {
  assert.ok(pkg.capabilities && pkg.capabilities.untrustedWorkspaces);
});
test('the two LICENSE files are identical', () => {
  assert.equal(read('LICENSE'), read('vscode/LICENSE.txt'));
});
test('no developer-machine paths or secrets in source, docs or tests', () => {
  const bad = []; const rx = /\/home\/claude|C:\\Users\\|sk-[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY/;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(js|py|json|md|txt|yml|yaml|html|css)$/.test(e.name) || e.name === 'repo.test.js') continue;
      // lines that exercise the redaction code on purpose contain fake keys
      if (fs.readFileSync(p, 'utf8').split('\n').some((l) => rx.test(l) && !/redact\(|fake-secret-fixture/.test(l))) bad.push(path.relative(root, p));
    }
  })(root);
  assert.deepEqual(bad, []);
});
test('the extension has no runtime dependencies', () => {
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
});
