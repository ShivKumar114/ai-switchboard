// Saved logins. Cookie-based providers: cookies + localStorage are stored (in chrome.storage.local only, never sent to VS Code).
// Gemini: nothing is copied; a session is just "Google account number N" of the browser's own multi-login.
async function sbLoad() { const o = await chrome.storage.local.get(['sessions', 'active']); return { sessions: o.sessions || [], active: o.active || {} }; }
async function sbStore(sessions, active) { const p = { sessions }; if (active) p.active = active; await chrome.storage.local.set(p); }
const sbPublic = (s) => ({ sid: s.sid, provider: s.provider, label: s.label, state: s.state || 'unknown', identity: s.identity || '', note: s.note || '', savedAt: s.savedAt || 0 });
async function sbPublicList() { return (await sbLoad()).sessions.map(sbPublic); }
async function sbReportSessions() { try { await sbPost('/v1/sessions', { sessions: await sbPublicList() }); } catch (e) {} }

function sbCookieUrl(c) { return 'http' + (c.secure ? 's' : '') + '://' + String(c.domain).replace(/^\./, '') + (c.path || '/'); }
async function sbReadCookies(provider) {
  const P = SB_PROVIDERS[provider]; const seen = new Map();
  for (const d of P.cookieDomains) for (const c of await chrome.cookies.getAll({ domain: d })) seen.set(c.domain + '|' + c.path + '|' + c.name, c);
  return [...seen.values()];
}
async function sbClearCookies(provider) {
  for (const c of await sbReadCookies(provider)) await chrome.cookies.remove({ url: sbCookieUrl(c), name: c.name, storeId: c.storeId }).catch(() => {});
}
async function sbSetCookies(cookies) {
  for (const c of cookies || []) {
    const d = { url: sbCookieUrl(c), name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly };
    if (c.sameSite && c.sameSite !== 'unspecified') d.sameSite = c.sameSite;
    if (!c.hostOnly) d.domain = c.domain;
    if (c.expirationDate && !c.session) d.expirationDate = c.expirationDate;
    await chrome.cookies.set(d).catch(() => {});
  }
}
async function sbReadLS(tabId) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => { const o = {}; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); const v = localStorage.getItem(k); if (v != null && v.length < 200000) o[k] = v; } } catch (e) {} return { ls: o, path: location.pathname, ta: !!document.querySelector('textarea'), pw: !!document.querySelector('input[type=password]') }; } });
  return (r && r.result) || { ls: {}, path: '', ta: false, pw: false };
}
async function sbWriteLS(tabId, ls) {
  await chrome.scripting.executeScript({ target: { tabId }, func: (d) => { try { localStorage.clear(); for (const k in d) localStorage.setItem(k, d[k]); } catch (e) {} }, args: [ls || {}] });
}
function sbDsTokens(ls) {
  const keys = Object.keys(ls || {}).filter((x) => /token/i.test(x)).sort((a, b) => (/^usertoken$/i.test(b) ? 1 : 0) - (/^usertoken$/i.test(a) ? 1 : 0));
  const out = [];
  for (const k of keys) {
    let v = ls[k]; try { const j = JSON.parse(v); if (j && typeof j === 'object' && j.value) v = j.value; else if (typeof j === 'string') v = j; } catch (e) {}
    if (typeof v === 'string' && v.length >= 16 && !out.includes(v)) out.push(v);
  }
  return out;
}
const sbDsToken = (ls) => sbDsTokens(ls)[0] || '';
async function sbTimed(url, init, ms) { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 12000); try { return await fetch(url, Object.assign({}, init, { signal: c.signal })); } finally { clearTimeout(t); } }

