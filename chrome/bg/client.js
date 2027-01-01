// Talks to the VS Code extension's local bridge (127.0.0.1, bearer token).
const SBC = { base: '', ok: false, lastError: '', lastOkAt: 0 };
async function sbCfg() { const o = await chrome.storage.local.get(['cfg']); return Object.assign({}, SB_DEFAULTS, o.cfg || {}); }
async function sbSetCfg(patch) { const c = Object.assign(await sbCfg(), patch); await chrome.storage.local.set({ cfg: c }); return c; }

async function sbFetch(path, opts) {
  const cfg = await sbCfg(); if (!cfg.token) throw new Error('Not paired: open the popup and paste the token');
  const o = Object.assign({ method: 'GET' }, opts || {});
  o.headers = Object.assign({ authorization: 'Bearer ' + cfg.token }, o.headers || {});
  if (o.body && typeof o.body !== 'string') { o.body = JSON.stringify(o.body); o.headers['content-type'] = 'application/json'; }
  const r = await fetch(SBC.base + path, o);
  if (r.status === 401) { SBC.ok = false; throw new Error('Token rejected (re-copy it from VS Code)'); }
  return r;
}
// The bridge tries 10 ports from the configured one; find which answers with our token.
async function sbFindBridge() {
  const cfg = await sbCfg(); if (!cfg.token) { SBC.ok = false; SBC.lastError = 'Not paired'; return false; }
  if (SBC.base) { try { const r = await sbFetch('/v1/ping', { signal: AbortSignal.timeout(2500) }); if (r.ok) return true; } catch (e) {} }
  for (let p = cfg.port; p < cfg.port + 10; p++) {
    SBC.base = 'http://127.0.0.1:' + p;
    try { const r = await fetch(SBC.base + '/v1/ping', { headers: { authorization: 'Bearer ' + cfg.token }, signal: AbortSignal.timeout(1500) }); if (r.ok) { SBC.lastError = ''; return true; } if (r.status === 401) { SBC.lastError = 'Token rejected (re-copy it from VS Code)'; } } catch (e) {}
  }
  SBC.base = ''; if (!SBC.lastError) SBC.lastError = 'VS Code bridge not found (is VS Code open?)'; return false;
}
const sbPost = (path, body) => sbFetch(path, { method: 'POST', body }).then((r) => r.json().catch(() => ({})));
