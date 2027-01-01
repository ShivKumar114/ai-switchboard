'use strict';
const { ProviderError, parseResetTime, redact } = require('../util');
const { PROVIDERS } = require('./catalog');

function classifyHttp(status, bodyText, headers) {
  const body = String(bodyText || '').slice(0, 600);
  const retryAfter = headers && headers.get ? parseFloat(headers.get('retry-after') || '') : NaN;
  const resetAt = !isNaN(retryAfter) ? Date.now() + retryAfter * 1000 : parseResetTime(body);
  if (status === 401 || status === 403 && /api key|permission|unauthor|invalid|billing/i.test(body)) return new ProviderError('auth', 'API key rejected (HTTP ' + status + ')', { status });
  if (status === 429 || status === 402 || /quota|rate.?limit|resource.?exhausted|insufficient/i.test(body) && status >= 400 && status < 500)
    return new ProviderError('limit', 'Limit reached (HTTP ' + status + ')', { status, resetAt });
  if (status === 413 || /context.{0,20}(length|window)|too (long|large)|max.?tokens/i.test(body) && status === 400) return new ProviderError('context', 'Input too long for this model', { status });
  if (/content.?(filter|policy)|safety|blocked/i.test(body) && status === 400) return new ProviderError('refused', 'Request blocked by provider policy', { status });
  if (status >= 500) return new ProviderError('server', 'Provider error (HTTP ' + status + ')', { status });
  return new ProviderError('other', 'HTTP ' + status + ': ' + redact(body.slice(0, 200)), { status });
}

// Reads a text/event-stream response and calls onData(jsonString) for every "data:" line.
async function readSSE(res, onData, signal) {
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    if (signal && signal.aborted) { try { await reader.cancel(); } catch (e) {} throw new ProviderError('cancelled', 'Cancelled'); }
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      for (const line of block.split(/\r?\n/)) { if (line.startsWith('data:')) { const d = line.slice(5).trim(); if (d && d !== '[DONE]') onData(d); } }
    }
  }
  if (buf.trim().startsWith('data:')) { const d = buf.trim().slice(5).trim(); if (d && d !== '[DONE]') onData(d); }
}

// Default is "Authorization: Bearer <key>". Custom endpoints may use a named header (Azure uses api-key) or no key at all.
function authHeaders(cfg, key) {
  const h = { 'content-type': 'application/json' }; const a = cfg.auth || { type: 'bearer' };
  if (key && a.type === 'header' && a.name) h[a.name] = key; else if (key && a.type !== 'none') h.authorization = 'Bearer ' + key;
  for (const [k, v] of Object.entries(cfg.headers || {})) h[k] = v;
  return h;
}

async function doFetch(fetchImpl, url, init, signal, timeoutMs) {
  const ctl = new AbortController(); let timedOut = false;
  const t = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const onAbort = () => ctl.abort(); if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try { return await fetchImpl(url, Object.assign({}, init, { signal: ctl.signal })); }
  catch (e) {
    if (signal && signal.aborted) throw new ProviderError('cancelled', 'Cancelled');
    if (timedOut) throw new ProviderError('timeout', 'No response in ' + Math.round(timeoutMs / 1000) + 's');
    throw new ProviderError('network', 'Network error: ' + redact(e && e.message));
  } finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); }
}

async function callOpenAI(o) {
  const { fetchImpl, cfg, key, model, system, messages, signal, onToken, timeoutMs, baseUrl, maxTokens } = o;
  const url = (baseUrl || cfg.baseUrl).replace(/\/$/, '') + cfg.path;
  const body = { model, stream: true, messages: (system ? [{ role: 'system', content: system }] : []).concat(messages) };
  if (/api\.openai\.com/.test(url)) body.stream_options = { include_usage: true };
  if (maxTokens) body.max_tokens = maxTokens;
  const res = await doFetch(fetchImpl, url, { method: 'POST', headers: authHeaders(cfg, key), body: JSON.stringify(body) }, signal, timeoutMs);
  if (!res.ok) throw classifyHttp(res.status, await res.text().catch(() => ''), res.headers);
  let text = '', usage = { in: 0, out: 0 }, finish = '';
  await readSSE(res, (d) => {
    let j; try { j = JSON.parse(d); } catch (e) { return; }
    if (j.error) throw classifyHttp(429, JSON.stringify(j.error));
    const c = j.choices && j.choices[0];
    const piece = c && c.delta && (c.delta.content || '');
    if (piece) { text += piece; onToken && onToken(text); }
    if (c && c.finish_reason) finish = c.finish_reason;
    if (j.usage) usage = { in: j.usage.prompt_tokens || 0, out: j.usage.completion_tokens || 0 };
  }, signal);
  if (!text && finish === 'content_filter') throw new ProviderError('refused', 'Blocked by provider content filter');
  return { text, usage, finish };
}

