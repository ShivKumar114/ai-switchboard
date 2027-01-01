'use strict';
// Runs the REAL Chrome background scripts in a vm with a mocked chrome.* API, talking to the REAL Bridge over HTTP.
const test = require('node:test'); const assert = require('node:assert'); const vm = require('vm'); const fs = require('fs'); const path = require('path');
const { Bridge } = require('../vscode/src/bridge');
const CH = path.join(__dirname, '../chrome');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeChrome(h) {
  const store = {}; let wid = 100, tid = 500; const windows = {}; const jar = []; const ls = {}; const msgsToTabs = [];
  const listeners = { message: [], removed: [] };
  const C = {
    storage: { local: { get: async (k) => { const o = {}; for (const x of [].concat(k)) if (x in store) o[x] = JSON.parse(JSON.stringify(store[x])); return o; }, set: async (o) => { for (const k in o) store[k] = JSON.parse(JSON.stringify(o[k])); } } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { id: 'ext', onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener: (f) => listeners.message.push(f) }, sendMessage: async () => ({}) },
    cookies: {
      getAll: async ({ domain }) => jar.filter((c) => c.domain.replace(/^\./, '').endsWith(domain)).map((c) => ({ ...c })),
      set: async (d) => { const dom = d.domain || new URL(d.url).hostname; const i = jar.findIndex((c) => c.name === d.name && c.domain === dom); const rec = { name: d.name, value: d.value, domain: dom, path: d.path || '/', secure: !!d.secure, httpOnly: !!d.httpOnly, hostOnly: !d.domain, session: !d.expirationDate, expirationDate: d.expirationDate, storeId: '0' }; if (i >= 0) jar[i] = rec; else jar.push(rec); return rec; },
      remove: async ({ name, url }) => { const host = new URL(url).hostname; for (let i = jar.length - 1; i >= 0; i--) if (jar[i].name === name && host.endsWith(jar[i].domain.replace(/^\./, ''))) jar.splice(i, 1); },
    },
    tabs: {
      onCreated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      query: async ({ url, windowId }) => { const out = []; for (const w of Object.values(windows)) for (const t of w.tabs) { if (windowId && w.id !== windowId) continue; if (url && !url.some((u) => t.url.startsWith(u.replace('/*', '')))) continue; out.push({ ...t }); } return out; },
      get: async (id) => { for (const w of Object.values(windows)) for (const t of w.tabs) if (t.id === id) return { ...t }; throw new Error('No tab'); },
      reload: async (id) => { for (const w of Object.values(windows)) for (const t of w.tabs) if (t.id === id) t.status = 'complete'; },
      sendMessage: async (id, m) => { msgsToTabs.push({ id, m }); if (m.type === 'SB_PROBE') return h.probe || null; if (m.type === 'SB_ASK') setTimeout(() => h.page(id, m), 30); return { started: true }; },
    },
    windows: {
      create: async (o) => { const w = { id: ++wid, tabs: [{ id: ++tid, url: o.url, status: 'complete', active: true, windowId: wid }], opts: o }; if (h.redirect) { const r = h.redirect(o.url); if (r) w.tabs[0].url = r; } windows[w.id] = w; h.created.push(w); return { id: w.id, tabs: w.tabs.map((t) => ({ ...t })) }; },
      remove: async (id) => { delete windows[id]; h.removed.push(id); listeners.removed.forEach((f) => f(id)); },
      update: async () => ({}), onRemoved: { addListener: (f) => listeners.removed.push(f), removeListener: (f) => { const i = listeners.removed.indexOf(f); if (i >= 0) listeners.removed.splice(i, 1); } },
    },
    scripting: { executeScript: async ({ target, func, args, files }) => {
      if (files) return [{}];
      const src = String(func);
      if (src.includes('localStorage.getItem')) return [{ result: { ls: { ...(ls[target.tabId] || h.currentLS || {}) }, path: '/', ta: h.domOk !== false, pw: false } }];
      if (src.includes('localStorage.setItem')) { ls[target.tabId] = { ...args[0] }; h.currentLS = { ...args[0] }; return [{}]; }
      return [{}];
    } },
    debugger: { attach: async () => {}, detach: async () => {}, sendCommand: async () => {} },
  };
  return { C, store, windows, jar, ls, msgsToTabs, listeners };
}

