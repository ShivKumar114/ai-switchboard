'use strict';
const { safePath, DEFAULT_EXCLUDES } = require('./apply');
const MAX_FILE = 200 * 1024;

const MENTION = '(^|\\s)@(\\.?[\\w./\\\\\\-]+\\.[A-Za-z0-9]{1,10}|\\.[A-Za-z][\\w.\\-]*)';
function mentions(prompt) { const out = []; const re = new RegExp(MENTION + '\\b', 'g'); let m; while ((m = re.exec(prompt))) out.push(m[2].replace(/\\/g, '/')); return [...new Set(out)]; }
function stripMentions(prompt) { return prompt.replace(new RegExp(MENTION + '\\b', 'g'), '$1$2'); }

// adapter: { read(path)->string|null, resolve(name)->path|null, active:{path,text}|null, selection:{path,text,startLine}|null, openFiles:[path], attached:[path] }
async function buildContext({ prompt, adapter, budget = 60000, excludes = DEFAULT_EXCLUDES, includeOpen = true }) {
  const files = []; const dropped = []; let used = 0; const seen = new Set();
  const take = async (path, why, text) => {
    const p = safePath(path, excludes); if (!p) { dropped.push({ path, reason: 'excluded' }); return; }
    if (seen.has(p)) return; seen.add(p);
    let content = text != null ? text : await adapter.read(p); if (content == null) { dropped.push({ path: p, reason: 'not found' }); return; }
    if (content.includes('\0')) { dropped.push({ path: p, reason: 'binary' }); return; }
    let truncated = false; if (content.length > MAX_FILE) { content = content.slice(0, MAX_FILE); truncated = true; }
    const left = budget - used; if (left < 800) { dropped.push({ path: p, reason: 'budget' }); return; }
    if (content.length > left) { content = content.slice(0, left); truncated = true; }
    used += content.length; files.push({ path: p, content, truncated, why });
  };
  for (const a of adapter.attached || []) await take(a, 'attached');
  for (const m of mentions(prompt)) { const p = (await adapter.resolve(m)) || m; await take(p, 'mentioned'); }
  if (adapter.selection && adapter.selection.path) await take(adapter.selection.path, 'selection-file', adapter.active && adapter.active.path === adapter.selection.path ? adapter.active.text : undefined);
  if (adapter.active && adapter.active.path) await take(adapter.active.path, 'active', adapter.active.text);
  if (includeOpen) for (const o of adapter.openFiles || []) { if (budget - used < 4000) break; await take(o, 'open'); }
  const sel = adapter.selection && adapter.selection.text ? { path: adapter.selection.path, startLine: adapter.selection.startLine, text: adapter.selection.text.slice(0, 20000) } : null;
  return { files, selection: sel, usedChars: used, dropped, prompt: stripMentions(prompt) };
}
module.exports = { buildContext, mentions, stripMentions };
