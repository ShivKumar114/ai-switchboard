'use strict';
// Runs the user's own check command (tests, build, lint) after edits. The command is typed by the user in Settings and must be
// confirmed once; it runs in the workspace folder with a time limit and its output is capped and redacted.
const { spawn } = require('child_process');
const { redact } = require('./util');
const { killTree } = require('./codex');
const MAX_OUT = 24000;

function runVerify({ command, cwd, timeoutSec = 120, signal, spawnImpl = spawn, env = process.env }) {
  return new Promise((resolve) => {
    const t0 = Date.now(); let out = '', done = false, timedOut = false, p, tm = null;
    const finish = (r) => { if (done) return; done = true; clearTimeout(tm); resolve(Object.assign({ ms: Date.now() - t0, command }, r)); };
    if (!command || !String(command).trim()) return finish({ ok: false, code: -1, error: 'No command set', output: '' });
    try { p = spawnImpl(command, { cwd, shell: true, env, windowsHide: true, detached: process.platform !== 'win32' }); } catch (e) { return finish({ ok: false, code: -1, error: redact(e.message), output: '' }); }
    const add = (b) => { out += b.toString('utf8'); if (out.length > MAX_OUT * 2) out = out.slice(-MAX_OUT * 2); };
    if (p.stdout) p.stdout.on('data', add); if (p.stderr) p.stderr.on('data', add);
    tm = setTimeout(() => { timedOut = true; try { killTree(p); } catch (_) { /* gone */ } }, Math.max(5, timeoutSec) * 1000);
    if (signal) signal.addEventListener('abort', () => { try { killTree(p); } catch (_) { /* gone */ } finish({ ok: false, code: -1, cancelled: true, output: tail(out) }); }, { once: true });
    p.on('error', (e) => finish({ ok: false, code: -1, error: redact(e.message), output: tail(out) }));
    p.on('close', (code) => finish({ ok: code === 0 && !timedOut, code: code == null ? -1 : code, timedOut, output: tail(out) }));
  });
}
const tail = (s) => redact(String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd().slice(-MAX_OUT));
module.exports = { runVerify, MAX_OUT };