async function callAnthropic(o) {
  const { fetchImpl, cfg, key, model, system, messages, signal, onToken, timeoutMs, baseUrl, maxTokens } = o;
  const url = (baseUrl || cfg.baseUrl).replace(/\/$/, '') + '/v1/messages';
  const body = { model, stream: true, max_tokens: maxTokens || 8192, messages };
  if (system) body.system = system;
  const res = await doFetch(fetchImpl, url, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, key ? { 'x-api-key': key } : {}, cfg.headers || {}), body: JSON.stringify(body) }, signal, timeoutMs);
  if (!res.ok) throw classifyHttp(res.status, await res.text().catch(() => ''), res.headers);
  let text = '', usage = { in: 0, out: 0 }, finish = '';
  await readSSE(res, (d) => {
    let j; try { j = JSON.parse(d); } catch (e) { return; }
    if (j.type === 'content_block_delta' && j.delta && j.delta.text) { text += j.delta.text; onToken && onToken(text); }
    else if (j.type === 'message_start' && j.message && j.message.usage) usage.in = j.message.usage.input_tokens || 0;
    else if (j.type === 'message_delta') { if (j.usage) usage.out = j.usage.output_tokens || 0; if (j.delta && j.delta.stop_reason) finish = j.delta.stop_reason; }
    else if (j.type === 'error') throw classifyHttp(j.error && j.error.type === 'overloaded_error' ? 529 : 429, JSON.stringify(j.error));
  }, signal);
  if (!text && finish === 'refusal') throw new ProviderError('refused', 'Claude declined this request');
  return { text, usage, finish };
}

