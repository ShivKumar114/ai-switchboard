'use strict';
// Decides which notifications are worth showing. Pure state machine: feed it the pool every few seconds, get events back.
class Alerts {
  constructor({ minGapMs = 60e3 } = {}) { this.minGap = minGapMs; this.state = { allLimited: new Set(), expired: new Set(), limited: new Set() }; this.lastAt = {}; }
  _ok(key, now) { if (now - (this.lastAt[key] || 0) < this.minGap) return false; this.lastAt[key] = now; return true; }
  // pool: { list(), status(a, now), summary(provider, now) }, providers: ids to watch, cfg: automation.alerts
  check(pool, providers, cfg, now = Date.now()) {
    const ev = []; if (!cfg || !cfg.enabled) { return ev; }
    for (const p of providers) {
      const accts = pool.list({ provider: p }); if (!accts.length) continue;
      const sm = pool.summary(p, now); const was = this.state.allLimited.has(p);
      const blocked = sm.ready === 0 && sm.limited > 0;
      if (blocked && !was) { this.state.allLimited.add(p); if (cfg.allLimited && this._ok('all:' + p, now)) ev.push({ type: 'allLimited', provider: p, nextReadyAt: sm.nextReadyAt, text: 'Every ' + p + ' account is at its limit' }); }
      else if (!blocked && was) { this.state.allLimited.delete(p); if (cfg.back && sm.ready > 0 && this._ok('back:' + p, now)) ev.push({ type: 'back', provider: p, text: p + ' has a ready account again' }); }
      for (const a of accts) {
        const exp = pool.status(a, now) === 'expired';
        if (exp && !this.state.expired.has(a.id)) { this.state.expired.add(a.id); if (cfg.expired && this._ok('exp:' + a.id, now)) ev.push({ type: 'expired', provider: p, accountId: a.id, label: a.label, text: 'Login expired: ' + (a.identity || a.label) }); }
        else if (!exp) this.state.expired.delete(a.id);
      }
    }
    return ev;
  }
}
module.exports = { Alerts };