// Who is this? Best effort. Returns {state: ok|expired|unknown, identity, note}
async function sbWho(provider, s) {
  try {
    if (provider === 'deepseek') {
      const toks = sbDsTokens(s.ls); if (!toks.length) return { state: 'expired', note: 'no token in the saved login' };
      let last = { state: 'unknown', note: '' };
      for (const tok of toks.slice(0, 4)) {
        const r = await sbTimed('https://chat.deepseek.com/api/v0/users/current', { headers: { Authorization: 'Bearer ' + tok, 'x-client-platform': 'web', 'x-client-locale': 'en_US', 'x-client-version': '1.0.0-always', 'x-app-version': '20241129.1' }, credentials: 'omit', cache: 'no-store' });
        const d = await r.json().catch(() => null); const b = d && d.data && d.data.biz_data;
        if (d && d.code === 0 && b) return { state: 'ok', identity: sbMask(b.email || b.mobile_number || b.id) };
        const note = 'HTTP ' + r.status + (d && d.code != null ? ', code ' + d.code : '') + (d && d.msg ? ' "' + String(d.msg).slice(0, 40) + '"' : '');
        if (r.status === 401 || (d && d.code && /auth|token|login|expire/i.test(String(d.msg || '')))) last = { state: 'expired', note }; else last = { state: 'unknown', note };
      }
      return last;
    }
    // other sites: judged by the session cookie's expiry; the real test is the first job
    const P = SB_PROVIDERS[provider]; const now = Date.now() / 1000;
    const sc = (s.cookies || []).filter((c) => P.sessionCookies.includes(c.name));
    if (P.sessionCookies.length && !sc.length) return { state: 'expired', note: 'session cookie missing' };
    if (sc.length && sc.every((c) => c.expirationDate && c.expirationDate < now)) return { state: 'expired', note: 'session cookie expired' };
    return { state: 'ok', note: 'checked by cookie expiry; confirmed on first use' };
  } catch (e) { return { state: 'unknown', note: e.name === 'AbortError' ? 'timeout' : String(e.message || e).slice(0, 80) }; }
}
// identity from the live logged-in browser (before saving), per site
async function sbLiveIdentity(provider) {
  try {
    if (provider === 'chatgpt') { const r = await sbTimed('https://chatgpt.com/api/auth/session', { credentials: 'include', cache: 'no-store' }); const d = await r.json(); return d && d.user ? sbMask(d.user.email || d.user.name) : ''; }
    if (provider === 'claude') { const r = await sbTimed('https://claude.ai/api/account', { credentials: 'include', cache: 'no-store' }); const d = await r.json(); return sbMask((d && (d.email_address || d.email)) || ''); }
  } catch (e) {}
  return '';
}
async function sbFindTab(provider) {
  const P = SB_PROVIDERS[provider];
  const tabs = await chrome.tabs.query({ url: [P.origin + '/*'] });
  return tabs.find((t) => t.active) || tabs[0] || null;
}

const SB_CMDS = {
  async login_prepare({ provider }) {
    const P = SB_PROVIDERS[provider]; if (!P) throw new Error('Unknown provider');
    if (P.mode === 'authuser') {
      await chrome.windows.create({ url: 'https://accounts.google.com/AddSession?continue=' + encodeURIComponent('https://gemini.google.com/app'), focused: true });
      return { message: 'Sign in to the Google account in the window that opened, then press "Save Gemini account" and enter its number (first account in this browser = 0).' };
    }
    await sbClearCookies(provider);   // browser-side only; the server session of the previous account stays valid
    const st = await sbLoad(); delete st.active[provider]; await sbStore(st.sessions, st.active);
    await chrome.windows.create({ url: P.login, focused: true });
    return { message: P.name + ' login window opened. Sign in, then press "Save this login". Do not click Log out on the site afterwards.' };
  },
  async session_save({ provider, label, index }) {
    const P = SB_PROVIDERS[provider]; if (!P) throw new Error('Unknown provider');
    const st = await sbLoad();
    if (P.mode === 'authuser') {
      const n = Math.max(0, Math.min(9, parseInt(index, 10) || 0)); const sid = 'gemini:u' + n;
      const r = await sbTimed('https://gemini.google.com/u/' + n + '/app', { credentials: 'include', redirect: 'follow', cache: 'no-store' }, 15000).catch(() => null);
      if (!r || /accounts\.google\.com/.test(r.url)) throw new Error('Google account number ' + n + ' is not signed in in this browser');
      let s = st.sessions.find((x) => x.sid === sid);
      if (!s) { s = { sid, provider, authuser: n, savedAt: Date.now() }; st.sessions.push(s); }
      Object.assign(s, { label: label || ('Gemini account ' + n), state: 'ok', note: 'uses the browser\'s Google account #' + n, savedAt: Date.now() });
      await sbStore(st.sessions); await sbReportSessions();
      return { message: 'Saved Gemini account #' + n, sessions: await sbPublicList() };
    }
    const tab = await sbFindTab(provider);
    if (!tab) throw new Error('Open ' + P.name + ' in a tab (' + P.origin + ') and make sure you are logged in, then try again');
    const { ls, path, ta, pw } = await sbReadLS(tab.id);
    const cookies = await sbReadCookies(provider);
    if (P.sessionCookies.length && !cookies.some((c) => P.sessionCookies.includes(c.name))) throw new Error('Not logged in on ' + P.name + ' (no session cookie found)');
    if (provider === 'deepseek' && (!sbDsToken(ls) || /sign_in|login/i.test(path))) throw new Error('Not logged in on DeepSeek');
    const tmp = { provider, cookies, ls };
    let who = provider === 'deepseek' ? await sbWho(provider, tmp) : { state: 'ok', identity: await sbLiveIdentity(provider) };
    if (provider === 'deepseek' && who.state !== 'ok') {
      const pageLooksLoggedIn = ta && !pw && !/sign_in|login/i.test(path);
      if (!pageLooksLoggedIn) throw new Error('This DeepSeek login is not valid (' + (who.note || 'the site rejected the token') + '). Log in again first.');
      who = { state: 'ok', identity: who.identity || '', note: 'DeepSeek API check said "' + (who.note || who.state) + '"; the page looks logged in, confirmed on first use' };
    }
    if (who.state === 'expired') throw new Error('This ' + P.name + ' login is not valid. Log in again first.');
    // same account saved twice? update it instead of adding a duplicate
    const tok = provider === 'deepseek' ? sbDsToken(ls) : '';  // first (userToken) is the identity of the login
    let s = st.sessions.find((x) => x.provider === provider && ((tok && sbDsToken(x.ls) === tok) || (who.identity && x.identity === who.identity)));
    if (!s) { s = { sid: provider + ':' + sbId(), provider }; st.sessions.push(s); }
    Object.assign(s, { label: (label && label.trim()) || s.label || (P.name + (who.identity ? ' ' + who.identity : ' account')), cookies, ls, state: 'ok', identity: who.identity || s.identity || '', note: who.note || '', savedAt: Date.now() });
    st.active[provider] = s.sid;   // the browser currently holds exactly this login
    await sbStore(st.sessions, st.active); await sbReportSessions();
    return { message: 'Saved: ' + s.label + (s.identity ? ' (' + s.identity + ')' : ''), sessions: await sbPublicList() };
  },
  async session_verify({ sid }) {
    const st = await sbLoad(); const list = sid ? st.sessions.filter((s) => s.sid === sid) : st.sessions;
    let ok = 0, bad = 0, unk = 0;
    for (const s of list) {
      let r;
      if (s.authuser != null) { const x = await sbTimed('https://gemini.google.com/u/' + s.authuser + '/app', { credentials: 'include', cache: 'no-store' }, 15000).catch(() => null); r = !x ? { state: 'unknown', note: 'network' } : /accounts\.google\.com/.test(x.url) ? { state: 'expired', note: 'signed out of this Google account' } : { state: 'ok' }; }
      else r = await sbWho(s.provider, s);
      s.state = r.state; s.note = r.note || ''; if (r.identity) s.identity = r.identity;
      if (r.state === 'ok') ok++; else if (r.state === 'expired') bad++; else unk++;
      await sbSleep(250);
    }
    await sbStore(st.sessions); await sbReportSessions();
    return { message: ok + ' ok, ' + bad + ' expired' + (unk ? ', ' + unk + ' unknown' : ''), sessions: await sbPublicList() };
  },
  async session_remove({ sid }) {
    const st = await sbLoad(); st.sessions = st.sessions.filter((s) => s.sid !== sid);
    for (const k of Object.keys(st.active)) if (st.active[k] === sid) delete st.active[k];
    await sbStore(st.sessions, st.active); await sbReportSessions();
    return { message: 'Removed', sessions: await sbPublicList() };
  },
};