async function callGemini(o) {
  const { fetchImpl, cfg, key, model, system, messages, signal, onToken, timeoutMs, baseUrl, maxTokens } = o;
  const url = (baseUrl || cfg.baseUrl).replace(/\/$/, '') + '/v1beta/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse';
  const body = { contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })) };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (maxTokens) body.generationConfig = { maxOutputTokens: maxTokens };
  const res = await doFetch(fetchImpl, url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) }, signal, timeoutMs);
  if (!res.ok) throw classifyHttp(res.status, await res.text().catch(() => ''), res.headers);
  let text = '', usage = { in: 0, out: 0 }, finish = '', blocked = '';
  await readSSE(res, (d) => {
    let j; try { j = JSON.parse(d); } catch (e) { return; }
    if (j.promptFeedback && j.promptFeedback.blockReason) blocked = j.promptFeedback.blockReason;
    const c = j.candidates && j.candidates[0];
    if (c && c.content && c.content.parts) { const piece = c.content.parts.map((p) => p.text || '').join(''); if (piece) { text += piece; onToken && onToken(text); } }
    if (c && c.finishReason) finish = c.finishReason;
    if (j.usageMetadata) usage = { in: j.usageMetadata.promptTokenCount || 0, out: j.usageMetadata.candidatesTokenCount || 0 };
  }, signal);
  if (!text && (blocked || finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT')) throw new ProviderError('refused', 'Blocked by Gemini safety filter' + (blocked ? ' (' + blocked + ')' : ''));
  return { text, usage, finish };
}

// ---------- Ollama (native /api/chat, newline-delimited JSON) ----------
async function readNDJSON(res, onObj, signal) {
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  const flush = (line) => { line = line.trim(); if (!line) return; let j; try { j = JSON.parse(line); } catch (e) { return; } onObj(j); };
  for (;;) {
    if (signal && signal.aborted) { try { await reader.cancel(); } catch (e) {} throw new ProviderError('cancelled', 'Cancelled'); }
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true }); let i;
    while ((i = buf.indexOf('\n')) >= 0) { flush(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  flush(buf);
}
function classifyOllama(status, bodyText, model, url) {
  let msg = String(bodyText || ''); try { const j = JSON.parse(msg); if (j && j.error) msg = String(j.error); } catch (e) {}
  if (status === 404 || /model .*not found|try pulling it/i.test(msg)) return new ProviderError('other', 'Model "' + model + '" is not installed on ' + url + '. Install it with: ollama pull ' + model, { status });
  if (/context|too long|exceeds/i.test(msg) && status >= 400 && status < 500) return new ProviderError('context', 'Input too long for this model', { status });
  if (status === 401 || status === 403) return new ProviderError('auth', 'The Ollama server rejected the key (HTTP ' + status + ')', { status });
  if (status === 429) return new ProviderError('limit', 'The Ollama server is busy (HTTP 429)', { status, resetAt: Date.now() + 30000 });
  if (/out of memory|failed to (load|allocate)|insufficient memory/i.test(msg)) return new ProviderError('other', 'Ollama ran out of memory loading "' + model + '". Use a smaller model or a smaller context size.', { status });
  if (status >= 500) return new ProviderError('server', 'Ollama error (HTTP ' + status + '): ' + redact(msg.slice(0, 160)), { status });
  return new ProviderError('other', 'Ollama said: ' + redact(msg.slice(0, 200)), { status });
}
async function callOllama(o) {
  const { fetchImpl, cfg, key, model, system, messages, signal, onToken, timeoutMs, baseUrl, maxTokens, numCtx } = o;
  if (!model) throw new ProviderError('other', 'Choose a model for this Ollama account first (Accounts → Detect models).');
  const root = (baseUrl || cfg.baseUrl).replace(/\/$/, ''); const url = root + '/api/chat';
  const ctx = Math.max(512, parseInt(numCtx, 10) || cfg.ctx || 8192);
  const body = { model, stream: true, messages: (system ? [{ role: 'system', content: system }] : []).concat(messages), options: { num_ctx: ctx } };
  if (maxTokens) body.options.num_predict = maxTokens;
  let res;
  try { res = await doFetch(fetchImpl, url, { method: 'POST', headers: authHeaders(cfg, key), body: JSON.stringify(body) }, signal, timeoutMs); }
  catch (e) { if (e.kind === 'network') throw new ProviderError('network', 'Ollama is not reachable at ' + root + '. Is it running? Start it with: ollama serve'); throw e; }
  if (!res.ok) throw classifyOllama(res.status, await res.text().catch(() => ''), model, root);
  let text = '', usage = { in: 0, out: 0 }, finish = '', warning = '';
  await readNDJSON(res, (j) => {
    if (j.error) throw classifyOllama(500, j.error, model, root);
    if (j.message && j.message.content) { text += j.message.content; onToken && onToken(text); }
    if (j.done) { usage = { in: j.prompt_eval_count || 0, out: j.eval_count || 0 }; finish = j.done_reason || 'stop'; }
  }, signal);
  // Ollama never errors on an over-long prompt, it cuts the start of it. A prompt that used the whole window was almost certainly cut.
  if (usage.in && usage.in >= ctx - 16) warning = 'Ollama used its whole ' + ctx + '-token window, so the beginning of the prompt was probably cut. Raise the context size for this account or send less.';
  return { text, usage, finish, warning };
}
// Models installed on an Ollama server (for the "Detect models" button). Also asks each for its maximum context when the server tells us.
async function listOllamaModels({ baseUrl, key, fetchImpl = globalThis.fetch, signal, timeoutMs = 8000, cfg = {} }) {
  const root = String(baseUrl || '').replace(/\/$/, ''); if (!root) throw new ProviderError('other', 'Enter the Ollama address first.');
  let res; try { res = await doFetch(fetchImpl, root + '/api/tags', { method: 'GET', headers: authHeaders(cfg, key) }, signal, timeoutMs); }
  catch (e) { if (e.kind === 'network' || e.kind === 'timeout') throw new ProviderError('network', 'Ollama is not reachable at ' + root + '. Is it running? Start it with: ollama serve'); throw e; }
  if (!res.ok) throw classifyOllama(res.status, await res.text().catch(() => ''), '', root);
  const j = await res.json().catch(() => ({})); const list = (j.models || []).map((m) => ({ name: m.name || m.model, size: m.size || 0, params: m.details && m.details.parameter_size || '', family: m.details && m.details.family || '' })).filter((m) => m.name);
  await Promise.all(list.slice(0, 40).map(async (m) => {
    try {
      const r = await doFetch(fetchImpl, root + '/api/show', { method: 'POST', headers: authHeaders(cfg, key), body: JSON.stringify({ model: m.name }) }, signal, 5000); if (!r.ok) return;
      const info = (await r.json()).model_info || {}; const k = Object.keys(info).find((x) => /\.context_length$/.test(x)); if (k) m.ctxMax = +info[k] || 0;
    } catch (e) {}
  }));
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

const STYLES = { openai: callOpenAI, anthropic: callAnthropic, gemini: callGemini, ollama: callOllama };

// Public: one call = one attempt on one API key.
async function completeApi({ providerId, key, model, system, messages, signal, onToken, timeoutMs = 240000, fetchImpl = globalThis.fetch, baseUrl, maxTokens, numCtx }) {
  const prov = PROVIDERS[providerId]; if (!prov || !prov.api) throw new ProviderError('other', 'No API support for ' + providerId);
  if (!key && !prov.api.keyless) throw new ProviderError('auth', 'No API key saved for this account');
  const fn = STYLES[prov.api.style];
  const r = await fn({ fetchImpl, cfg: prov.api, key, model: model || prov.api.default, system, messages, signal, onToken, timeoutMs, baseUrl, maxTokens, numCtx });
  if (!r.text || !r.text.trim()) throw new ProviderError('other', 'Empty answer from ' + prov.name);
  return r;
}

module.exports = { completeApi, classifyHttp, listOllamaModels, readNDJSON, authHeaders };
