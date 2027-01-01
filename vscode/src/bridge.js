'use strict';
// Local HTTP bridge between the VS Code extension and the Chrome companion extension.
// Binds to 127.0.0.1 only, requires a bearer token, and only accepts browser-extension origins.
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { uid, ProviderError } = require('./util');

const MAX_BODY = 8 * 1024 * 1024;
const POLL_WAIT_MAX = 30;

class Bridge extends EventEmitter {
  constructor({ port = 47821, token, log = () => {}, version = '0.1.0' } = {}) {
    super(); this.port = port; this.token = token; this.log = log; this.version = version;
    this.jobs = new Map(); this.queue = []; this.waiters = []; this.server = null;
    this.client = null; this.lastPollAt = 0; this.sessions = [];
  }

  async start() {
    for (let p = this.port; p < this.port + (this.port === 0 ? 1 : 10); p++) {
      try { await this._listen(p); this.port = this.server.address().port; return this.port; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
    }
    throw new Error('No free port near ' + this.port);
  }
  _listen(p) {
    return new Promise((res, rej) => {
      const s = http.createServer((q, r) => this._handle(q, r).catch((e) => { this.log('bridge error: ' + e.message); try { r.writeHead(500); r.end(); } catch (x) {} }));
      s.once('error', rej); s.listen(p, '127.0.0.1', () => { s.removeListener('error', rej); this.server = s; res(); });
    });
  }
  stop() {
    for (const w of this.waiters) { try { w.res.writeHead(204); w.res.end(); } catch (e) {} clearTimeout(w.timer); }
    this.waiters = [];
    for (const j of this.jobs.values()) this._fail(j, new ProviderError('bridge', 'Bridge stopped'));
    if (this.server) this.server.close(); this.server = null;
  }
  setToken(t) { this.token = t; }

  status() {
    const connected = this.waiters.length > 0 || Date.now() - this.lastPollAt < 40000;
    return { connected, port: this.port, lastPollAt: this.lastPollAt, client: this.client, queued: this.queue.length, running: [...this.jobs.values()].filter((j) => j.state === 'claimed').length, sessions: this.sessions };
  }

  // ---- called by the engine ----
  async waitConnected(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (this.status().connected) return true; await new Promise((r) => setTimeout(r, 250)); }
    return this.status().connected;
  }
  ask({ provider, sid, prompt, timeoutMs = 240000, signal, onProgress }) {
    return this._enqueue({ type: 'ask', provider, sid, prompt, timeoutMs }, { timeoutMs, signal, onProgress, needConnect: true });
  }
  command(cmd, args = {}, timeoutMs = 60000) {
    return this._enqueue({ type: 'cmd', cmd, args, timeoutMs }, { timeoutMs, needConnect: true });
  }
  async _enqueue(job, { timeoutMs, signal, onProgress, needConnect }) {
    if (needConnect && !(await this.waitConnected(4000))) throw new ProviderError('bridge', 'Browser bridge is not connected. Open Chrome with the Switchboard Bridge extension and pair it.');
    job.id = uid('job');
    return new Promise((resolve, reject) => {
      const rec = { job, state: 'queued', resolve, reject, onProgress, cancelled: false, createdAt: Date.now(), lastSeen: Date.now(), timeoutMs };
      rec.timer = setTimeout(() => this._fail(rec, new ProviderError('timeout', 'No answer from the browser in ' + Math.round(timeoutMs / 1000) + 's')), timeoutMs + 20000);
      if (signal) signal.addEventListener('abort', () => { rec.cancelled = true; this._fail(rec, new ProviderError('cancelled', 'Cancelled')); }, { once: true });
      this.jobs.set(job.id, rec); this.queue.push(job.id); this._wake();
    });
  }
  _finish(rec) { clearTimeout(rec.timer); this.jobs.delete(rec.job.id); this.queue = this.queue.filter((i) => i !== rec.job.id); }
  _fail(rec, err) { if (rec.state === 'done') return; rec.state = 'done'; this._finish(rec); rec.reject(err); }
  _ok(rec, val) { if (rec.state === 'done') return; rec.state = 'done'; this._finish(rec); rec.resolve(val); }
  _wake() {
    while (this.waiters.length && this.queue.length) {
      const id = this.queue.shift(); const rec = this.jobs.get(id); if (!rec || rec.state !== 'queued') continue;
      const w = this.waiters.shift(); clearTimeout(w.timer); rec.state = 'claimed'; rec.lastSeen = Date.now();
      this._json(w.res, 200, { job: rec.job });
    }
  }

