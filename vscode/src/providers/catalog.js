'use strict';
// One entry per provider. Model names are suggestions: the user can type any model id in the UI.
const PROVIDERS = {
  deepseek: {
    id: 'deepseek', name: 'DeepSeek', color: '#4d6bfe',
    api: { style: 'openai', baseUrl: 'https://api.deepseek.com', path: '/chat/completions', models: ['deepseek-chat', 'deepseek-reasoner'], default: 'deepseek-chat', ctx: 64000, keyHint: 'sk-…', keyUrl: 'https://platform.deepseek.com/api_keys' },
    web: { origin: 'https://chat.deepseek.com', loginUrl: 'https://chat.deepseek.com/sign_in', adapter: 'deepseek' },
    tags: ['code', 'reasoning', 'cheap'],
  },
  gemini: {
    id: 'gemini', name: 'Gemini', color: '#1a73e8',
    api: { style: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', models: ['gemini-flash-latest', 'gemini-pro-latest'], default: 'gemini-flash-latest', ctx: 900000, keyHint: 'AIza…', keyUrl: 'https://aistudio.google.com/app/apikey' },
    web: { origin: 'https://gemini.google.com', loginUrl: 'https://gemini.google.com/app', adapter: 'gemini' },
    tags: ['long-context', 'fast', 'explain'],
  },
  claude: {
    id: 'claude', name: 'Claude', color: '#d97757',
    api: { style: 'anthropic', baseUrl: 'https://api.anthropic.com', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], default: 'claude-sonnet-5-5', ctx: 200000, keyHint: 'sk-ant-…', keyUrl: 'https://console.anthropic.com/settings/keys' },
    web: { origin: 'https://claude.ai', loginUrl: 'https://claude.ai/login', adapter: 'claude' },
    tags: ['code', 'review', 'refactor'],
  },
  chatgpt: {
    id: 'chatgpt', name: 'ChatGPT', color: '#10a37f',
    api: { style: 'openai', baseUrl: 'https://api.openai.com', path: '/v1/chat/completions', models: ['gpt-4o', 'gpt-4o-mini'], default: 'gpt-4o', ctx: 128000, keyHint: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys' },
    web: { origin: 'https://chatgpt.com', loginUrl: 'https://chatgpt.com/auth/login', adapter: 'chatgpt' },
    tags: ['code', 'general'],
  },
  codex: {
    id: 'codex', name: 'Codex', color: '#7c5cff',
    api: null, web: null,
    cli: { bin: 'codex', docs: 'https://developers.openai.com/codex/cli', models: [], default: '' },
    tags: ['code', 'agent', 'cli'],
  },
  mistral: {
    id: 'mistral', name: 'Mistral', color: '#fa5310',
    api: { style: 'openai', baseUrl: 'https://api.mistral.ai', path: '/v1/chat/completions', models: ['codestral-latest', 'mistral-large-latest'], default: 'codestral-latest', ctx: 128000, keyHint: '…', keyUrl: 'https://console.mistral.ai/api-keys' },
    web: null,
    tags: ['code', 'fast'],
  },
  ollama: {
    id: 'ollama', name: 'Ollama', color: '#8e8e93',
    // Local models. Native API on purpose: only /api/chat lets us set num_ctx per request, and Ollama silently cuts a prompt that does not fit.
    api: { style: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [], default: '', ctx: 8192, keyless: true, keyHint: '', keyUrl: 'https://ollama.com/download' },
    web: null,
    tags: ['local', 'private', 'free'],
  },
};

const TASK_KINDS = {
  code:     { label: 'Write code', hint: 'new feature or function' },
  fix:      { label: 'Fix bug', hint: 'error, failing test, wrong output' },
  refactor: { label: 'Refactor', hint: 'clean up without changing behaviour' },
  review:   { label: 'Review', hint: 'find problems in code' },
  explain:  { label: 'Explain', hint: 'understand code' },
  test:     { label: 'Write tests', hint: 'unit tests' },
  docs:     { label: 'Docs', hint: 'comments and README text' },
  chat:     { label: 'General chat', hint: 'anything else' },
};

const DEFAULT_ROUTES = {
  code:     ['codex', 'deepseek', 'claude', 'chatgpt', 'gemini', 'mistral'],
  fix:      ['codex', 'claude', 'deepseek', 'chatgpt', 'gemini', 'mistral'],
  refactor: ['codex', 'claude', 'chatgpt', 'deepseek', 'gemini', 'mistral'],
  review:   ['claude', 'codex', 'gemini', 'chatgpt', 'deepseek', 'mistral'],
  explain:  ['gemini', 'deepseek', 'claude', 'chatgpt', 'mistral'],
  test:     ['codex', 'deepseek', 'claude', 'chatgpt', 'mistral', 'gemini'],
  docs:     ['gemini', 'chatgpt', 'claude', 'deepseek', 'mistral'],
  chat:     ['gemini', 'deepseek', 'chatgpt', 'claude', 'mistral'],
};


// ---------- user-defined endpoints (Azure OpenAI, LiteLLM, vLLM, an internal gateway, another Ollama host, ...) ----------
// They live in the user's own storage (never in a workspace, never in an export) and are added to PROVIDERS at runtime.
const CUSTOM = new Set();
const CUSTOM_STYLES = ['openai', 'anthropic', 'ollama'];
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'content-type', 'authorization', 'transfer-encoding', 'connection', 'cookie']);
const MAX_CUSTOM = 20;
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'endpoint';

