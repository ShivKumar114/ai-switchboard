// Provider table for the browser side. Cookie domains are what a saved login consists of.
const SB_VERSION = '1.2.0';
const SB_PROVIDERS = {
  deepseek: { name: 'DeepSeek', origin: 'https://chat.deepseek.com', start: 'https://chat.deepseek.com/', login: 'https://chat.deepseek.com/sign_in', cookieDomains: ['deepseek.com'], sessionCookies: [], mode: 'cookies' },
  claude: { name: 'Claude', origin: 'https://claude.ai', start: 'https://claude.ai/new', login: 'https://claude.ai/login', cookieDomains: ['claude.ai'], sessionCookies: ['sessionKey'], mode: 'cookies' },
  chatgpt: { name: 'ChatGPT', origin: 'https://chatgpt.com', start: 'https://chatgpt.com/', login: 'https://chatgpt.com/auth/login', cookieDomains: ['chatgpt.com', 'openai.com'], sessionCookies: ['__Secure-next-auth.session-token', '__Secure-next-auth.session-token.0'], mode: 'cookies' },
  // Google logins are never copied: Gemini uses the browser's own multi-account switcher (/u/N/)
  gemini: { name: 'Gemini', origin: 'https://gemini.google.com', start: 'https://gemini.google.com/app', login: 'https://gemini.google.com/app', cookieDomains: [], sessionCookies: [], mode: 'authuser' },
};
const SB_DEFAULTS = { windowMode: 'peek', keepOpenOnError: true, port: 47821, token: '' };
const sbSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sbMask = (s) => { s = String(s || ''); const at = s.indexOf('@'); if (at > 0) return s.slice(0, Math.min(2, at)) + '***' + s.slice(at); return s ? s.slice(0, 3) + '***' : ''; };
const sbId = () => Math.random().toString(36).slice(2, 10);

// small in-memory + persisted ring buffer for diagnostics (no prompts, no answers, no secrets)
const SB_LOG = { items: [], loaded: false, t: null };
function sbLog(level, msg) {
  const e = { at: Date.now(), level, msg: String(msg).replace(/(Bearer\s+)[\w.~+\/=-]+/gi, '$1***').slice(0, 300) };
  SB_LOG.items.push(e); if (SB_LOG.items.length > 200) SB_LOG.items.shift();
  clearTimeout(SB_LOG.t); SB_LOG.t = setTimeout(() => { try { chrome.storage.local.set({ log: SB_LOG.items.slice(-120) }); } catch (err) {} }, 1500);
}
async function sbLogLoad() { if (SB_LOG.loaded) return; SB_LOG.loaded = true; try { const o = await chrome.storage.local.get(['log']); if (Array.isArray(o.log)) SB_LOG.items = o.log.concat(SB_LOG.items).slice(-200); } catch (e) {} }
