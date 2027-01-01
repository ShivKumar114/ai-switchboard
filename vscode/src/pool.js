'use strict';
const crypto = require('crypto');
const { uid, maskKey, todayKey } = require('./util');
const { PROVIDERS } = require('./providers/catalog');
const { quietUntil } = require('./quiet');
const { healthScore } = require('./insights');

const EDITABLE = ['label', 'enabled', 'priority', 'model', 'baseUrl', 'note', 'dailyCap', 'ctx'];

class AccountPool {
  constructor({ store, secrets, getSettings }) { this.store = store; this.secrets = secrets; this.getSettings = getSettings || (() => ({})); this.lastGood = {}; this.rr = {}; }

  _all() { return this.store.get('accounts', []); }
  _save() { this.store.set('accounts', this._all()); }
  maxPer() { return this.getSettings().maxAccountsPerProvider || 100; }
  get(id) { return this._all().find((a) => a.id === id) || null; }
  list(filter = {}) {
    return this._all().filter((a) => (!filter.provider || a.provider === filter.provider) && (!filter.kind || a.kind === filter.kind));
  }
  count(provider) { return this._all().filter((a) => a.provider === provider).length; }

  async add({ id, provider, kind, label, key, model, baseUrl, sid, priority, note, identity, plan }) {
    if (!PROVIDERS[provider]) throw new Error('Unknown provider: ' + provider);
    if (kind !== 'api' && kind !== 'web' && kind !== 'cli') throw new Error('kind must be api, web or cli');
    if (kind === 'cli' && !PROVIDERS[provider].cli) throw new Error(PROVIDERS[provider].name + ' has no command-line support');
    if (kind === 'api' && !PROVIDERS[provider].api) throw new Error(PROVIDERS[provider].name + ' has no API key support');
    if (id && this.get(id)) throw new Error('Account already exists');
    if (kind === 'web' && !PROVIDERS[provider].web) throw new Error(PROVIDERS[provider].name + ' has no web login support yet');
    if (this.count(provider) >= this.maxPer()) throw new Error('Limit of ' + this.maxPer() + ' accounts for ' + PROVIDERS[provider].name + ' reached');
    const acc = { id: id || uid('acc'), provider, kind, identity: identity || '', plan: plan || '', label: String(label || '').trim() || (PROVIDERS[provider].name + ' ' + (this.count(provider) + 1)), enabled: true, priority: Number.isFinite(+priority) ? +priority : 50, model: model || '', baseUrl: baseUrl || '', sid: sid || '', note: note || '', dailyCap: 0, createdAt: Date.now(), blockedUntil: 0, blockReason: '', expired: false, missing: false, health: { state: 'unknown', at: 0, note: '' }, stats: { uses: 0, ok: 0, fail: 0, limits: 0, tin: 0, tout: 0, last: 0, ms: 0, byDay: {} } };
    if (kind === 'api') {
      key = String(key || '').trim();
      if (PROVIDERS[provider].api.keyless && !key) {           // local or gateway endpoints that need no key (Ollama, vLLM, ...): identified by address + model
        const where = (acc.baseUrl || PROVIDERS[provider].api.baseUrl).replace(/\/$/, '').toLowerCase();
        if (this._all().some((a) => a.provider === provider && a.keyless && (a.baseUrl || PROVIDERS[provider].api.baseUrl).replace(/\/$/, '').toLowerCase() === where && (a.model || '') === (acc.model || ''))) throw new Error('This address and model are already saved');
        acc.keyless = true; acc.keyHash = ''; acc.keyMask = 'no key';
      } else {
        if (!key) throw new Error('API key is empty');
        const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
        if (this._all().some((a) => a.provider === provider && a.keyHash === hash)) throw new Error('This API key is already saved');
        acc.keyHash = hash; acc.keyMask = maskKey(key); await this.secrets.set('acct:' + acc.id, key);
      }
    }
    this._all().push(acc); this._save(); return acc;
  }

