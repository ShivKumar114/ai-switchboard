'use strict';
// Local OpenAI-compatible endpoint so Cline, Roo Code, Continue, Aider (and anything that speaks /v1/chat/completions)
// can use the account pool. Binds to 127.0.0.1 only, needs its own bearer key, refuses browser-origin requests.
const http = require('http');
const crypto = require('crypto');
const { uid, estTokens, redact } = require('./util');
const { PROVIDERS, TASK_KINDS } = require('./providers/catalog');
const { classify } = require('./router');

const MAX_BODY = 16 * 1024 * 1024;
const PREFIX = 'switchboard-';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p && p.type === 'text' ? p.text || '' : p && p.type === 'image_url' ? '[image omitted]' : '')).join('');
  return content == null ? '' : String(content);
}
// OpenAI messages -> { system, messages[{role,content}] } with alternating-safe, merged roles
function normalize(msgs) {
  const sys = []; const out = [];
  for (const m of msgs) {
    const role = m && m.role; const text = textOf(m && m.content);
    if (role === 'system' || role === 'developer') { if (text) sys.push(text); continue; }
    const r = role === 'assistant' ? 'assistant' : 'user';
    const t = role === 'tool' || role === 'function' ? '[tool result]\n' + text : text;
    if (out.length && out[out.length - 1].role === r) out[out.length - 1].content += '\n\n' + t; else out.push({ role: r, content: t });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return { system: sys.join('\n\n'), messages: out };
}
function parseModel(model) {
  let m = String(model || 'auto'); if (m.startsWith(PREFIX)) m = m.slice(PREFIX.length);
  if (PROVIDERS[m]) return { provider: m, kind: 'auto' };
  if (Object.prototype.hasOwnProperty.call(TASK_KINDS, m)) return { provider: 'auto', kind: m };
  return { provider: 'auto', kind: 'auto' };
}
function modelList() {
  const ids = ['auto'].concat(Object.keys(PROVIDERS)).concat(Object.keys(TASK_KINDS));
  return ids.map((id) => ({ id: PREFIX + id, object: 'model', created: 1735689600, owned_by: 'switchboard' }));
}

class OpenAIServer {
  constructor({ engine, getKey, port = 47822, log = () => {}, version = '0.2.0' }) { Object.assign(this, { engine, getKey, port, log, version }); this.server = null; this.sockets = new Set(); this.active = 0; this.stats = { requests: 0, errors: 0, last: 0 }; }
  async start() {
    for (let p = this.port; p < this.port + (this.port === 0 ? 1 : 10); p++) {
      try { await this._listen(p); this.port = this.server.address().port; return this.port; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
    }
    throw new Error('No free port near ' + this.port);
  }
  _listen(p) {
    return new Promise((res, rej) => {
      const s = http.createServer((q, r) => this._handle(q, r).catch((e) => { this.log('openai error ' + e.message); try { if (!r.headersSent) this._err(r, 500, 'server_error', 'Internal error'); else r.end(); } catch (x) {} }));
      s.on('connection', (c) => { this.sockets.add(c); c.on('close', () => this.sockets.delete(c)); });
      s.once('error', rej); s.listen(p, '127.0.0.1', () => { s.removeListener('error', rej); this.server = s; res(); });
    });
  }
  stop() { if (this.server) { this.server.close(); for (const c of this.sockets) c.destroy(); } this.server = null; }
  status() { return { running: !!this.server, port: this.port, active: this.active, requests: this.stats.requests, errors: this.stats.errors, last: this.stats.last }; }

  _json(res, code, obj, headers) { const b = JSON.stringify(obj); res.writeHead(code, Object.assign({ 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }, headers || {})); res.end(b); }
  _err(res, code, type, message, extra) { this.stats.errors++; this._json(res, code, { error: Object.assign({ message, type, param: null, code: type }, extra || {}) }, extra && extra.retryAfter ? { 'retry-after': String(extra.retryAfter) } : {}); }
  _auth(req) {
    const host = String(req.headers.host || '').split(':')[0]; if (host !== '127.0.0.1' && host !== 'localhost') return false;   // DNS-rebinding guard
    if (req.headers.origin) return false;                                                                                     // never let a web page call this
    const key = this.getKey(); if (!key) return false;
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i) || [null, String(req.headers['x-api-key'] || '')];
    const got = Buffer.from(String(m[1] || '')); const want = Buffer.from(key);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  async _body(req) { let n = 0; const ch = []; for await (const c of req) { n += c.length; if (n > MAX_BODY) throw Object.assign(new Error('Request body too large'), { status: 413 }); ch.push(c); } const s = Buffer.concat(ch).toString('utf8'); if (!s) return {}; try { return JSON.parse(s); } catch (e) { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); } }

  async _handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1'); const p = url.pathname.replace(/\/+$/, '');
    if (req.method === 'OPTIONS') { res.writeHead(403); return res.end(); }
    if (!this._auth(req)) return this._err(res, 401, 'invalid_api_key', 'Invalid or missing API key. Use the key shown in Switchboard → Settings → Local API.');
    if (req.method === 'GET' && (p === '/v1/models' || p === '/models')) return this._json(res, 200, { object: 'list', data: modelList() });
    if (req.method === 'GET' && (p === '/v1/models/' + PREFIX + 'auto')) return this._json(res, 200, modelList()[0]);
    if (req.method === 'GET' && (p === '/health' || p === '/v1/health')) return this._json(res, 200, { ok: true, version: this.version });
    if (req.method === 'POST' && (p === '/v1/chat/completions' || p === '/chat/completions')) return this._chat(req, res);
    if (req.method === 'POST' && (p === '/v1/completions' || p === '/v1/embeddings')) return this._err(res, 404, 'not_supported', 'Only /v1/chat/completions and /v1/models are supported by AI Switchboard.');
    return this._err(res, 404, 'not_found', 'Unknown endpoint ' + p);
  }

  async _chat(req, res) {
    let body; try { body = await this._body(req); } catch (e) { return this._err(res, e.status || 400, 'invalid_request_error', e.message); }
    if (!Array.isArray(body.messages) || !body.messages.length) return this._err(res, 400, 'invalid_request_error', '"messages" must be a non-empty array.');
    if (Array.isArray(body.tools) && body.tools.length) return this._err(res, 400, 'invalid_request_error', 'Native tool/function calling is not supported. Use a tool that works with plain text (Cline, Roo Code and Aider do), or turn tools off in this client.');
    const norm = normalize(body.messages);
    if (!norm.messages.length) return this._err(res, 400, 'invalid_request_error', 'No user message found.');
    const { provider, kind: k0 } = parseModel(body.model);
    const last = norm.messages[norm.messages.length - 1].content;
    const kind = k0 !== 'auto' ? k0 : classify(last);
    const id = 'chatcmpl-' + uid('sb').replace(/[^a-z0-9]/gi, ''); const created = Math.floor(Date.now() / 1000); const model = String(body.model || PREFIX + 'auto');
    const stream = body.stream === true; const taskId = uid('task'); this.stats.requests++; this.stats.last = Date.now(); this.active++;
    let finished = false; const ac = new AbortController();
    res.on('close', () => { if (!finished) { ac.abort(); this.engine.cancel(taskId); } });

    let sent = '', started = false, hb = null;
    const chunk = (delta, finish, extra) => 'data: ' + JSON.stringify(Object.assign({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish || null }] }, extra || {})) + '\n\n';
    const startStream = () => { if (started) return; started = true; res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' }); res.write(chunk({ role: 'assistant', content: '' })); };
    const onEv = (ev) => {
      if (ev.taskId !== taskId || !stream || res.writableEnded) return;
      if (ev.type === 'progress' && typeof ev.text === 'string' && ev.text.length > sent.length && ev.text.startsWith(sent)) { startStream(); res.write(chunk({ content: ev.text.slice(sent.length) })); sent = ev.text; }
    };
    this.engine.on('event', onEv);
    if (stream) { startStream(); hb = setInterval(() => { try { if (!res.writableEnded) res.write(': keep-alive\n\n'); } catch (e) {} }, 8000); if (hb.unref) hb.unref(); }
    try {
      const r = await this.engine.run({ id: taskId, prompt: last, kind, provider, fallback: provider === 'auto' || body.switchboard_fallback !== false, raw: { system: norm.system, messages: norm.messages }, signal: ac.signal, maxTokens: body.max_tokens });
      finished = true; const text = r.text || '';
      const usage = { prompt_tokens: (r.usage && r.usage.in) || estTokens(norm.system + norm.messages.map((m) => m.content).join('')), completion_tokens: (r.usage && r.usage.out) || estTokens(text) }; usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      if (stream) {
        if (text.startsWith(sent)) { if (text.length > sent.length) res.write(chunk({ content: text.slice(sent.length) })); }
        else res.write(chunk({ content: (sent ? '\n\n[Switchboard switched provider and restarted the answer]\n\n' : '') + text }));
        res.write(chunk({}, 'stop', { usage })); res.write('data: [DONE]\n\n'); res.end();
      } else this._json(res, 200, { id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage, system_fingerprint: 'switchboard' }, { 'x-switchboard-provider': r.provider, 'x-switchboard-account': encodeURIComponent(r.label || '') });
    } catch (e) {
      finished = true; const kind2 = e.kind || 'other'; const msg = redact(e.message || 'Request failed');
      const map = { limit: [429, 'rate_limit_exceeded'], exhausted: [429, 'rate_limit_exceeded'], auth: [401, 'invalid_api_key'], login: [401, 'invalid_api_key'], timeout: [504, 'timeout'], cancelled: [499, 'cancelled'], context: [400, 'context_length_exceeded'], refused: [422, 'content_filter'] };
      const [code, type] = map[kind2] || [502, 'upstream_error'];
      const retry = e.nextReadyAt && e.nextReadyAt > Date.now() ? Math.ceil((e.nextReadyAt - Date.now()) / 1000) : 0;
      if (stream && started && !res.writableEnded) { res.write('data: ' + JSON.stringify({ error: { message: msg, type, code: type } }) + '\n\n'); res.write('data: [DONE]\n\n'); res.end(); this.stats.errors++; }
      else if (!res.writableEnded && !res.headersSent) this._err(res, code, type, msg, retry ? { retryAfter: retry } : undefined);
      else if (!res.writableEnded) res.end();
    } finally { this.engine.removeListener('event', onEv); if (hb) clearInterval(hb); this.active--; }
  }
}
module.exports = { OpenAIServer, normalize, parseModel, modelList, PREFIX };
