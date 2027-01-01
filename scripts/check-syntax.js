'use strict';
// Syntax-checks every JavaScript file and JSON manifest in the repo without any dependency.
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..'); const skip = new Set(['node_modules', '.git', 'dist']);
let bad = 0; let n = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (p.endsWith('.js')) { n++; const r = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' }); if (r.status !== 0) { bad++; console.error('SYNTAX ERROR ' + path.relative(root, p) + '\n' + r.stderr); } }
    else if (p.endsWith('.json')) { n++; try { JSON.parse(fs.readFileSync(p, 'utf8')); } catch (err) { bad++; console.error('INVALID JSON ' + path.relative(root, p) + ': ' + err.message); } }
  }
})(root);
console.log(n + ' files checked, ' + bad + ' problem(s)');
process.exit(bad ? 1 : 0);
