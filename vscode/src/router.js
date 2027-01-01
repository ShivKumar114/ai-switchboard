'use strict';
const { PROVIDERS, TASK_KINDS, DEFAULT_ROUTES } = require('./providers/catalog');
const { smartOrder } = require('./insights');

function classify(text) {
  const t = String(text || '').toLowerCase();
  const has = (re) => re.test(t);
  if (has(/\b(unit tests?|write tests?|test cases?|pytest|jest|vitest|coverage|mock)\b/)) return 'test';
  if (has(/\b(fix|bug|error|exception|traceback|stack ?trace|fails?|failing|crash(es|ed)?|broken|doesn'?t work|not working|undefined is not|cannot read)\b/)) return 'fix';
  if (has(/\b(refactor|clean ?up|simplif(y|ied)|restructure|rename|optimi[sz]e|dedupe|extract (a )?(function|method|class))\b/)) return 'refactor';
  if (has(/\b(review|audit|code smell|security issue|find (bugs|issues|problems)|any (bugs|issues))\b/)) return 'review';
  if (has(/\b(explain|what does|how does|why does|walk me through|understand|what is this)\b/)) return 'explain';
  if (has(/\b(docstring|jsdoc|readme|document (this|the)|add comments?|changelog)\b/)) return 'docs';
  if (has(/\b(write|implement|create|add|build|generate|make|function|class|endpoint|component|script)\b/)) return 'code';
  return 'chat';
}

class Router {
  constructor(store) { this.store = store; }
  routes() {
    const saved = this.store.get('routes', null) || {};
    const out = {};
    for (const k of Object.keys(TASK_KINDS)) {
      const base = (saved[k] && saved[k].length ? saved[k] : DEFAULT_ROUTES[k]).filter((p) => PROVIDERS[p]);
      for (const p of Object.keys(PROVIDERS)) if (!base.includes(p)) base.push(p);       // any provider added later still works as a last resort
      out[k] = base;
    }
    return out;
  }
  setRoute(kind, order) {
    if (!TASK_KINDS[kind]) throw new Error('Unknown task kind');
    const saved = Object.assign({}, this.store.get('routes', null) || {}); saved[kind] = [...new Set(order)].filter((p) => PROVIDERS[p]); this.store.set('routes', saved);
  }
  explain(kind, smart) { const base = this.routes()[kind] || []; return smart && smart.stats ? smartOrder(base, smart.stats[kind] || {}, smart) : { order: base, moves: [] }; }
  resetRoutes() { this.store.set('routes', {}); }
  // Order in which providers are tried for one task.
  plan(kind, { provider, fallback = true, smart } = {}) {
    let order = this.routes()[kind] || this.routes().chat;
    if (smart && smart.stats && !(provider && provider !== 'auto')) order = smartOrder(order, smart.stats[kind] || {}, smart).order;
    if (provider && provider !== 'auto') return fallback ? [provider].concat(order.filter((p) => p !== provider)) : [provider];
    return order;
  }
}
module.exports = { Router, classify };
