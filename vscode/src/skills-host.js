'use strict';
// Messages from the Skills tab. Everything stays on this computer except the GitHub requests the user asks for.
const fs = require('fs'); const path = require('path');
const { parseSkillText, discover, fetchSkillFile, hash, MAX_IMPORT_AT_ONCE, MAX_SKILL_CHARS } = require('./skills');
const { redact } = require('./util');

function createSkillsHost({ skills, vscode, post, toast, getFetch, pushState }) {
  const srcOf = (c) => ({ type: 'github', owner: c.owner, repo: c.repo, ref: c.ref, path: c.path, url: 'https://github.com/' + c.owner + '/' + c.repo + '/blob/' + c.ref + '/' + c.path, fetchedAt: Date.now(), hash: '', license: c.license || '' });
  async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

  async function handle(m) {
    switch (m.t) {
      case 'skill.get': { const s = skills.get(String(m.id || '')); if (!s) throw new Error('That skill no longer exists.'); post({ t: 'skillView', id: s.id, name: s.name, content: s.content, builtin: !!s.builtin }); return true; }
      case 'skill.save': {
        const p = m.skill || {}; if (p.id) { skills.update(p.id, { name: p.name, description: p.description, content: p.content, kinds: p.kinds }); toast('ok', 'Saved'); }
        else { const s = skills.add({ name: p.name, description: p.description, content: p.content, kinds: p.kinds, enabled: !!p.enabled }); toast('ok', 'Added "' + s.name + '"' + (s.enabled ? '' : '. Switch it on in the list to use it.')); }
        post({ t: 'skillSaved' }); return true;
      }
      case 'skill.toggle': skills.update(String(m.id), { enabled: !!m.enabled }); return true;
      case 'skill.bulk': { const n = skills.setEnabled((Array.isArray(m.ids) ? m.ids : []).map(String), !!m.enabled); toast('ok', (m.enabled ? 'Switched on ' : 'Switched off ') + n + ' skill' + (n === 1 ? '' : 's')); return true; }
      case 'skill.copy': { const s = skills.copy(String(m.id)); toast('ok', 'Copied as "' + s.name + '". You can edit it now.'); return true; }
      case 'skill.delete': { if (skills.remove(String(m.id))) toast('ok', 'Removed'); return true; }
      case 'skill.budget': { const b = skills.setBudget(m.n); toast('ok', 'Skills may use up to ' + b + ' characters per task'); return true; }
      case 'skill.refresh': {
        try { const r = await skills.refresh(String(m.id), getFetch()); toast('ok', r.changed ? 'Updated from GitHub' : 'Already up to date'); if (r.changed) post({ t: 'skillView', id: r.skill.id, name: r.skill.name, content: r.skill.content, builtin: false, stale: true }); }
        catch (e) { toast('err', redact(e.message)); } return true;
      }
      case 'skill.discover': {
        try {
          const r = await discover(String(m.url || ''), getFetch()); const have = skills.all().filter((s) => s.source);
          const items = r.items.map((it) => Object.assign({}, it, { already: have.some((s) => s.source.owner === r.owner && s.source.repo === r.repo && s.source.path === it.path) }));
          post({ t: 'skillCandidates', ok: true, url: String(m.url || ''), owner: r.owner, repo: r.repo, ref: r.ref, info: r.info, truncated: r.truncated, items });
        } catch (e) { post({ t: 'skillCandidates', ok: false, url: String(m.url || ''), error: redact(e.message) }); }
        return true;
      }
      case 'skill.import': {
        const paths = [...new Set((Array.isArray(m.paths) ? m.paths : []).map(String))].slice(0, MAX_IMPORT_AT_ONCE); if (!paths.length) throw new Error('Tick at least one skill.');
        const c = { owner: String(m.owner), repo: String(m.repo), ref: String(m.ref), license: String((m.info && m.info.license) || '') }; const f = getFetch();
        const res = await pool(paths, 4, async (p) => {
          try {
            const text = await fetchSkillFile(c.owner, c.repo, c.ref, p, f); const parsed = parseSkillText(text, p.split('/').slice(-2)[0] && /skill\.md$/i.test(p) ? p.split('/').slice(-2)[0] : p.split('/').pop());
            const source = Object.assign(srcOf(Object.assign({}, c, { path: p })), { hash: hash(parsed.content) });
            skills.add({ name: parsed.name, description: parsed.description, content: parsed.content, kinds: [], enabled: false, source, parsed: true }); return { path: p, ok: true };
          } catch (e) { return { path: p, ok: false, error: redact(e.message), skipped: /already saved/.test(e.message) }; }
        });
        const ok = res.filter((x) => x.ok).length, skipped = res.filter((x) => x.skipped).length, failed = res.filter((x) => !x.ok && !x.skipped);
        post({ t: 'skillImported', ok, skipped, failed }); toast(failed.length && !ok ? 'err' : 'ok', 'Imported ' + ok + ' skill' + (ok === 1 ? '' : 's') + (skipped ? ', ' + skipped + ' already saved' : '') + (failed.length ? ', ' + failed.length + ' failed' : '') + (ok ? '. They are off until you switch them on.' : '')); return true;
      }
      case 'skill.importFile': {
        const pick = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { 'Markdown or text': ['md', 'markdown', 'txt'] }, openLabel: 'Add as skill' }); if (!pick || !pick.length) return true;
        let ok = 0; const bad = [];
        for (const u of pick.slice(0, 20)) { try { const st = fs.statSync(u.fsPath); if (st.size > MAX_SKILL_CHARS * 3) throw new Error('Too large.'); const p = parseSkillText(fs.readFileSync(u.fsPath, 'utf8'), path.basename(u.fsPath)); skills.add({ name: p.name, description: p.description, content: p.content, kinds: [], enabled: false, parsed: true }); ok++; } catch (e) { bad.push(path.basename(u.fsPath) + ': ' + redact(e.message)); } }
        toast(bad.length && !ok ? 'err' : 'ok', 'Added ' + ok + ' file' + (ok === 1 ? '' : 's') + (bad.length ? '. ' + bad.join('; ') : '. Switch them on in the list to use them.')); return true;
      }
      case 'mode.save': { const x = skills.saveMode(m.mode || {}); toast('ok', 'Saved mode "' + x.name + '"'); post({ t: 'modeSaved', id: x.id }); return true; }
      case 'mode.delete': { if (skills.removeMode(String(m.id))) toast('ok', 'Removed'); return true; }
      default: return false;
    }
  }
  return { handle };
}
module.exports = { createSkillsHost };
