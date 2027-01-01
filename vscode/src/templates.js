'use strict';
// Prompt templates with {{variables}}. Built-ins are always there; user templates live in the store.
const { uid } = require('./util');
const VARS = ['selection', 'file', 'language', 'filename', 'clipboard'];
const BUILTIN = [
  { id: 'b-explain', name: 'Explain selection', kind: 'explain', prompt: 'Explain what this code does, step by step, and point out anything surprising:\n\n{{selection}}', builtin: true },
  { id: 'b-tests', name: 'Write tests for this file', kind: 'test', prompt: 'Write thorough unit tests for {{file}}. Use the test framework already used in this project. Cover normal cases, edge cases and errors.', builtin: true },
  { id: 'b-bugs', name: 'Find bugs in selection', kind: 'review', prompt: 'Review this {{language}} code for real bugs and risky spots. Give file, line and a one-line fix idea for each:\n\n{{selection}}', builtin: true },
  { id: 'b-docs', name: 'Add docstrings', kind: 'docs', prompt: 'Add clear documentation comments to the functions in {{file}}. Do not change behaviour.', builtin: true },
  { id: 'b-refactor', name: 'Simplify selection', kind: 'refactor', prompt: 'Simplify this code without changing what it does. Keep the public interface:\n\n{{selection}}', builtin: true },
  { id: 'b-perf', name: 'Find slow parts', kind: 'review', prompt: 'Look at {{file}} for performance problems (extra loops, repeated work, blocking calls). Suggest the changes with the biggest effect first.', builtin: true },
];
const used = (p) => [...new Set([...String(p).matchAll(/\{\{\s*([a-z]+)\s*\}\}/g)].map((m) => m[1]))].filter((v) => VARS.includes(v));
function clean(t, existing) {
  const name = String((t && t.name) || '').trim().slice(0, 60); const prompt = String((t && t.prompt) || '').slice(0, 8000);
  if (!name) throw new Error('Template needs a name'); if (!prompt.trim()) throw new Error('Template needs text');
  return { id: (t && t.id && /^t_[0-9a-f]{12}$/.test(t.id) && t.id) || uid('t'), name, prompt, kind: ['auto', 'code', 'fix', 'refactor', 'review', 'explain', 'test', 'docs', 'chat'].includes(t && t.kind) ? t.kind : 'auto', builtin: false, vars: used(prompt) };
}
function list(userList) { return BUILTIN.map((b) => Object.assign({ vars: used(b.prompt) }, b)).concat((userList || []).map((t) => Object.assign({ vars: used(t.prompt) }, t))); }
function render(t, vars) {
  const missing = []; const v = vars || {};
  const prompt = String(t.prompt).replace(/\{\{\s*([a-z]+)\s*\}\}/g, (all, name) => { if (!VARS.includes(name)) return all; const val = v[name]; if (val == null || val === '') { if (!missing.includes(name)) missing.push(name); return '(' + name + ' not available)'; } return String(val); });
  return { prompt, missing };
}
function upsert(userList, t) { const c = clean(t); const out = (userList || []).filter((x) => x.id !== c.id); if (out.length >= 100) throw new Error('At most 100 templates'); out.push(c); return { list: out, saved: c }; }
module.exports = { BUILTIN, VARS, clean, list, render, upsert };