  // ---- HTTP ----
  _json(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, Object.assign({ 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }, this._cors)); res.end(b); }
  async _body(req) { let n = 0; const chunks = []; for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new Error('body too large'); chunks.push(c); } const s = Buffer.concat(chunks).toString('utf8'); return s ? JSON.parse(s) : {}; }
  _authOk(req) {
    const host = String(req.headers.host || '').split(':')[0]; if (host !== '127.0.0.1' && host !== 'localhost') return false;   // DNS-rebinding guard
    const origin = req.headers.origin; if (origin && !/^(chrome|moz)-extension:\/\//.test(origin)) return false;
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/); if (!m || !this.token) return false;
    const a = Buffer.from(m[1]); const b = Buffer.from(this.token); return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  async _handle(req, res) {
    const origin = req.headers.origin;
    this._cors = origin && /^(chrome|moz)-extension:\/\//.test(origin) ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'Origin' } : {};
    if (req.method === 'OPTIONS') { res.writeHead(this._cors['access-control-allow-origin'] ? 204 : 403, this._cors); return res.end(); }
    if (!this._authOk(req)) return this._json(res, 401, { error: 'unauthorized' });
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/v1/ping') return this._json(res, 200, { ok: true, version: this.version });
    if (req.method === 'POST' && p === '/v1/hello') {
      const b = await this._body(req); this.client = { name: String(b.name || 'bridge').slice(0, 40), version: String(b.version || '').slice(0, 20), at: Date.now() };
      this.lastPollAt = Date.now(); this.emit('hello', this.client); return this._json(res, 200, { ok: true, serverVersion: this.version, pollWaitSec: 25 });
    }
    if (req.method === 'POST' && p === '/v1/sessions') {
      const b = await this._body(req); this.sessions = Array.isArray(b.sessions) ? b.sessions.slice(0, 500) : []; this.emit('sessions', this.sessions); return this._json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/v1/poll') {
      this.lastPollAt = Date.now();
      const wait = Math.min(POLL_WAIT_MAX, Math.max(1, parseInt(url.searchParams.get('wait') || '25', 10)));
      const w = { res, timer: null }; this.waiters.push(w);
      w.timer = setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== w); this.lastPollAt = Date.now(); res.writeHead(204, this._cors); res.end(); }, wait * 1000);
      req.on('close', () => { clearTimeout(w.timer); this.waiters = this.waiters.filter((x) => x !== w); this.lastPollAt = Date.now(); });
      return this._wake();
    }
    let m = p.match(/^\/v1\/jobs\/([\w-]+)\/(progress|result)$/);
    if (req.method === 'POST' && m) {
      const rec = this.jobs.get(m[1]); const b = await this._body(req);
      if (!rec) return this._json(res, 200, { ok: true, cancel: true });
      rec.lastSeen = Date.now();
      if (m[2] === 'progress') { if (rec.onProgress) { try { rec.onProgress({ text: String(b.text || ''), step: String(b.step || '') }); } catch (e) {} } return this._json(res, 200, { ok: true, cancel: !!rec.cancelled }); }
      if (b.ok) this._ok(rec, { text: String(b.text || ''), data: b.data, meta: b.meta || {} });
      else { const e = b.error || {}; this._fail(rec, new ProviderError(['auth', 'limit', 'refused', 'context', 'timeout', 'network', 'server', 'login', 'bridge', 'stopped'].includes(e.kind) ? e.kind : 'other', String(e.message || 'Browser reported an error').slice(0, 300), { resetAt: +e.resetAt || 0 })); }
      return this._json(res, 200, { ok: true });
    }
    return this._json(res, 404, { error: 'not found' });
  }
}
module.exports = { Bridge };