// Make the browser hold session `sid`. Returns the URL to open.
async function sbActivate(provider, sid) {
  const P = SB_PROVIDERS[provider]; const st = await sbLoad();
  const s = sid ? st.sessions.find((x) => x.sid === sid) : null;
  if (P.mode === 'authuser') return { url: 'https://gemini.google.com/u/' + (s && s.authuser != null ? s.authuser : 0) + '/app', session: s, swapped: false };
  if (!s) return { url: P.start, session: null, swapped: false };   // no saved login: use whatever the browser has
  if (s.state === 'expired') { const e = new Error(P.name + ' login "' + s.label + '" is expired'); e.kind = 'login'; throw e; }
  if (st.active[provider] === s.sid) return { url: P.start, session: s, swapped: false };
  await sbClearCookies(provider); await sbSetCookies(s.cookies);
  st.active[provider] = s.sid; await sbStore(st.sessions, st.active);
  return { url: P.start, session: s, swapped: true };
}
// keep refreshed tokens: copy the live cookies/localStorage back into the saved session
async function sbCapture(provider, sid, tabId) {
  const P = SB_PROVIDERS[provider]; if (!sid || P.mode === 'authuser') return;
  try {
    const st = await sbLoad(); const s = st.sessions.find((x) => x.sid === sid); if (!s || st.active[provider] !== sid) return;
    const cookies = await sbReadCookies(provider); if (cookies.length) s.cookies = cookies;
    if (tabId) { const { ls } = await sbReadLS(tabId); if (provider !== 'deepseek' || sbDsToken(ls)) s.ls = ls; }
    s.state = 'ok'; s.note = ''; await sbStore(st.sessions);
  } catch (e) {}
}
async function sbMarkExpired(sid, note) { const st = await sbLoad(); const s = st.sessions.find((x) => x.sid === sid); if (s) { s.state = 'expired'; s.note = note || 'login expired'; await sbStore(st.sessions); await sbReportSessions(); } }