function normalizeUrl(style, raw) {
  let u; try { u = new URL(String(raw || '').trim()); } catch (e) { throw new Error('The URL is not valid. Example: https://my-gateway.example.com/v1'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('The URL must start with http:// or https://');
  if (u.username || u.password) throw new Error('Do not put a user name or password in the URL. Use the account key field.');
  const base = u.origin; const pre = u.pathname.replace(/\/+$/, '');
  if (style === 'openai') {
    if (/\/chat\/completions$/.test(pre)) return { baseUrl: base, path: pre + u.search };
    return { baseUrl: base, path: (pre || '/v1') + '/chat/completions' + u.search };
  }
  if (style === 'anthropic') return { baseUrl: base + pre.replace(/\/v1\/messages$/, ''), path: '' };
  return { baseUrl: base + pre.replace(/\/api\/chat$/, ''), path: '' };
}

function validateCustom(def, existing = []) {
  def = def || {}; const style = String(def.style || 'openai');
  if (!CUSTOM_STYLES.includes(style)) throw new Error('Style must be one of: ' + CUSTOM_STYLES.join(', '));
  const name = String(def.name || '').trim().slice(0, 40); if (!name) throw new Error('Give the endpoint a name.');
  const { baseUrl, path } = normalizeUrl(style, def.baseUrl);
  const models = [...new Set((Array.isArray(def.models) ? def.models : String(def.models || '').split(/[,\n]/)).map((m) => String(m).trim()).filter(Boolean))].slice(0, 50);
  const dflt = String(def.default || models[0] || '').trim().slice(0, 120);
  const ctx = Math.max(1024, Math.min(2000000, parseInt(def.ctx, 10) || (style === 'ollama' ? 8192 : 32000)));
  const authType = def.auth && def.auth.type ? String(def.auth.type) : 'bearer';
  if (!['bearer', 'header', 'none'].includes(authType)) throw new Error('Auth must be bearer, header or none.');
  let authName = ''; if (authType === 'header') { authName = String((def.auth && def.auth.name) || '').trim(); if (!/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(authName) || FORBIDDEN_HEADERS.has(authName.toLowerCase())) throw new Error('The key header name is not valid (example: api-key).'); }
  const headers = {}; for (const [k, v] of Object.entries(def.headers || {}).slice(0, 10)) {
    if (!/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(k) || FORBIDDEN_HEADERS.has(k.toLowerCase())) throw new Error('Header "' + String(k).slice(0, 30) + '" is not allowed.');
    if (typeof v !== 'string' || v.length > 500 || /[\r\n]/.test(v)) throw new Error('Header "' + k + '" has an invalid value.');
    headers[k] = v;
  }
  const keyless = def.keyless != null ? !!def.keyless : (authType === 'none' || style === 'ollama');
  let id = def.id && /^x-[a-z0-9-]{1,30}$/.test(def.id) ? def.id : 'x-' + slug(name);
  if (!def.id) { const taken = new Set([...Object.keys(PROVIDERS), ...existing.map((e) => e.id)]); let n = 2; const base = id; while (taken.has(id)) id = base + '-' + n++; }
  return { id, name, style, baseUrl, path, models, default: dflt, ctx, auth: { type: authType, name: authName }, headers, keyless, color: /^#[0-9a-fA-F]{6}$/.test(def.color || '') ? def.color : '#6b7280' };
}
function toProvider(v) {
  return { id: v.id, name: v.name, color: v.color, custom: true,
    api: { style: v.style, baseUrl: v.baseUrl, path: v.path, models: v.models, default: v.default, ctx: v.ctx, keyless: v.keyless, auth: v.auth, headers: v.headers, keyHint: v.keyless ? '' : 'key', keyUrl: '' },
    web: null, tags: ['custom'] };
}
function registerCustom(def, existing = []) {
  if (!def.id && CUSTOM.size >= MAX_CUSTOM) throw new Error('At most ' + MAX_CUSTOM + ' custom endpoints.');
  const v = validateCustom(def, existing); if (PROVIDERS[v.id] && !CUSTOM.has(v.id)) throw new Error('That id is taken by a built-in provider.');
  PROVIDERS[v.id] = toProvider(v); CUSTOM.add(v.id); return v;
}
function unregisterCustom(id) { if (!CUSTOM.has(id)) return false; delete PROVIDERS[id]; CUSTOM.delete(id); return true; }
function clearCustom() { for (const id of [...CUSTOM]) unregisterCustom(id); }
function isCustom(id) { return CUSTOM.has(id); }

module.exports = { PROVIDERS, TASK_KINDS, DEFAULT_ROUTES, registerCustom, unregisterCustom, clearCustom, isCustom, validateCustom, normalizeUrl, MAX_CUSTOM };
