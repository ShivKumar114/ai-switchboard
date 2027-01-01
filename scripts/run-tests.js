'use strict';
// Runs every tests/*.test.js with the built-in node test runner. Works the same on Windows, macOS and Linux (no shell globbing).
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const dir = path.join(__dirname, '..', 'tests');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(dir, f));
const r = spawnSync(process.execPath, ['--test', '--test-timeout=60000', ...files], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
