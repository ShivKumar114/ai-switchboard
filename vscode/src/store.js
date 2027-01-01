'use strict';
// Small persistent store. Backend is VS Code globalState in production and a Map in tests.
class MemoryBackend {
  constructor(init) { this.m = new Map(Object.entries(init || {})); }
  get(k, d) { return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : d; }
  async set(k, v) { this.m.set(k, JSON.parse(JSON.stringify(v))); }
}
class MemorySecrets {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.get(k); }
  async set(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
}

class Store {
  constructor(backend) { this.b = backend; this.cache = {}; this.timers = {}; }
  get(key, def) {
    if (!(key in this.cache)) this.cache[key] = this.b.get('sb.' + key, def);
    return this.cache[key];
  }
  set(key, val) { this.cache[key] = val; this._flushSoon(key); }
  _flushSoon(key) {
    clearTimeout(this.timers[key]);
    this.timers[key] = setTimeout(() => { this.b.set('sb.' + key, this.cache[key]); }, 150);
    if (this.timers[key].unref) this.timers[key].unref();
  }
  async flush() {
    for (const k of Object.keys(this.timers)) { clearTimeout(this.timers[k]); delete this.timers[k]; await this.b.set('sb.' + k, this.cache[k]); }
  }
}
module.exports = { Store, MemoryBackend, MemorySecrets };
