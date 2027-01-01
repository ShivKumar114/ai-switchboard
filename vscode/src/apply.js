'use strict';
// Turns a model answer into safe, reviewable file edits. Pure functions: no vscode, no fs.
const DEFAULT_EXCLUDES = ['node_modules', '.git', 'dist', 'build', '.next', 'venv', '__pycache__', '.env', '.env.local'];

function cleanPath(line) {
  let s = String(line || '').trim();
  s = s.replace(/^#{1,6}\s*/, '').replace(/^\*\*|\*\*$/g, '').replace(/^`+|`+$/g, '').replace(/^(file(path|name)?|path)\s*[:=]\s*/i, '').replace(/[:：]\s*$/, '').replace(/^`+|`+$/g, '').trim();
  s = s.replace(/^["']|["']$/g, '');
  if (!s || s.length > 200 || /\s/.test(s) && !/^[\w .\-\/\\()@\[\]+]+$/.test(s)) return '';
  if (!/[\w]\.[A-Za-z0-9]{1,10}$/.test(s) && !/\//.test(s) && !/^\.[A-Za-z0-9_.\-]+$/.test(s)) return '';
  return s;
}
// Returns normalized relative path or '' when unsafe.
function safePath(p, excludes = DEFAULT_EXCLUDES) {
  let s = String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!s || s.includes('\0') || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.startsWith('~')) return '';
  const parts = s.split('/'); if (parts.some((x) => x === '..' || x === '' )) return '';
  for (const ex of excludes) { const e = String(ex).replace(/^\.?\//, '').replace(/\/$/, ''); if (!e) continue; if (parts.some((x) => x === e) || (e.includes('*') && new RegExp('^' + e.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(parts[parts.length - 1]))) return ''; if (e.startsWith('.env') && parts[parts.length - 1].startsWith(e + '.')) return ''; }
  return parts.join('/');
}

const RE_SEARCH = /^\s*<{5,9}\s*SEARCH\s*$/; const RE_DIV = /^\s*={5,9}\s*$/; const RE_REPL = /^\s*>{5,9}\s*REPLACE\s*$/; const RE_FENCE = /^\s*(`{3,}|~{3,})\s*([^\n]*)$/;

function parseAnswer(text, { excludes } = {}) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n'); const used = new Array(lines.length).fill(false);
  const edits = []; const byPath = new Map(); const rejected = [];
  const pushSR = (path, search, replace) => {
    const safe = safePath(path, excludes); if (!safe) { rejected.push({ path, reason: 'unsafe or excluded path' }); return; }
    let e = byPath.get(safe); if (!e) { e = { id: 'e' + (edits.length + 1), path: safe, type: 'patch', blocks: [] }; byPath.set(safe, e); edits.push(e); }
    e.blocks.push({ search, replace });
  };
  // 1) SEARCH/REPLACE blocks
  for (let i = 0; i < lines.length; i++) {
    if (!RE_SEARCH.test(lines[i])) continue;
    let j = i - 1; while (j >= 0 && !lines[j].trim()) j--; let fenced = false;
    if (j >= 0 && RE_FENCE.test(lines[j]) && !RE_FENCE.exec(lines[j])[2].trim().match(/[\w]\.[\w]+$|\//)) { fenced = true; j--; while (j >= 0 && !lines[j].trim()) j--; }
    let path = j >= 0 ? cleanPath(lines[j]) : '';
    if (!path && j >= 0) { const m = RE_FENCE.exec(lines[j]); if (m) path = cleanPath(m[2].replace(/^\w+[:\s]+/, '')); }
    let k = i + 1; const search = []; while (k < lines.length && !RE_DIV.test(lines[k])) { search.push(lines[k]); k++; }
    if (k >= lines.length) continue; k++; const repl = []; while (k < lines.length && !RE_REPL.test(lines[k])) { repl.push(lines[k]); k++; }
    if (k >= lines.length) continue;
    if (!path) { rejected.push({ path: '', reason: 'SEARCH block without a file path' }); }
    else pushSR(path, search.join('\n'), repl.join('\n'));
    if (fenced) { let c = k + 1; while (c < lines.length && !lines[c].trim()) c++; if (c < lines.length && /^\s*(`{3,}|~{3,})\s*$/.test(lines[c])) k = c; }
    for (let x = Math.max(0, j); x <= k; x++) used[x] = true;
    i = k;
  }
  // 2) full-file fenced blocks that carry a path
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue; const m = RE_FENCE.exec(lines[i]); if (!m) continue;
    const fence = m[1]; const info = m[2].trim(); let k = i + 1; const body = [];
    while (k < lines.length && !(new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[k]))) { body.push(lines[k]); k++; }
    if (k >= lines.length) break;
    let path = ''; const im = info.match(/(?:^|\s)(?:title|file|path|filename)=["']?([^"'\s]+)["']?/i) || info.match(/^\w+[:\s]\s*([^\s]+\.[A-Za-z0-9]+)$/);
    if (im) path = cleanPath(im[1]);
    let pathLine = -1;
    if (!path) { let j = i - 1; while (j >= 0 && !lines[j].trim()) j--; if (j >= 0 && !used[j]) { path = cleanPath(lines[j]); if (path) pathLine = j; } }
    if (!path && body.length) { const fm = body[0].match(/^\s*(?:\/\/|#|--|\/\*|<!--)\s*(?:file|path|filename)\s*[:=]\s*(\S+)/i); if (fm) { path = cleanPath(fm[1].replace(/\*\/|-->$/, '')); body.shift(); } }
    if (path) {
      const safe = safePath(path, excludes);
      if (!safe) rejected.push({ path, reason: 'unsafe or excluded path' });
      else { const prev = byPath.get(safe); if (prev && prev.type === 'patch') rejected.push({ path: safe, reason: 'both patch and full content given; patch kept' }); else if (prev) prev.content = body.join('\n'); else { const e = { id: 'e' + (edits.length + 1), path: safe, type: 'full', content: body.join('\n'), lang: info.split(/[\s:]/)[0] }; byPath.set(safe, e); edits.push(e); } }
    }
    for (let x = pathLine >= 0 ? pathLine : i; x <= k; x++) used[x] = true; i = k;
  }
  const explanation = lines.filter((_, i) => !used[i]).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { explanation, edits, rejected };
}

// ---- matching ----
const eolOf = (s) => (/\r\n/.test(s) ? '\r\n' : '\n'); const toLF = (s) => s.replace(/\r\n/g, '\n');
function countOcc(h, n) { if (!n) return 0; let c = 0, i = 0; while ((i = h.indexOf(n, i)) >= 0) { c++; i += n.length || 1; } return c; }
function applyBlock(text, search, replace) {
  if (!search.trim()) return text.trim() === '' ? { ok: true, text: replace } : { ok: false, reason: 'empty SEARCH on a non-empty file' };
  const n = countOcc(text, search);
  if (n === 1) { const i = text.indexOf(search); return { ok: true, text: text.slice(0, i) + replace + text.slice(i + search.length) }; }
  if (n > 1) return { ok: false, reason: 'SEARCH text appears ' + n + ' times; not unique' };
  const L = text.split('\n'), S = search.split('\n'); while (S.length && !S[S.length - 1].trim()) S.pop(); while (S.length && !S[0].trim()) S.shift();
  const norm = (a, strip) => (strip ? a.trim() : a.replace(/[ \t]+$/, ''));
  for (const strip of [false, true]) {
    const hits = []; for (let i = 0; i + S.length <= L.length; i++) { let ok = true; for (let j = 0; j < S.length; j++) if (norm(L[i + j], strip) !== norm(S[j], strip)) { ok = false; break; } if (ok) hits.push(i); }
    if (hits.length === 1) {
      const i = hits[0]; let R = replace.split('\n');
      if (strip) { const ind = (L[i].match(/^\s*/) || [''])[0]; const sInd = (S[0].match(/^\s*/) || [''])[0]; R = R.map((l) => (l.trim() ? (l.startsWith(sInd) ? ind + l.slice(sInd.length) : ind + l.trimStart()) : l)); }
      return { ok: true, text: L.slice(0, i).concat(R, L.slice(i + S.length)).join('\n'), fuzzy: true };
    }
    if (hits.length > 1) return { ok: false, reason: 'SEARCH text appears ' + hits.length + ' times (ignoring whitespace); not unique' };
  }
  return { ok: false, reason: 'SEARCH text not found in the file' };
}

function diffStats(a, b) {
  const A = a.split('\n'), B = b.split('\n'); if (a === b) return { add: 0, del: 0, hunks: [] };
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length, eb = B.length; while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const del = A.slice(s, ea), add = B.slice(s, eb);
  // refine with a line multiset so moved/unchanged lines inside the window aren't counted twice
  const cnt = new Map(); for (const l of del) cnt.set(l, (cnt.get(l) || 0) + 1); let common = 0; for (const l of add) if (cnt.get(l) > 0) { cnt.set(l, cnt.get(l) - 1); common++; }
  return { add: add.length - common, del: del.length - common, hunks: [{ startLine: s + 1, removed: del.slice(0, 40), added: add.slice(0, 40), truncated: del.length > 40 || add.length > 40 }] };
}

// Compute the result of every edit against current file contents. read(path) -> string | null
async function resolveEdits(parsed, read) {
  const out = [];
  for (const e of parsed.edits) {
    const raw = await read(e.path); const exists = raw != null; const eol = exists ? eolOf(raw) : '\n'; const before = exists ? toLF(raw) : '';
    const r = { id: e.id, path: e.path, exists, type: e.type, errors: [], status: 'ok', before, after: before };
    if (e.type === 'full') { r.after = toLF(e.content); if (!/\n$/.test(r.after) && (!exists || /\n$/.test(before))) r.after += '\n'; }
    else {
      let cur = before;
      e.blocks.forEach((b, i) => { const x = applyBlock(cur, toLF(b.search), toLF(b.replace)); if (x.ok) { cur = x.text; if (x.fuzzy) r.fuzzy = true; } else r.errors.push({ block: i + 1, reason: x.reason }); });
      r.after = cur; if (!exists && e.blocks.some((b) => b.search.trim())) { r.errors.push({ block: 0, reason: 'file does not exist; use the full-file format to create it' }); }
    }
    r.status = r.errors.length ? (r.errors.length < (e.blocks ? e.blocks.length : 1) && r.after !== r.before ? 'partial' : 'error') : (r.after === r.before ? 'nochange' : 'ok');
    r.eol = eol; r.stats = diffStats(r.before, r.after); r.final = eol === '\r\n' ? r.after.replace(/\n/g, '\r\n') : r.after;
    out.push(r);
  }
  return out;
}
module.exports = { parseAnswer, resolveEdits, safePath, applyBlock, diffStats, DEFAULT_EXCLUDES };
