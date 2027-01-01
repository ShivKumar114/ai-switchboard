'use strict';
// Pure helpers for the task pipeline: auto-apply policy, fix prompts, review and compare prompts, step plans.

// Which edits may be applied without asking. mode 'ask' applies nothing; 'small' only small, clean edits; 'all' every clean edit.
function autoApplyDecision(edits, policy) {
  const hold = [], apply = []; const p = policy || {}; const mode = p.mode || 'ask';
  const usable = (edits || []).filter((r) => r.status === 'ok' || r.status === 'partial');
  if (mode === 'ask') return { apply: [], hold: (edits || []).map((r) => ({ id: r.id, path: r.path, reason: 'auto-apply is off' })) };
  let total = 0;
  for (const r of edits || []) {
    const lines = (r.stats ? r.stats.add + r.stats.del : 0);
    if (r.status === 'nochange') continue;
    if (r.status !== 'ok') { hold.push({ id: r.id, path: r.path, reason: r.status === 'partial' ? 'only some blocks matched' : 'edit does not match the file' }); continue; }
    if (mode === 'small') {
      if (r.fuzzy) { hold.push({ id: r.id, path: r.path, reason: 'matched loosely (whitespace)' }); continue; }
      if (!r.exists && !p.allowNewFiles) { hold.push({ id: r.id, path: r.path, reason: 'creates a new file' }); continue; }
      if (r.exists && r.type === 'full' && lines > p.maxChangedLines) { hold.push({ id: r.id, path: r.path, reason: 'rewrites the whole file (' + lines + ' lines)' }); continue; }
      if (lines > p.maxChangedLines) { hold.push({ id: r.id, path: r.path, reason: lines + ' changed lines (limit ' + p.maxChangedLines + ')' }); continue; }
    }
    apply.push(r); total += lines;
  }
  if (mode === 'small' && apply.length > (p.maxFiles || 3)) { for (const r of apply.splice(0)) hold.push({ id: r.id, path: r.path, reason: 'more than ' + (p.maxFiles || 3) + ' files at once' }); }
  if (mode === 'small' && total > p.maxChangedLines * Math.max(1, p.maxFiles || 3)) { for (const r of apply.splice(0)) hold.push({ id: r.id, path: r.path, reason: 'too many changes in total' }); }
  return { apply: apply.map((r) => r.id), hold, usable: usable.length };
}

// Prompt sent back to the AI when the user's check command fails.
function fixPrompt({ command, output, round, maxRounds, original }) {
  return 'The edits you gave were applied, then I ran `' + command + '` and it FAILED (attempt ' + round + ' of ' + (maxRounds + 1) + ').\n\nOriginal request:\n' + String(original || '').slice(0, 1500) + '\n\nCommand output (end of it):\n```\n' + String(output || '').slice(-6000) + '\n```\n\nFix the problem with the smallest change. Use the same SEARCH/REPLACE or full-file format. The files shown are their CURRENT content.';
}

// A second model reads the first answer.
function reviewPrompt({ original, answer }) {
  return 'Another AI answered the request below. Review its answer critically: bugs, missed cases, wrong assumptions, style problems. If it is good, say so briefly.\nIf you find real problems, give corrected edit blocks in the same SEARCH/REPLACE format; otherwise give no edit blocks.\n\n<request>\n' + String(original || '').slice(0, 4000) + '\n</request>\n\n<answer>\n' + String(answer || '').slice(0, 24000) + '\n</answer>';
}

// Ask the AI to split a big task. The reply must be a JSON list; anything else falls back to one step.
function planPrompt(original, max = 6) {
  return 'Split this task into at most ' + max + ' small, ordered steps. Each step must be doable on its own and touch few files. Reply with ONLY a JSON array of strings, no prose, no code fence.\n\nTask:\n' + String(original || '').slice(0, 4000);
}
function parseSteps(text, max = 6) {
  const m = String(text || '').match(/\[[\s\S]*\]/); if (!m) return [];
  try { const a = JSON.parse(m[0]); if (!Array.isArray(a)) return []; return a.map((x) => (typeof x === 'string' ? x : x && (x.step || x.title || x.task || ''))).map((x) => String(x || '').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 3).slice(0, max); } catch (_) { return []; }
}
function stepPrompt(step, i, n, original, done) {
  return 'Overall task: ' + String(original || '').slice(0, 1500) + '\n\nYou are doing step ' + (i + 1) + ' of ' + n + ': ' + step + (done && done.length ? '\n\nAlready done:\n' + done.map((d, k) => (k + 1) + '. ' + d).join('\n') : '') + '\n\nDo only this step. The files shown are their CURRENT content.';
}
module.exports = { autoApplyDecision, fixPrompt, reviewPrompt, planPrompt, parseSteps, stepPrompt };
