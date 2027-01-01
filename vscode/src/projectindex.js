'use strict';
// A small in-memory index of the workspace: for every text file its path words, the names it declares and its frequent identifiers.
// Used to pick the files a question is probably about. No network, no model: plain word matching weighted by rarity.
const STOP = new Set('the and for with this that from have has not are was were you your can could should would will into onto out all any add make get set use using how why what when where which who does did done into than then them they there here its our one two new old via per but about after before just also more most some such like want need please code file files function class method fix bug error issue change update write create'.split(' '));
const DECL = /(?:^|\s)(?:export\s+)?(?:async\s+)?(?:function\*?|class|interface|enum|type|def|fn|func|struct|trait|impl|module|namespace|const|let|var|public|private|protected|static|final)\s+([A-Za-z_$][\w$]{2,})/g;

function words(s) {
  const out = [];
  for (const part of String(s || '').split(/[^A-Za-z0-9]+/)) {
    if (!part) continue; const bits = part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(' ');
    for (const b of bits) if (b.length >= 3 && !STOP.has(b)) out.push(b);
  }
  return out;
}
const TEXT_EXT = /\.(js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|cs|cpp|c|h|hpp|php|swift|scala|sh|ps1|sql|html|css|scss|vue|svelte|json|yaml|yml|toml|md|txt|xml|gradle|lua|dart|r)$/i;

class ProjectIndex {
  constructor() { this.files = new Map(); this.df = new Map(); }
  get size() { return this.files.size; }
  clear() { this.files.clear(); this.df.clear(); }
  _unindex(e) { for (const t of e.all) { const n = (this.df.get(t) || 1) - 1; if (n <= 0) this.df.delete(t); else this.df.set(t, n); } }
  remove(path) { const e = this.files.get(path); if (e) { this._unindex(e); this.files.delete(path); } }
  set(path, text) {
    if (!TEXT_EXT.test(path)) return false; this.remove(path); text = String(text || '').slice(0, 200 * 1024);
    const pathW = new Set(words(path)); const sym = new Set(); let m; DECL.lastIndex = 0;
    while ((m = DECL.exec(text))) for (const w of words(m[1])) sym.add(w);
    const freq = new Map(); for (const w of words(text.slice(0, 60000))) freq.set(w, (freq.get(w) || 0) + 1);
    const body = new Set([...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 150).map((x) => x[0]));
    const all = new Set([...pathW, ...sym, ...body]); this.files.set(path, { path, pathW, sym, body, all, size: text.length });
    for (const t of all) this.df.set(t, (this.df.get(t) || 0) + 1);
    return true;
  }
  search(prompt, { max = 6, exclude, minScore = 2.5 } = {}) {
    const q = [...new Set(words(prompt))]; if (!q.length || !this.files.size) return [];
    const N = this.files.size; const idf = (t) => Math.log(1 + N / (this.df.get(t) || N));
    const res = [];
    for (const e of this.files.values()) {
      if (exclude && exclude.has(e.path)) continue; let score = 0, bodyHits = 0; const why = [];
      for (const t of q) {
        if (e.pathW.has(t)) { score += 3 * idf(t); why.push('name:' + t); }
        else if (e.sym.has(t)) { score += 2.5 * idf(t); why.push('defines:' + t); }
        else if (e.body.has(t)) { score += 1 * idf(t); bodyHits++; why.push('uses:' + t); }
      }
      if (score >= minScore || (bodyHits >= 2 && score >= 1.5)) res.push({ path: e.path, score: Math.round(score * 10) / 10, why: why.slice(0, 5) });
    }
    return res.sort((a, b) => b.score - a.score || a.path.length - b.path.length).slice(0, max);
  }
}
module.exports = { ProjectIndex, words, TEXT_EXT };
