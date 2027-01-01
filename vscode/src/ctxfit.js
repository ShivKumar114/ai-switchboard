'use strict';
// Fits a request into a model's context window. Pure functions, no vscode. Sizes are estimates (no tokenizer): ~3.5 characters per token is deliberately a little pessimistic for code.
const CHARS_PER_TOKEN = 3.5;
const estTokens = (s) => Math.ceil(String(s || '').length / CHARS_PER_TOKEN);

// How many input tokens we allow. Keeps ~10% slack for estimate error and room for the answer (up to 2048 tokens, or a quarter of a small window).
function inputBudget(windowTokens, shrink = 1) {
  const w = Math.floor((+windowTokens || 0) * shrink); if (w <= 0) return 0;
  const reserve = Math.min(2048, Math.floor(w * 0.25));
  return Math.max(256, Math.floor(w * 0.9) - reserve);
}
function middleCut(text, maxChars, what = 'the model\'s context window') {
  text = String(text || ''); if (text.length <= maxChars) return text;
  maxChars = Math.max(200, maxChars); const head = Math.floor(maxChars * 0.6), tail = maxChars - head;
  return text.slice(0, head) + '\n… [' + (text.length - maxChars) + ' characters trimmed to fit ' + what + '] …\n' + text.slice(text.length - tail);
}
const RANK = { open: 0, attached: 1, mentioned: 1, 'selection-file': 2, active: 3 };

// fixed: text that is always sent (instructions). Returns the (possibly smaller) context and history plus a report of what was cut.
function fitTask({ fixed = '', prompt = '', context = null, history = [], budget }) {
  const files = ((context && context.files) || []).map((f) => Object.assign({}, f));
  let sel = context && context.selection ? Object.assign({}, context.selection) : null;
  let hist = (history || []).map((h) => ({ role: h.role, content: h.content }));
  let p = String(prompt || '');
  const size = () => estTokens(fixed) + estTokens(p) + hist.reduce((n, h) => n + estTokens(h.content) + 4, 0) + files.reduce((n, f) => n + estTokens(f.content) + estTokens(f.path) + 12, 0) + (sel ? estTokens(sel.text) + 20 : 0);
  const before = size();
  const trim = { before, after: before, droppedTurns: 0, droppedFiles: [], truncatedFiles: [], truncatedSelection: false, truncatedPrompt: false, budget };
  const result = () => { trim.after = size(); return { context: context ? Object.assign({}, context, { files, selection: sel }) : context, history: hist, prompt: p, trim, trimmed: trim.after < before || trim.truncatedPrompt }; };
  if (!budget || before <= budget) return { context, history: history || [], prompt: p, trim, trimmed: false };

  while (size() > budget && hist.length > 2) { hist.splice(0, 2); trim.droppedTurns += 2; }                   // droppedTurns counts messages                        // 1. oldest conversation first
  if (size() <= budget) return result();
  for (;;) {                                                                                                      // 2. files the editor merely had open, biggest first
    const i = files.map((f, k) => [f, k]).filter(([f]) => (RANK[f.why] == null ? 0 : RANK[f.why]) === 0).sort((a, b) => b[0].content.length - a[0].content.length)[0];
    if (!i || size() <= budget) break; trim.droppedFiles.push(files[i[1]].path); files.splice(i[1], 1);
  }
  if (size() <= budget) return result();
  const rest = () => size() - files.reduce((n, f) => n + estTokens(f.content) + estTokens(f.path) + 12, 0);       // 3. cut what is left evenly, head and tail
  while (files.length && Math.floor((budget - rest()) / files.length) - 12 < 300) {                               //    too little room for every file: drop the least important
    const k = files.map((f, j) => [f, j]).sort((a, b) => ((RANK[a[0].why] || 0) - (RANK[b[0].why] || 0)) || b[0].content.length - a[0].content.length)[0][1]; trim.droppedFiles.push(files[k].path); files.splice(k, 1);
  }
  if (files.length) {
    const share = Math.floor((budget - rest()) / files.length) - 12;
    for (const f of files) if (estTokens(f.content) > share) { f.content = middleCut(f.content, Math.floor(share * CHARS_PER_TOKEN)); f.truncated = true; trim.truncatedFiles.push(f.path); }
  }
  if (size() <= budget) return result();
  while (hist.length) { const n = Math.min(2, hist.length); hist.splice(0, n); trim.droppedTurns += n; if (size() <= budget) return result(); }   // 4. all earlier conversation
  if (sel) { const room = Math.max(300, budget - (size() - estTokens(sel.text))); sel.text = middleCut(sel.text, Math.floor(room * CHARS_PER_TOKEN)); trim.truncatedSelection = true; if (size() <= budget) return result(); }
  const room = Math.max(200, budget - (size() - estTokens(p))); p = middleCut(p, Math.floor(room * CHARS_PER_TOKEN)); trim.truncatedPrompt = true;   // 5. last resort: the question itself
  return result();
}

// For requests that arrive ready-made (the local API used by Cline, Roo, Continue, Aider): drop the oldest turns, then cut the biggest message.
function fitMessages({ system = '', messages = [], budget }) {
  let list = messages.map((m) => ({ role: m.role, content: m.content })); const sz = () => estTokens(system) + list.reduce((n, m) => n + estTokens(m.content) + 4, 0);
  const before = sz(); const trim = { before, after: before, droppedTurns: 0, droppedFiles: [], truncatedFiles: [], truncatedSelection: false, truncatedPrompt: false, budget };
  if (!budget || before <= budget) return { messages, trim, trimmed: false };
  while (sz() > budget && list.length > 1) { list.shift(); trim.droppedTurns++; }
  while (list.length > 1 && list[0].role !== 'user') { list.shift(); trim.droppedTurns++; }
  if (sz() > budget) { const last = list[list.length - 1]; const room = Math.max(200, budget - (sz() - estTokens(last.content))); last.content = middleCut(last.content, Math.floor(room * CHARS_PER_TOKEN)); trim.truncatedPrompt = true; }
  trim.after = sz(); return { messages: list, trim, trimmed: true };
}
function describeTrim(t) {
  const bits = []; if (t.droppedTurns) bits.push('left out ' + t.droppedTurns + ' earlier message' + (t.droppedTurns > 1 ? 's' : ''));
  if (t.droppedFiles.length) bits.push('dropped ' + t.droppedFiles.length + ' file' + (t.droppedFiles.length > 1 ? 's' : '') + ' (' + t.droppedFiles.slice(0, 3).join(', ') + (t.droppedFiles.length > 3 ? ', …' : '') + ')');
  if (t.truncatedFiles.length) bits.push('shortened ' + t.truncatedFiles.length + ' file' + (t.truncatedFiles.length > 1 ? 's' : ''));
  if (t.truncatedSelection) bits.push('shortened the selection'); if (t.truncatedPrompt) bits.push('shortened the question itself');
  return bits.join(', ') || 'nothing';
}
module.exports = { estTokens, inputBudget, middleCut, fitTask, fitMessages, describeTrim, CHARS_PER_TOKEN };