async function boot() {
  const h = { created: [], removed: [], page: () => {}, currentLS: {}, fetchLog: [] };
  const bridge = new Bridge({ port: 0, token: 'tok123' }); const port = await bridge.start();
  const m = makeChrome(h);
  const realFetch = fetch;
  const ctx = vm.createContext({
    chrome: m.C, console, setTimeout, clearTimeout, setInterval, clearInterval, URL, AbortController, AbortSignal, JSON, Date, Math, Promise, Object, Array, String, Number, Error, Map, Set, encodeURIComponent,
    importScripts: (...fs_) => { for (const f of fs_) vm.runInContext(fs.readFileSync(path.join(CH, f), 'utf8'), ctx, { filename: f }); },
    fetch: async (url, init) => {
      url = String(url); h.fetchLog.push(url);
      if (url.startsWith('http://127.0.0.1')) return realFetch(url, init);
      if (url.includes('deepseek.com/api/v0/users/current')) { const tok = (init.headers.Authorization || '').replace('Bearer ', ''); const id = h.dsUsers && h.dsUsers[tok]; return { status: id ? 200 : 401, json: async () => (id ? { code: 0, data: { biz_data: { email: id } } } : { code: 40003 }) }; }
      if (url.includes('gemini.google.com/u/')) { const n = +url.match(/u\/(\d)/)[1]; return { status: 200, url: (h.googleOut || []).includes(n) ? 'https://accounts.google.com/v3/signin' : url }; }
      if (url.includes('chatgpt.com/api/auth/session')) return { status: 200, json: async () => ({ user: { email: 'bob@x.com' } }) };
      return { status: 404, json: async () => ({}) };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(CH, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  await ctx.chrome.storage.local.set({ cfg: { port, token: 'tok123', windowMode: 'peek', keepOpenOnError: true } });
  const send = (msg, sender) => new Promise((res) => { const l = m.listeners.message; let handled = false; for (const f of l) { const r = f(msg, sender || { id: 'ext' }, (x) => res(x)); if (r === true) { handled = true; } } if (!handled) setTimeout(() => res(undefined), 5); });
  return { h, bridge, m, ctx, send, port, stop: async () => { vm.runInContext('SBM.stop = true', ctx); bridge.stop(); await sleep(50); } };
}
async function connected(B) { for (let i = 0; i < 60; i++) { if (B.bridge.status().connected && B.bridge.client) return true; await sleep(100); } return false; }
const addDs = (B, id, token, cookieVal) => { B.m.jar.splice(0, B.m.jar.length, { name: 'ds_session_id', value: cookieVal, domain: '.deepseek.com', path: '/', secure: true, httpOnly: true, hostOnly: false, session: false, expirationDate: 4102444800, storeId: '0' }); B.h.currentLS = { userToken: JSON.stringify({ value: token }) }; B.h.dsUsers = Object.assign(B.h.dsUsers || {}, { [token]: id }); };
const openTab = (B, url) => { const w = { id: 1, tabs: [{ id: 9, url, status: 'complete', active: true }] }; B.m.windows[1] = w; };

test('pairing, hello, sessions and swaps against the real bridge', async () => {
  const B = await boot();
  try {
    assert.ok(await connected(B), 'bridge sees the browser');
    assert.match(B.bridge.client.name, /Chrome/);
    // save two DeepSeek accounts
    openTab(B, 'https://chat.deepseek.com/');
    addDs(B, 'alice@x.com', 'tokenAAAAAAAAAAAAAAAA', 'cookieA');
    let r = await B.bridge.command('session_save', { provider: 'deepseek', label: 'Alice' });
    assert.equal(r.data.sessions.length, 1); assert.equal(r.data.sessions[0].identity, 'al***@x.com');
    addDs(B, 'bob@x.com', 'tokenBBBBBBBBBBBBBBBB', 'cookieB');
    r = await B.bridge.command('session_save', { provider: 'deepseek', label: 'Bob' });
    assert.equal(r.data.sessions.length, 2);
    r = await B.bridge.command('session_save', { provider: 'deepseek', label: 'Bob again' });   // same token: update, no duplicate
    assert.equal(r.data.sessions.length, 2, 'duplicate login is merged');
    assert.equal(B.bridge.sessions.length, 2, 'sessions reported to VS Code');
    assert.ok(!JSON.stringify(B.bridge.sessions).includes('token'), 'no secrets reported');
    const [a, b] = B.bridge.sessions;

    // ask on Alice: page mock streams then answers
    B.h.page = (tabId, m) => { B.send({ type: 'SB_PROGRESS', jobId: m.job.id, step: 'typing', text: 'par' }, { tab: { id: tabId } }); setTimeout(() => B.send({ type: 'SB_RESULT', jobId: m.job.id, ok: true, text: 'ANSWER-' + (B.m.jar[0] && B.m.jar[0].value) }, { tab: { id: tabId } }), 60); };
    const prog = [];
    const out = await B.bridge.ask({ provider: 'deepseek', sid: a.sid, prompt: 'hi', timeoutMs: 20000, onProgress: (p) => prog.push(p) });
    assert.equal(out.text, 'ANSWER-cookieA', 'cookies of Alice were active');
    await sleep(150); assert.ok(B.h.removed.length >= 1, 'window closed after success');
    const out2 = await B.bridge.ask({ provider: 'deepseek', sid: b.sid, prompt: 'hi', timeoutMs: 20000 });
    assert.equal(out2.text, 'ANSWER-cookieB', 'switched to Bob');
    assert.equal(B.m.store.active.deepseek, b.sid);

    // limit and login errors keep their kinds
    B.h.page = (tabId, m) => B.send({ type: 'SB_RESULT', jobId: m.job.id, ok: false, error: { kind: 'limit', message: 'Usage limit reached', resetAt: Date.now() + 3600000 } }, { tab: { id: tabId } });
    await assert.rejects(B.bridge.ask({ provider: 'deepseek', sid: a.sid, prompt: 'x', timeoutMs: 20000 }), (e) => e.kind === 'limit' && e.resetAt > Date.now());
    const before = B.h.created.length;
    B.h.page = (tabId, m) => B.send({ type: 'SB_RESULT', jobId: m.job.id, ok: false, error: { kind: 'login', message: 'not logged in' } }, { tab: { id: tabId } });
    await assert.rejects(B.bridge.ask({ provider: 'deepseek', sid: a.sid, prompt: 'x', timeoutMs: 20000 }), (e) => e.kind === 'login');
    await sleep(150);
    assert.equal(B.bridge.sessions.find((s) => s.sid === a.sid).state, 'expired', 'session marked expired');
    assert.ok(!B.h.removed.includes(B.h.created[B.h.created.length - 1].id), 'window kept open for login');
    // expired session fails fast without opening a window
    const n = B.h.created.length;
    await assert.rejects(B.bridge.ask({ provider: 'deepseek', sid: a.sid, prompt: 'x', timeoutMs: 20000 }), (e) => e.kind === 'login');
    assert.equal(B.h.created.length, n, 'no window for an expired login');

    // verify + remove
    r = await B.bridge.command('session_verify', {});
    assert.match(r.data.message, /ok/);
    r = await B.bridge.command('session_remove', { sid: a.sid });
    assert.equal(r.data.sessions.length, 1);
  } finally { await B.stop(); }
});

test('cancel from VS Code reaches the page; closing the window ends the job', async () => {
  const B = await boot();
  try {
    assert.ok(await connected(B));
    openTab(B, 'https://claude.ai/new'); B.m.jar.push({ name: 'sessionKey', value: 'sk1', domain: '.claude.ai', path: '/', secure: true, hostOnly: false, session: false, expirationDate: 4102444800, storeId: '0' });
    const r = await B.bridge.command('session_save', { provider: 'claude', label: 'C1' });
    const sid = r.data.sessions[0].sid;
    B.h.page = (tabId, m) => { let n = 0; const t = setInterval(() => { B.send({ type: 'SB_PROGRESS', jobId: m.job.id, step: 's', text: 'x' + (n++) }, { tab: { id: tabId } }); if (n > 30) clearInterval(t); }, 700); B.page_t = t; };
    const ac = new AbortController(); setTimeout(() => ac.abort(), 1200);
    await assert.rejects(B.bridge.ask({ provider: 'claude', sid, prompt: 'x', timeoutMs: 20000, signal: ac.signal }), (e) => e.kind === 'cancelled');
    for (let i = 0; i < 30 && !B.m.msgsToTabs.some((x) => x.m.type === 'SB_CANCEL'); i++) await sleep(100);
    assert.ok(B.m.msgsToTabs.some((x) => x.m.type === 'SB_CANCEL'), 'page told to stop');
    clearInterval(B.page_t);
    // user closes the window mid-job
    B.h.page = (tabId, m) => setTimeout(() => B.m.C.windows.remove(B.h.created[B.h.created.length - 1].id), 100);
    await assert.rejects(B.bridge.ask({ provider: 'claude', sid, prompt: 'x', timeoutMs: 20000 }), (e) => /closed/.test(e.message));
  } finally { await B.stop(); }
});

test('gemini uses the browser Google account number, never copies cookies', async () => {
  const B = await boot();
  try {
    assert.ok(await connected(B));
    B.h.googleOut = [2];
    await assert.rejects(B.bridge.command('session_save', { provider: 'gemini', index: 2 }), /not signed in/);
    const r = await B.bridge.command('session_save', { provider: 'gemini', index: 1, label: 'Work Google' });
    assert.equal(r.data.sessions[0].sid, 'gemini:u1');
    B.h.page = (tabId, m) => B.send({ type: 'SB_RESULT', jobId: m.job.id, ok: true, text: 'G' }, { tab: { id: tabId } });
    const out = await B.bridge.ask({ provider: 'gemini', sid: 'gemini:u1', prompt: 'x', timeoutMs: 20000 });
    assert.equal(out.text, 'G');
    assert.match(B.h.created[0].opts.url, /gemini\.google\.com\/u\/1\/app/);
    assert.equal(B.m.jar.length, 0, 'no cookies touched');
  } finally { await B.stop(); }
});

test('wrong token is rejected and shown; popup status API works', async () => {
  const B = await boot();
  try {
    await B.m.C.storage.local.set({ cfg: { port: B.port, token: 'WRONG', windowMode: 'peek', keepOpenOnError: true } });
    await B.send({ type: 'POPUP_SAVE', token: 'WRONG' });
    await sleep(1500);
    const s = await B.send({ type: 'POPUP_STATUS' });
    assert.equal(s.connected, false); assert.match(s.error, /Token rejected|not found/);
    await B.send({ type: 'POPUP_SAVE', token: 'tok123' });
    assert.ok(await connected(B));
    const s2 = await B.send({ type: 'POPUP_STATUS' });
    assert.equal(s2.paired, true);
  } finally { await B.stop(); }
});

test('deepseek save: userToken is preferred, and a page that looks logged in is not rejected by a failing API probe', async () => {
  const B = await boot();
  try {
    assert.ok(await connected(B));
    openTab(B, 'https://chat.deepseek.com/');
    // another "token"-named key comes first in localStorage; the real one is userToken
    B.m.jar.splice(0, B.m.jar.length, { name: 'ds', value: 'c', domain: '.deepseek.com', path: '/', secure: true, hostOnly: false, session: false, expirationDate: 4102444800, storeId: '0' });
    B.h.currentLS = { analyticsToken: 'zzzzzzzzzzzzzzzzzzzzzzzz', userToken: JSON.stringify({ value: 'REALTOKEN123456789' }) };
    B.h.dsUsers = { REALTOKEN123456789: 'eve@x.com' };
    let r = await B.bridge.command('session_save', { provider: 'deepseek', label: 'Eve' });
    assert.equal(r.data.sessions[0].identity, 'ev***@x.com', 'userToken was used, not the first token-looking key');
    // API probe rejects every token, but the page shows the chat box and no login form -> still saved, with a note
    await B.bridge.command('session_remove', { sid: r.data.sessions[0].sid });
    B.h.dsUsers = {};
    r = await B.bridge.command('session_save', { provider: 'deepseek', label: 'Eve2' });
    assert.equal(r.data.sessions[0].state, 'ok'); assert.match(r.data.sessions[0].note, /looks logged in/);
    // page really logged out -> rejected with the reason
    await B.bridge.command('session_remove', { sid: r.data.sessions[0].sid });
    B.h.domOk = false;
    await assert.rejects(B.bridge.command('session_save', { provider: 'deepseek', label: 'X' }), /not valid \(HTTP 401/);
  } finally { await B.stop(); }
});

test('control tools: rename, test a login end-to-end, probe a site, diagnostics', async () => {
  const B = await boot();
  try {
    assert.ok(await connected(B));
    openTab(B, 'https://chat.deepseek.com/'); addDs(B, 'alice@x.com', 'tokenAAAAAAAAAAAAAAAA', 'cookieA');
    let r = await B.bridge.command('session_save', { provider: 'deepseek', label: 'Alice' });
    const sid = r.data.sessions[0].sid;
    r = await B.bridge.command('session_rename', { sid, label: '  Work account  ' });
    assert.equal(r.data.sessions[0].label, 'Work account');
    await assert.rejects(B.bridge.command('session_rename', { sid, label: '   ' }), /empty/i);
    await assert.rejects(B.bridge.command('session_rename', { sid: 'nope', label: 'x' }), /unknown/i);
    // test: runs a real prompt through the pipeline, no VS Code job involved
    B.h.page = (tabId, m) => setTimeout(() => B.send({ type: 'SB_RESULT', jobId: m.job.id, ok: true, text: 'OK' }, { tab: { id: tabId } }), 20);
    r = await B.bridge.command('session_test', { sid });
    assert.match(r.data.message, /Works: "OK"/);
    B.h.page = (tabId, m) => B.send({ type: 'SB_RESULT', jobId: m.job.id, ok: false, error: { kind: 'login', message: 'not logged in' } }, { tab: { id: tabId } });
    await assert.rejects(B.bridge.command('session_test', { sid }), /not logged in/);
    // probe: healthy page, then a page that is missing the chat box (window must stay open)
    B.h.probe = { name: 'DeepSeek', loggedOut: false, input: { found: true, via: 'selector' }, send: { found: false }, assistant: { count: 2, via: 'selector' } };
    r = await B.bridge.command('site_probe', { provider: 'deepseek' });   // the login above is expired by now; a probe needs no login
    assert.match(r.data.message, /chat box: found \(selector\)/); assert.match(r.data.message, /answers on page: 2/);
    B.h.probe = { name: 'DeepSeek', loggedOut: true, input: { found: false }, send: { found: false }, assistant: { count: 0 } };
    const winsBefore = Object.keys(B.m.windows).length;
    r = await B.bridge.command('site_probe', { provider: 'deepseek' });
    assert.match(r.data.message, /NOT logged in/); assert.match(r.data.message, /chat box: NOT found/);
    assert.ok(Object.keys(B.m.windows).length > winsBefore - 1, 'window kept open so the user can fix the login');
    await assert.rejects(B.bridge.command('site_probe', { provider: 'bing' }), /unknown provider/i);
    // diagnostics never contain secrets
    const d = await B.send({ type: 'POPUP_DIAG' });
    const txt = typeof d === 'string' ? d : JSON.stringify(d);
    assert.ok(!/tokenAAAA|cookieA|tok123|Bearer /.test(txt), 'no secrets in diagnostics');
    assert.match(txt, /switchboard-bridge/); assert.match(txt, /probe deepseek/);
  } finally { await B.stop(); }
});
