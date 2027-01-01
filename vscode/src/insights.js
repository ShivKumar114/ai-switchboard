'use strict';
// Health scores for accounts and success statistics per provider and task kind. Pure functions: no clock, no I/O.
const { todayKey } = require('./util');

function healthScore(a, now = Date.now()) {
  const s = a.stats || {}; const done = (s.ok || 0) + (s.fail || 0);
  if (done < 3) return { score: null, grade: 'new', rate: null, avgMs: s.ok ? Math.round((s.ms || 0) / s.ok) : 0, samples: done };
  const rate = (s.ok || 0) / done; const avgMs = s.ok ? Math.round((s.ms || 0) / s.ok) : 0;
  const day = s.byDay && s.byDay[todayKey(now)]; const limitsToday = day ? day.limits || 0 : 0;
  let score = rate * 100 - Math.min(25, limitsToday * 5) - (avgMs > 30000 ? Math.min(15, Math.round((avgMs - 30000) / 4000)) : 0);
  if (a.health && a.health.state === 'error' && now - (a.health.at || 0) < 10 * 60e3) score -= 10;       // recent failure
  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, grade: score >= 80 ? 'good' : score >= 55 ? 'fair' : 'poor', rate: Math.round(rate * 100), avgMs, samples: done };
}

// history is newest first. Each entry lists its attempts, so a provider that failed before another answered is counted too.
function kindStats(history, { window = 60 } = {}) {
  const out = {}; let n = 0;
  for (const h of history || []) {
    if (n++ >= window) break; const kind = h.kind || 'chat';
    for (const at of h.attempts || []) {
      if (!at || !at.provider) continue; if (at.kind === 'limit' || at.kind === 'login' || at.kind === 'auth' || at.kind === 'bridge' || at.kind === 'setup') continue;   // not the provider's quality
      const e = ((out[kind] = out[kind] || {})[at.provider] = (out[kind] || {})[at.provider] || { n: 0, ok: 0, ms: 0 }); e.n++; if (at.ok) { e.ok++; e.ms += at.ms || 0; }
    }
  }
  return out;
}

// Reorder a provider list by observed success rate. Only providers with enough samples move, and only when the gap is clear,
// so a user's own order stays unless the data says otherwise. Returns { order, moves: [explanations] }.
function smartOrder(order, stats, { minSamples = 5, gap = 0.15 } = {}) {
  const rate = (p) => { const e = stats && stats[p]; return e && e.n >= minSamples ? (e.ok + 1) / (e.n + 2) : null; };
  const out = order.slice(); const moves = [];
  for (let pass = 0; pass < out.length; pass++) {
    let changed = false;
    for (let i = 0; i + 1 < out.length; i++) {
      const a = rate(out[i]), b = rate(out[i + 1]);
      if (a != null && b != null && b - a > gap) { moves.push(out[i + 1] + ' ahead of ' + out[i] + ' (' + Math.round(b * 100) + '% vs ' + Math.round(a * 100) + '%)'); [out[i], out[i + 1]] = [out[i + 1], out[i]]; changed = true; }
    }
    if (!changed) break;
  }
  return { order: out, moves: moves.slice(0, 6) };
}

module.exports = { healthScore, kindStats, smartOrder };