  // bulk paste: one per line, "key" or "label,key" or "label<TAB>key"
  async addKeys(provider, text) {
    const out = { added: 0, skipped: [], errors: [] };
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim(); if (!line || line.startsWith('#')) continue;
      const parts = line.split(/[,\t]/).map((s) => s.trim()).filter(Boolean);
      const key = parts.length > 1 ? parts[parts.length - 1] : parts[0]; const label = parts.length > 1 ? parts.slice(0, -1).join(' ') : '';
      try { await this.add({ provider, kind: 'api', key, label }); out.added++; } catch (e) { (/already saved/.test(e.message) ? out.skipped : out.errors).push(maskKey(key) + ': ' + e.message); if (/Limit of/.test(e.message)) break; }
    }
    return out;
  }

  update(id, patch) {
    const a = this.get(id); if (!a) throw new Error('Account not found');
    for (const k of EDITABLE) if (k in patch) a[k] = k === 'enabled' ? !!patch[k] : (k === 'priority' || k === 'dailyCap') ? Math.max(0, +patch[k] || 0) : k === 'ctx' ? (+patch[k] >= 512 ? Math.min(2000000, Math.floor(+patch[k])) : 0) : String(patch[k] == null ? '' : patch[k]).slice(0, 200);
    this._save(); return a;
  }
  async setKey(id, key) {
    const a = this.get(id); if (!a || a.kind !== 'api') throw new Error('Not an API account');
    key = String(key || '').trim(); if (!key) throw new Error('API key is empty');
    a.keyHash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16); a.keyMask = maskKey(key); a.expired = false; a.health = { state: 'unknown', at: 0, note: '' };
    await this.secrets.set('acct:' + id, key); this._save();
  }
  async key(id) { const a = this.get(id); if (a && a.keyless) return ''; return this.secrets.get('acct:' + id); }
  async remove(ids) {
    ids = [].concat(ids); const set = new Set(ids); const all = this._all();
    for (const a of all) if (set.has(a.id) && a.kind === 'api') await this.secrets.delete('acct:' + a.id);
    this.store.set('accounts', all.filter((a) => !set.has(a.id))); return ids.length;
  }
  setCapMany(filter, cap) { let n = 0; cap = Math.max(0, Math.min(100000, Math.round(+cap || 0))); for (const a of this.list(filter)) { a.dailyCap = cap; n++; } this._save(); return n; }
  setEnabledMany(filter, on) { let n = 0; for (const a of this.list(filter)) { a.enabled = !!on; n++; } this._save(); return n; }
  clearLimits(filter = {}) { let n = 0; for (const a of this.list(filter)) { if (a.blockedUntil) { a.blockedUntil = 0; a.blockReason = ''; n++; } } this._save(); return n; }
  async removeExpired(filter = {}) { const ids = this.list(filter).filter((a) => a.expired).map((a) => a.id); await this.remove(ids); return ids.length; }
  unexpire(id) { const a = this.get(id); if (a) { a.expired = false; a.blockedUntil = 0; a.blockReason = ''; a.health = { state: 'unknown', at: 0, note: '' }; this._save(); } }

  // ---- state transitions ----
  _day(a) { const k = todayKey(); a.stats.byDay = a.stats.byDay || {}; if (!a.stats.byDay[k]) { a.stats.byDay = { [k]: { uses: 0, ok: 0, limits: 0 } }; } return a.stats.byDay[k]; }
  begin(id) { const a = this.get(id); if (!a) return; a.stats.uses++; this._day(a).uses++; a.stats.last = Date.now(); this._save(); }
  success(id, usage, ms) { const a = this.get(id); if (!a) return; a.stats.ok++; this._day(a).ok++; a.stats.tin += (usage && usage.in) || 0; a.stats.tout += (usage && usage.out) || 0; a.stats.ms += ms || 0; a.expired = false; a.blockedUntil = 0; a.blockReason = ''; a.health = { state: 'ok', at: Date.now(), note: '' }; this.lastGood[a.provider] = a.id; this._save(); }
  failure(id, note) { const a = this.get(id); if (!a) return; a.stats.fail++; a.health = { state: 'error', at: Date.now(), note: String(note || '').slice(0, 160) }; this._save(); }
  limit(id, until, reason) { const a = this.get(id); if (!a) return; a.limitHitAt = Date.now(); a.stats.limits++; this._day(a).limits++; a.blockedUntil = until; a.blockReason = String(reason || 'limit').slice(0, 160); a.health = { state: 'limit', at: Date.now(), note: a.blockReason }; if (this.lastGood[a.provider] === id) delete this.lastGood[a.provider]; this._save(); }
  expire(id, note) { const a = this.get(id); if (!a) return; a.expired = true; a.health = { state: 'expired', at: Date.now(), note: String(note || 'login expired').slice(0, 160) }; if (this.lastGood[a.provider] === id) delete this.lastGood[a.provider]; this._save(); }

  // ---- availability ----
  status(a, now = Date.now()) {
    if (!a.enabled) return 'disabled';
    if (a.expired) return 'expired';
    if (a.kind === 'web' && a.missing) return 'offline';
    if (a.blockedUntil && a.blockedUntil > now) return 'limited';
    if (quietUntil(a, this.getSettings().quiet, now)) return 'quiet';
    if (a.dailyCap > 0 && (a.stats.byDay && a.stats.byDay[todayKey(now)] ? a.stats.byDay[todayKey(now)].uses : 0) >= a.dailyCap) return 'capped';
    return 'ready';
  }
  candidates(provider, { via = 'any', exclude, now = Date.now() } = {}) {
    const st = this.getSettings(); const strategy = st.strategy || 'sticky'; const preferWeb = st.preferWeb !== false;
    const list = this.list({ provider }).filter((a) => (via === 'any' || a.kind === via) && (!exclude || !exclude.has(a.id)) && this.status(a, now) === 'ready');
    const good = this.lastGood[provider];
    const today = (a) => (a.stats.byDay && a.stats.byDay[todayKey(now)] ? a.stats.byDay[todayKey(now)].uses : 0);
    list.sort((x, y) => {
      if (via === 'any' && x.kind !== y.kind) return (x.kind === 'web') === preferWeb ? -1 : 1;
      if (x.priority !== y.priority) return x.priority - y.priority;
      if (strategy === 'health') { const hx = healthScore(x, now).score, hy = healthScore(y, now).score; const sx = hx == null ? 70 : hx, sy = hy == null ? 70 : hy; if (sx !== sy) return sy - sx; return x.stats.last - y.stats.last; }
      if (strategy === 'sticky') return (y.id === good) - (x.id === good) || x.stats.last - y.stats.last;
      if (strategy === 'least') return today(x) - today(y) || x.stats.last - y.stats.last;
      return x.stats.last - y.stats.last;       // round: least recently used first
    });
    return list;
  }
  summary(provider, now = Date.now()) {
    const s = { total: 0, ready: 0, limited: 0, expired: 0, disabled: 0, offline: 0, capped: 0, quiet: 0, nextReadyAt: 0 };
    for (const a of this.list({ provider })) { s.total++; const k = this.status(a, now); s[k]++; const at = k === 'limited' ? a.blockedUntil : k === 'quiet' ? quietUntil(a, this.getSettings().quiet, now) : 0; if (at && (!s.nextReadyAt || at < s.nextReadyAt)) s.nextReadyAt = at; }
    return s;
  }

  // Merge sessions reported by the browser bridge into web accounts.
  syncWeb(sessions) {
    const seen = new Set(); let added = 0;
    for (const s of sessions || []) {
      if (!PROVIDERS[s.provider] || !s.sid) continue; seen.add(s.sid);
      let a = this._all().find((x) => x.kind === 'web' && x.sid === s.sid);
      if (!a) {
        if (this.count(s.provider) >= this.maxPer()) continue;
        a = { id: uid('acc'), provider: s.provider, kind: 'web', label: s.label || (PROVIDERS[s.provider].name + ' web'), enabled: true, priority: 40, model: '', baseUrl: '', sid: s.sid, note: '', dailyCap: 0, createdAt: Date.now(), blockedUntil: 0, blockReason: '', expired: false, missing: false, health: { state: 'unknown', at: 0, note: '' }, stats: { uses: 0, ok: 0, fail: 0, limits: 0, tin: 0, tout: 0, last: 0, ms: 0, byDay: {} } };
        this._all().push(a); added++;
      }
      a.missing = false; if (s.label && !a.labelEdited) a.label = a.label || s.label; if (s.identity) a.identity = s.identity;
      if (s.state === 'expired') { a.expired = true; a.health = { state: 'expired', at: Date.now(), note: s.note || 'login expired' }; }
      else if (s.state === 'ok') { a.expired = false; if (a.health.state !== 'limit') a.health = { state: 'ok', at: Date.now(), note: '' }; }
    }
    for (const a of this._all()) if (a.kind === 'web' && !seen.has(a.sid)) a.missing = true;
    this._save(); return added;
  }

  publicView(a, now = Date.now()) {
    return { id: a.id, provider: a.provider, kind: a.kind, label: a.label, enabled: a.enabled, priority: a.priority, model: a.model, baseUrl: a.baseUrl, note: a.note, dailyCap: a.dailyCap, ctx: a.ctx || 0, keyless: !!a.keyless, keyMask: a.keyMask || '', identity: a.identity || '', plan: a.plan || '', limitHitAt: a.limitHitAt || 0, status: this.status(a, now), quietUntil: quietUntil(a, this.getSettings().quiet, now), score: healthScore(a, now), blockedUntil: a.blockedUntil, blockReason: a.blockReason, health: a.health, stats: { uses: a.stats.uses, ok: a.stats.ok, fail: a.stats.fail, limits: a.stats.limits, tin: a.stats.tin, tout: a.stats.tout, last: a.stats.last, avgMs: a.stats.ok ? Math.round(a.stats.ms / a.stats.ok) : 0, today: (a.stats.byDay && a.stats.byDay[todayKey(now)]) || { uses: 0, ok: 0, limits: 0 } } };
  }
  exportConfig() { return this._all().filter((a) => a.kind !== 'cli').map((a) => ({ provider: a.provider, kind: a.kind, label: a.label, enabled: a.enabled, priority: a.priority, model: a.model, baseUrl: a.baseUrl, note: a.note, dailyCap: a.dailyCap })); }
}
module.exports = { AccountPool };
