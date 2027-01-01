'use strict';
// Host-side wiring for: custom endpoints + Ollama, privacy filter (DLP), audit log, proxy / CA.
// Everything is stored in the user's own storage and is NOT part of the settings export (an imported
// endpoint or proxy could otherwise route someone's prompts somewhere they never chose).
const path = require('path');
const { PROVIDERS, registerCustom, unregisterCustom, clearCustom, isCustom, MAX_CUSTOM } = require('./providers/catalog');
const { listOllamaModels } = require('./providers/api');
const { defaults: dlpDefaults, sanitize: dlpSanitize, Protector, summarize } = require('./dlp');
const { Audit } = require('./audit');
const { makeFetch, resolve: netResolve } = require('./net');
const { redact } = require('./util');

function createPrivacy({ store, vscode, post, toast, dlog, baseDir, fetchImpl, pool, router }) {
  const audit = new Audit({ dir: baseDir ? path.join(baseDir, 'audit') : '' });
  let netFetch = null, netErr = '';

  const getDlp = () => { try { return dlpSanitize(store.get('dlp', {}), dlpDefaults()); } catch (e) { return dlpDefaults(); } };
  const auditOptions = () => Object.assign({ enabled: true, includePaths: true }, store.get('audit', {}));
  const netCfg = () => Object.assign({ proxy: '', noProxy: '', caFile: '', strictSSL: true }, store.get('network', {}));
  const vsProxy = () => { try { return (vscode.workspace.getConfiguration('http').get('proxy') || '').trim(); } catch (e) { return ''; } };

  function rebuildFetch() {
    netErr = '';
    if (fetchImpl) { netFetch = fetchImpl; return; }             // tests inject their own
    try {
      const c = netCfg(); const r = netResolve({ proxy: c.proxy || vsProxy(), noProxy: c.noProxy, caFile: c.caFile, strictSSL: c.strictSSL });
      netFetch = makeFetch(r);
    } catch (e) { netErr = redact(e.message); netFetch = globalThis.fetch; if (toast) toast('warn', 'Network settings not used: ' + netErr); }
  }
  const getFetch = () => { if (!netFetch) rebuildFetch(); return netFetch; };

  function loadCustom() {
    clearCustom(); const list = store.get('customProviders', []) || []; const ok = [];
    for (const d of list) { try { ok.push(registerCustom(d, ok)); } catch (e) { dlog && dlog('warn', 'custom endpoint skipped: ' + e.message); } }
    return ok;
  }
  const customList = () => (store.get('customProviders', []) || []).filter((d) => isCustom(d.id));

  function state() {
    const st = audit.stats();
    return {
      dlp: Object.assign({}, getDlp()),
      network: Object.assign({}, netCfg(), { effectiveProxy: netResolve({ proxy: netCfg().proxy || vsProxy(), noProxy: netCfg().noProxy, caFile: netCfg().caFile }).proxy ? 'on' : 'off', error: netErr }),
      audit: Object.assign({}, auditOptions(), { entries: st.entries || 0, bytes: st.bytes || 0, dir: audit.dir || '' }),
      custom: customList().map((d) => ({ id: d.id, name: d.name, style: d.style, baseUrl: d.baseUrl, models: d.models, default: d.default, ctx: d.ctx, authType: d.auth.type, keyless: d.keyless, color: d.color })),
      maxCustom: MAX_CUSTOM,
    };
  }

  async function handle(m) {
    switch (m.t) {
      case 'custom.add': {
        const list = store.get('customProviders', []) || [];
        const v = registerCustom(m.def || {}, list); store.set('customProviders', list.concat([v]));
        router && router.routes(); toast('ok', 'Added endpoint ' + v.name + '. Now add an account for it in the Accounts tab.'); return true;
      }
      case 'custom.remove': {
        const id = String(m.id || ''); if (!isCustom(id)) throw new Error('That is not a custom endpoint.');
        const used = pool.list().filter((a) => a.provider === id).map((a) => a.id);
        if (used.length) await pool.remove(used);
        unregisterCustom(id); store.set('customProviders', (store.get('customProviders', []) || []).filter((d) => d.id !== id));
        toast('ok', 'Removed endpoint' + (used.length ? ' and its ' + used.length + ' account(s)' : '')); return true;
      }
      case 'ollama.detect': {
        const prov = PROVIDERS[m.provider || 'ollama']; if (!prov || !prov.api || prov.api.style !== 'ollama') throw new Error('Pick an Ollama endpoint.');
        const base = String(m.baseUrl || '').trim() || prov.api.baseUrl;
        try {
          const r = await listOllamaModels({ baseUrl: base, key: String(m.key || ''), fetchImpl: getFetch(), timeoutMs: 6000, cfg: prov.api });
          post({ t: 'ollamaModels', provider: m.provider || 'ollama', baseUrl: base, ok: true, models: r.models, ctxMax: r.ctxMax || {} });
        } catch (e) { post({ t: 'ollamaModels', provider: m.provider || 'ollama', baseUrl: base, ok: false, error: redact(e.message) }); }
        return true;
      }
      case 'dlp.set': { const next = dlpSanitize(m.patch || {}, getDlp()); store.set('dlp', next); toast('ok', 'Privacy settings saved'); return true; }
      case 'dlp.test': {
        const prot = new Protector(Object.assign({}, getDlp(), m.patch && m.patch.mode ? { mode: m.patch.mode } : {})); const text = String(m.text || '').slice(0, 20000);
        const r = prot.protect({ system: '', messages: [{ role: 'user', content: text }] }, { local: false });
        post({ t: 'dlpPreview', ok: true, mode: r.report.mode, blocked: !!r.report.blocked, total: r.report.total, summary: r.report.total ? summarize(r.report) : '', text: r.report.blocked ? '' : r.built.messages[0].content });
        return true;
      }
      case 'audit.set': { const cur = auditOptions(); store.set('audit', { enabled: m.enabled != null ? !!m.enabled : cur.enabled, includePaths: m.includePaths != null ? !!m.includePaths : cur.includePaths }); return true; }
      case 'audit.clear': { const n = audit.clear(); toast('ok', 'Cleared ' + n + ' audit file(s)'); return true; }
      case 'audit.open': {
        const rows = audit.tail(Number(m.n) || 50); post({ t: 'auditTail', rows }); return true;
      }
      case 'net.set': {
        const p = m.patch || {}; const cur = netCfg(); const next = {
          proxy: 'proxy' in p ? String(p.proxy || '').trim().slice(0, 300) : cur.proxy, noProxy: 'noProxy' in p ? String(p.noProxy || '').trim().slice(0, 500) : cur.noProxy,
          caFile: 'caFile' in p ? String(p.caFile || '').trim().slice(0, 500) : cur.caFile, strictSSL: 'strictSSL' in p ? !!p.strictSSL : cur.strictSSL };
        if (next.proxy) { try { require('./net').parseProxy(next.proxy); } catch (e) { throw new Error('Proxy address: ' + e.message); } }
        if (next.caFile) { try { require('./net').readCa(next.caFile); } catch (e) { throw new Error('Certificate file: ' + e.message); } }
        store.set('network', next); rebuildFetch(); toast(netErr ? 'warn' : 'ok', netErr ? 'Saved, but: ' + netErr : 'Network settings saved'); return true;
      }
      case 'net.test': {
        const url = String(m.url || '').trim(); if (!/^https?:\/\//i.test(url)) throw new Error('Enter a full address such as https://api.deepseek.com');
        const t0 = Date.now(); const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 10000);
        try { const r = await getFetch()(url, { method: 'GET', signal: ac.signal }); post({ t: 'netTest', ok: true, status: r.status, ms: Date.now() - t0, url }); }
        catch (e) { post({ t: 'netTest', ok: false, error: redact(e.message || String(e)), ms: Date.now() - t0, url }); } finally { clearTimeout(to); }
        return true;
      }
      default: return false;
    }
  }
  return { getFetch, getDlp, audit, auditOptions, state, handle, loadCustom, rebuildFetch };
}
module.exports = { createPrivacy };
