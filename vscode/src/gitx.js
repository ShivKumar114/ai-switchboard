'use strict';
// Small, safe git helpers. No shell: arguments are passed as an array. Never pushes, never forces, never touches files the task did not change.
const { execFile } = require('child_process');

function git(args, cwd, { timeoutMs = 15000, execImpl = execFile } = {}) {
  return new Promise((resolve) => {
    try { execImpl('git', args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }) }, (err, out, errOut) => resolve({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(out || ''), err: String(errOut || (err && err.message) || '') })); }
    catch (e) { resolve({ ok: false, code: -1, out: '', err: e.message }); }
  });
}
const safePathArg = (p) => typeof p === 'string' && p && !p.startsWith('-') && !p.includes('\0') && !/^([a-zA-Z]:)?[\\/]/.test(p) && !p.split(/[\\/]/).includes('..');
const slug = (s) => String(s || 'task').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'task';

async function status(cwd, o) {
  const top = await git(['rev-parse', '--show-toplevel'], cwd, o); if (!top.ok) return { isRepo: false, error: /not a git repository/i.test(top.err) ? 'not a git repository' : (top.err || 'git not available').split('\n')[0] };
  const br = await git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd, o); const st = await git(['status', '--porcelain'], cwd, o);
  const files = st.out.split('\n').filter(Boolean).map((l) => ({ flag: l.slice(0, 2).trim(), path: l.slice(3).replace(/^"|"$/g, '') }));
  return { isRepo: true, root: top.out.trim(), branch: br.out.trim(), detached: br.out.trim() === 'HEAD', dirty: files.length, files: files.slice(0, 200) };
}

// Creates and switches to a new branch from the current commit. Uncommitted changes travel with the checkout (git does that itself).
async function createBranch(cwd, prefix, prompt, o) {
  const base = (String(prefix || 'switchboard/').replace(/[^A-Za-z0-9._\/-]/g, '') || 'switchboard/') + slug(prompt);
  for (let i = 0; i < 20; i++) {
    const name = i ? base + '-' + (i + 1) : base;
    const ok = await git(['check-ref-format', '--branch', name], cwd, o); if (!ok.ok) return { ok: false, error: 'invalid branch name' };
    const ex = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + name], cwd, o); if (ex.ok) continue;
    const r = await git(['checkout', '-b', name], cwd, o); return r.ok ? { ok: true, name } : { ok: false, error: r.err.split('\n')[0] };
  }
  return { ok: false, error: 'could not find a free branch name' };
}
async function diffFor(cwd, paths, o) { const ps = (paths || []).filter(safePathArg); if (!ps.length) return ''; const r = await git(['diff', 'HEAD', '--no-color', '-U2', '--'].concat(ps), cwd, o); return r.out.slice(0, 20000); }
async function commit(cwd, message, paths, o) {
  const ps = (paths || []).filter(safePathArg); if (!ps.length) return { ok: false, error: 'no files to commit' }; const msg = String(message || '').trim().slice(0, 2000); if (!msg) return { ok: false, error: 'empty commit message' };
  const add = await git(['add', '--'].concat(ps), cwd, o); if (!add.ok) return { ok: false, error: add.err.split('\n')[0] };
  const r = await git(['commit', '-m', msg, '--only', '--'].concat(ps), cwd, o); if (!r.ok) return { ok: false, error: (r.err || r.out).split('\n').find(Boolean) || 'commit failed' };
  const h = await git(['rev-parse', '--short', 'HEAD'], cwd, o); return { ok: true, hash: h.out.trim() };
}
function commitPrompt(diff, task) {
  return 'Write a git commit message for this change. First line: imperative summary, at most 60 characters. Then a blank line and at most 3 short bullet points. Reply with ONLY the message, no quotes, no code fence.\n\nTask that caused it: ' + String(task || '').slice(0, 300) + '\n\n```diff\n' + diff + '\n```';
}
function cleanMessage(t) {
  const lines = String(t || '').replace(/^```[a-z]*\n?|```$/gm, '').trim().split('\n'); const unq = (s) => s.replace(/^["'`]+|["'`]+$/g, '').trim();
  if (lines.length) { lines[0] = unq(lines[0]); lines[lines.length - 1] = unq(lines[lines.length - 1]); }
  return lines.join('\n').trim().slice(0, 1500);
}
module.exports = { git, status, createBranch, diffFor, commit, commitPrompt, cleanMessage, slug, safePathArg };
