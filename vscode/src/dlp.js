'use strict';
// Data-loss prevention for what leaves the computer: finds secrets (and optionally personal data) in a request,
// replaces them with stable placeholders, and puts the real values back into the answer so edits still apply.
// Findings never contain the value, only a kind and a count.

function entropy(s) { const f = {}; for (const c of s) f[c] = (f[c] || 0) + 1; let h = 0; for (const k in f) { const p = f[k] / s.length; h -= p * Math.log2(p); } return h; }
const PLACEHOLDER_WORDS = /^(?:x{3,}|\*{3,}|\.{3,}|<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|%[^%]+%|your[-_ ].*|changeme|change_me|example.*|placeholder|dummy|redacted|todo|null|none|undefined|true|false|process\.env.*|os\.environ.*|env\(.*|secret|password|token|test|sample|foo.*|bar.*)$/i;
function looksSecret(v) {
  if (!v || v.length < 8 || PLACEHOLDER_WORDS.test(v) || /\$\{|\{\{|<%|%>/.test(v)) return false;
  if (/^[./\\~]/.test(v) || /^[a-z]+:\/\/[^@]*$/i.test(v)) return false;                                      // a path or a plain URL
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(v)).length;
  return entropy(v) >= 2.8 || (v.length >= 16 && classes >= 3);
}
const highEntropy = (v) => v.length >= 20 && entropy(v) >= 3.0;
const luhn = (d) => { let s = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } s += n; alt = !alt; } return s % 10 === 0; };

// group: which capture group holds the sensitive value (0 = the whole match)
const SECRET_RULES = [
  { id: 'private-key', label: 'private key', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,12000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g },
  { id: 'aws-access-key', label: 'AWS access key', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA)[A-Z0-9]{16}\b/g },
  { id: 'github-token', label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})\b/g },
  { id: 'gitlab-token', label: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'slack-token', label: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: 'slack-webhook', label: 'Slack webhook', re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g },
  { id: 'google-api-key', label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'api-key', label: 'API key (sk-…)', re: /\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{20,}\b/g, validate: highEntropy },
  { id: 'stripe-key', label: 'Stripe key', re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { id: 'npm-token', label: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'jwt', label: 'JSON web token', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { id: 'bearer-token', label: 'bearer token', re: /\b[Bb]earer\s+([A-Za-z0-9._~+\/-]{20,}=*)/g, group: 1 },
  { id: 'url-password', label: 'password in a URL', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\/\s:@]+:([^\/\s@]{3,})@/gi, group: 1 },
  { id: 'secret-assignment', label: 'secret in an assignment', re: /\b[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]*\s*[:=]\s*(["'`])([^"'`\s]{8,200})\1/gi, group: 2, validate: looksSecret },
  { id: 'env-secret', label: 'secret in an env file', re: /^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY)[A-Z0-9_]*[ \t]*=[ \t]*([^\s#'"`][^\s#]{7,200})[ \t]*$/gm, group: 1, validate: looksSecret },
];
const PII_RULES = [
  { id: 'email', pii: 'email', label: 'email address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, validate: (v) => !/@(?:example|test|localhost)\b|^(?:noreply|no-reply)@/i.test(v) },
  { id: 'phone', pii: 'phone', label: 'phone number', re: /(?<![\w.:\/-])\+?\d[\d ().-]{7,18}\d(?![\w-])/g, validate: (v) => { const d = v.replace(/\D/g, ''); return d.length >= 9 && d.length <= 15 && (/[ ().-]/.test(v) || v[0] === '+') && !/^\d{4}-\d{2}-\d{2}/.test(v) && !/^\d+(\.\d+){2,3}$/.test(v); } },
  { id: 'card', pii: 'card', label: 'payment card number', re: /\b(?:\d[ -]?){13,19}\b/g, validate: (v) => { const d = v.replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && !/^(\d)\1+$/.test(d) && luhn(d); } },
  { id: 'aadhaar', pii: 'ids', label: 'Aadhaar number', re: /\b[2-9]\d{3}[ -]\d{4}[ -]\d{4}\b/g },
  { id: 'pan', pii: 'ids', label: 'PAN number', re: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g },
  { id: 'ssn', pii: 'ids', label: 'US SSN', re: /\b\d{3}-\d{2}-\d{4}\b/g },
];
const withIdx = (re) => new RegExp(re.source, re.flags.includes('d') ? re.flags : re.flags + 'd');
const COMPILED = SECRET_RULES.concat(PII_RULES).map((r) => Object.assign({}, r, { re: withIdx(r.re) }));

function defaults() { return { mode: 'redact', pii: { email: false, phone: false, card: true, ids: false }, custom: [], exemptLocal: true }; }
const MODES = ['off', 'warn', 'redact', 'block'];

// A pattern from the user. JavaScript regular expressions cannot be time-limited, so obviously dangerous shapes (nested repeats) are refused.
function compileCustom(c) {
  const name = String((c && c.name) || '').trim().slice(0, 40); const pat = String((c && c.pattern) || '');
  if (!name) throw new Error('Give the pattern a name.'); if (!pat || pat.length > 200) throw new Error('The pattern must be 1 to 200 characters.');
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pat) || /\(\?[=!<]/.test(pat) && pat.length > 120) throw new Error('This pattern could run very slowly (a repeat inside a repeat). Make it simpler.');
  let re; try { re = new RegExp(pat, 'gd' + (c.ignoreCase ? 'i' : '')); } catch (e) { throw new Error('The pattern is not a valid regular expression: ' + String(e.message).replace(/^Invalid regular expression: /, '').slice(0, 80)); }
  if (re.test('')) throw new Error('The pattern matches empty text, which would match everywhere.'); re.lastIndex = 0;
  return { id: 'custom:' + name, label: name, re, custom: true };
}
function sanitize(patch, base) {
  const out = JSON.parse(JSON.stringify(base || defaults())); patch = patch || {};
  if ('mode' in patch) { if (!MODES.includes(patch.mode)) throw new Error('Mode must be one of: ' + MODES.join(', ')); out.mode = patch.mode; }
  if (patch.pii && typeof patch.pii === 'object') for (const k of ['email', 'phone', 'card', 'ids']) if (k in patch.pii) out.pii[k] = !!patch.pii[k];
  if ('exemptLocal' in patch) out.exemptLocal = !!patch.exemptLocal;
  if (Array.isArray(patch.custom)) { if (patch.custom.length > 30) throw new Error('At most 30 custom patterns.'); out.custom = patch.custom.map((c) => { compileCustom(c); return { name: String(c.name).trim().slice(0, 40), pattern: String(c.pattern), ignoreCase: !!c.ignoreCase }; }); }
  return out;
}
function rulesFor(cfg) {
  const out = COMPILED.filter((r) => !r.pii || (cfg.pii && cfg.pii[r.pii]));
  for (const c of cfg.custom || []) { try { out.push(compileCustom(c)); } catch (e) { /* a broken saved pattern is skipped, not fatal */ } }
  return out;
}

// -> [{ id, label, start, end }]  (start/end = the part to replace; never contains the text itself)
function scan(text, cfg, rules) {
  text = String(text || ''); if (!text) return []; if (text.length > 4e6) text = text.slice(0, 4e6);
  rules = rules || rulesFor(cfg); const found = [];
  for (const r of rules) {
    r.re.lastIndex = 0; let m; let guard = 0;
    while ((m = r.re.exec(text)) && guard++ < 5000) {
      if (m[0] === '') { r.re.lastIndex++; continue; }
      const g = r.group || 0; const span = m.indices && m.indices[g]; if (!span) continue; const v = text.slice(span[0], span[1]);
      if (r.validate && !r.validate(v)) continue;
      found.push({ id: r.id, label: r.label, start: span[0], end: span[1] });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end); const out = [];
  for (const f of found) if (!out.length || f.start >= out[out.length - 1].end) out.push(f);
  return out;
}

class Protector {
  constructor(cfg) { this.cfg = Object.assign(defaults(), cfg || {}); this.rules = this.cfg.mode === 'off' ? [] : rulesFor(this.cfg); this.map = new Map(); this.byValue = new Map(); this.counters = {}; }
  _swap(text, report) {
    const hits = scan(text, this.cfg, this.rules); if (!hits.length) return text;
    for (const h of hits) { report.total++; report.byId[h.id] = (report.byId[h.id] || 0) + 1; report.labels[h.id] = h.label; }
    if (this.cfg.mode !== 'redact') return text;
    let out = '', at = 0;
    for (const h of hits) {
      const val = text.slice(h.start, h.end); const key = h.id + '\0' + val; let ph = this.byValue.get(key);
      if (!ph) { const n = (this.counters[h.id] = (this.counters[h.id] || 0) + 1); ph = '[REDACTED_' + h.id.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase() + '_' + n + ']'; this.byValue.set(key, ph); this.map.set(ph, val); }
      out += text.slice(at, h.start) + ph; at = h.end;
    }
    return out + text.slice(at);
  }
  // built: { system, messages[{role,content}] }. local = the destination is on this computer (nothing leaves it).
  protect(built, { local = false } = {}) {
    const report = { mode: this.cfg.mode, total: 0, byId: {}, labels: {}, local: !!local, blocked: false };
    if (this.cfg.mode === 'off' || (local && this.cfg.exemptLocal)) { report.skipped = true; return { built, report }; }
    const system = this._swap(built.system || '', report); const messages = (built.messages || []).map((m) => ({ role: m.role, content: this._swap(m.content, report) }));
    if (this.cfg.mode === 'block' && report.total) report.blocked = true;
    return { built: this.cfg.mode === 'redact' ? { system, messages } : built, report };
  }
  restore(text) { if (!this.map.size || !text) return text; return String(text).replace(/\[REDACTED_[A-Z0-9_]+_\d+\]/g, (p) => (this.map.has(p) ? this.map.get(p) : p)); }
  get redacted() { return this.map.size; }
}
function summarize(report) { return Object.keys(report.byId).map((id) => report.byId[id] + '× ' + (report.labels[id] || id)).join(', '); }

module.exports = { Protector, scan, sanitize, defaults, compileCustom, summarize, looksSecret, MODES, SECRET_RULES, PII_RULES };
