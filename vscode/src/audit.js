'use strict';
// Local, append-only record of what was SENT and where. Metadata only: never prompt text, answers, keys or tokens.
const fs = require('fs'); const path = require('path'); const { redact } = require('./util');
const FIELDS = ['task', 'kind', 'action', 'provider', 'account', 'via', 'model', 'host', 'ok', 'error', 'chars', 'tokens', 'files', 'dlp', 'trim', 'ms'];
const clip = (v) => (typeof v === 'string' ? redact(v).slice(0, 200) : v);

class Audit {
  constructor({ dir, maxBytes = 5 * 1024 * 1024, keep = 3, now = () => Date.now() } = {}) { this.dir = dir; this.maxBytes = maxBytes; this.keep = keep; this.now = now; }
  get file() { return path.join(this.dir, 'audit.jsonl'); }
  record(entry, { includePaths = true } = {}) {
    if (!this.dir) return false;
    try {
      const e = { ts: new Date(this.now()).toISOString() };
      for (const k of FIELDS) if (entry[k] !== undefined) e[k] = k === 'files' ? (includePaths ? (entry.files || []).slice(0, 200).map(clip) : (entry.files || []).length) : (entry[k] && typeof entry[k] === 'object' ? JSON.parse(JSON.stringify(entry[k])) : clip(entry[k]));
      fs.mkdirSync(this.dir, { recursive: true }); this._rotate(); fs.appendFileSync(this.file, JSON.stringify(e) + '\n'); return true;
    } catch (err) { return false; }          // auditing must never break a task
  }
  _rotate() {
    let size = 0; try { size = fs.statSync(this.file).size; } catch (e) { return; } if (size < this.maxBytes) return;
    for (let i = this.keep - 1; i >= 1; i--) { try { fs.renameSync(path.join(this.dir, 'audit.' + i + '.jsonl'), path.join(this.dir, 'audit.' + (i + 1) + '.jsonl')); } catch (e) {} }
    try { fs.renameSync(this.file, path.join(this.dir, 'audit.1.jsonl')); } catch (e) {}
    try { fs.unlinkSync(path.join(this.dir, 'audit.' + (this.keep + 1) + '.jsonl')); } catch (e) {}
  }
  _files() { try { return fs.readdirSync(this.dir).filter((f) => /^audit(\.\d+)?\.jsonl$/.test(f)).map((f) => path.join(this.dir, f)); } catch (e) { return []; } }
  stats() { let bytes = 0, entries = 0; for (const f of this._files()) { try { bytes += fs.statSync(f).size; entries += fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length; } catch (e) {} } return { bytes, entries, file: this.file }; }
  tail(n = 50) { let lines = []; try { lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean); } catch (e) {} return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean); }
  clear() { let n = 0; for (const f of this._files()) { try { fs.unlinkSync(f); n++; } catch (e) {} } return n; }
}
module.exports = { Audit, FIELDS };
