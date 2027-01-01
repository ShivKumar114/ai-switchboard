'use strict';
// Connects the browser agent and the manual browser controls to the panel. Settings live in the store under "browser".
const { BrowserAgent } = require('./agent');
const { MODES, FREE_MINUTES, hardBlock, normHost, hostMatches, freeActive } = require('./policy');
const { uid, redact } = require('../util');

const DEFAULTS = { mode: 'sites', allowed: [], blocked: [], freeUntil: 0, maxSteps: 25 };
const MAX_LIST = 200;
const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; };

function createBrowserHost({ store, bridge, engine, post, toast, pushState, audit, now = () => Date.now() }) {
  let info = null, infoAt = 0, run = null, last = null; const pending = new Map();

  const settings = () => {
    const s = Object.assign({}, DEFAULTS, store.get('browser', {}) || {});
    if (!MODES[s.mode]) s.mode = 'sites';
    s.allowed = (Array.isArray(s.allowed) ? s.allowed : []).map(normHost).filter(Boolean).slice(0, MAX_LIST);
    s.blocked = (Array.isArray(s.blocked) ? s.blocked : []).map(normHost).filter(Boolean).slice(0, MAX_LIST);
    s.maxSteps = Math.max(1, Math.min(60, +s.maxSteps || 25)); s.freeUntil = +s.freeUntil || 0;
    return s;
  };
  const save = (patch) => store.set('browser', Object.assign({}, settings(), patch));
  const call = async (cmd, args) => { const r = await bridge.command(cmd, args || {}, 70000); return r.data || {}; };

  function state() {
    const s = settings(); const fa = freeActive(s.freeUntil, now());
    return { settings: s, freeActive: fa, freeLeftMs: fa ? s.freeUntil - now() : 0, modes: MODES, freeMinutes: FREE_MINUTES, info, infoAt, connected: !!bridge.status().connected,
      running: run ? { runId: run.runId, goal: run.goal, step: run.step, max: run.max, events: run.events.slice(-60) } : null,
      confirm: [...pending.values()].map((p) => ({ id: p.id, text: p.text, reason: p.reason, host: p.host, offerAllow: p.offerAllow }))[0] || null,
      last };
  }

  async function refresh() {
    try { const st = await call('browser_state'); const tabs = await call('browser_tabs', { all: true }); info = { ok: true, chrome: st, tabs: tabs.tabs || [] }; }
    catch (e) { info = { ok: false, error: redact(String(e.message || e)), kind: e.kind || 'other' }; }
    infoAt = now(); pushState();
  }

  function askUser({ id, text, reason, host, offerAllow, signal }) {
    return new Promise((resolve) => {
      const done = (v) => { clearTimeout(t); pending.delete(id); pushState(); resolve(v); };
      const t = setTimeout(() => done({ ok: false }), 5 * 60000);
      pending.set(id, { id, text, reason, host, offerAllow, done });
      if (signal) signal.addEventListener('abort', () => done({ ok: false }), { once: true });
      post({ t: 'browserConfirm', id }); pushState();
    });
  }

  const agent = new BrowserAgent({
    engine, call, getSettings: settings, audit, now,
    emit: (e) => { if (run && run.runId === e.runId) { run.step = e.n; run.events.push(Object.assign({ at: now() }, e, { text: redact(String(e.text || '')), thought: e.thought ? redact(String(e.thought)) : undefined })); if (run.events.length > 120) run.events.shift(); pushState(); } },
    confirm: (req) => askUser(req),
    addAllowed: async (h) => { const s = settings(); if (!s.allowed.includes(h) && s.allowed.length < MAX_LIST) save({ allowed: s.allowed.concat(h) }); pushState(); },
  });

  async function startRun(m) {
    if (run) return toast('warn', 'An agent is already running. Stop it first.');
    const goal = clip(String(m.goal || '').trim(), 2000); if (!goal) return toast('warn', 'Write what you want the browser to do.');
    const s = settings();
    if (s.mode === 'free' && !freeActive(s.freeUntil, now())) return toast('warn', 'Free mode is off. Turn it on (with a time limit) or pick another mode.');
    let st; try { st = await call('browser_state'); } catch (e) { return toast('error', e.kind === 'bridge' ? 'Chrome is not connected. Pair the Switchboard Bridge first.' : redact(e.message)); }
    if (st.killed) return toast('warn', 'Browser control is stopped. Press Resume first.');
    if (!st.allSites && !(st.origins || []).length) return toast('warn', 'Chrome has not been given access to any website yet. Open the Chrome control center, then Browser control, and allow websites.');
    const startUrl = m.startUrl ? String(m.startUrl).trim() : '';
    if (startUrl) { const why = hardBlock(/^https?:\/\//i.test(startUrl) ? startUrl : 'https://' + startUrl); if (why) return toast('error', why); }
    const ac = new AbortController(); const runId = uid('brw');
    run = { runId, goal, step: 0, max: Math.min(60, +m.maxSteps || s.maxSteps), events: [], ac };
    last = null; pushState();
    (async () => {
      let r;
      try { r = await agent.run({ id: runId, goal, startUrl, tabId: m.tabId ? +m.tabId : 0, maxSteps: run.max, signal: ac.signal }); }
      catch (e) { r = { ok: false, why: redact(String(e.message || e)), steps: run ? run.step : 0, answer: '' }; }
      last = { runId, goal: clip(goal, 200), ok: !!r.ok, why: r.why || '', answer: redact(r.answer || ''), steps: r.steps || 0, at: now() };
      run = null; for (const p of [...pending.values()]) p.done({ ok: false });
      post({ t: 'browserDone', runId, ok: last.ok }); pushState(); refresh();
    })();
  }

  async function stopAll(why) {
    if (run) run.ac.abort(); for (const p of [...pending.values()]) p.done({ ok: false });
    try { await call('browser_kill', { why: why || 'Stopped from VS Code' }); } catch (e) {}
    toast('info', 'Stopped. Browser control stays off until you press Resume.'); refresh();
  }

  async function manual(m, fn) { try { const d = await fn(); return d; } catch (e) { toast(e.kind === 'stopped' ? 'warn' : 'error', redact(String(e.message || e)).slice(0, 300)); return null; } }

  async function handle(m) {
    if (!m || typeof m.t !== 'string' || !m.t.startsWith('browser.')) return false;
    const s = settings();
    switch (m.t) {
      case 'browser.refresh': await refresh(); return true;
      case 'browser.settings': {
        const p = {}; if (m.patch && MODES[m.patch.mode]) { p.mode = m.patch.mode; if (p.mode !== 'free') p.freeUntil = 0; }
        if (m.patch && m.patch.maxSteps != null) p.maxSteps = Math.max(1, Math.min(60, +m.patch.maxSteps || 25));
        save(p); pushState(); return true;
      }
      case 'browser.allow.add': { const h = normHost(m.host); if (!h) { toast('warn', 'Type a website like example.com'); return true; } const why = hardBlock('https://' + h + '/'); if (why) { toast('warn', h + ' can never be allowed. ' + why); return true; } if (s.allowed.length >= MAX_LIST) { toast('warn', 'The list is full.'); return true; } if (!s.allowed.includes(h)) save({ allowed: s.allowed.concat(h) }); pushState(); return true; }
      case 'browser.allow.remove': save({ allowed: s.allowed.filter((x) => x !== normHost(m.host)) }); pushState(); return true;
      case 'browser.block.add': { const h = normHost(m.host); if (!h) { toast('warn', 'Type a website like example.com'); return true; } if (!s.blocked.includes(h) && s.blocked.length < MAX_LIST) save({ blocked: s.blocked.concat(h), allowed: s.allowed.filter((x) => x !== h) }); pushState(); return true; }
      case 'browser.block.remove': save({ blocked: s.blocked.filter((x) => x !== normHost(m.host)) }); pushState(); return true;
      case 'browser.free.on': { const mins = FREE_MINUTES.includes(+m.minutes) ? +m.minutes : 30; save({ mode: 'free', freeUntil: now() + mins * 60000 }); toast('warn', 'Free mode is on for ' + mins + ' minutes. Bank, payment and sign-in pages stay blocked.'); pushState(); return true; }
      case 'browser.free.off': save({ mode: s.mode === 'free' ? 'sites' : s.mode, freeUntil: 0 }); pushState(); return true;
      case 'browser.stop': await stopAll(); return true;
      case 'browser.resume': await manual(m, () => call('browser_resume')); toast('info', 'Browser control resumed.'); await refresh(); return true;
      case 'browser.run': await startRun(m); return true;
      case 'browser.confirm': { const p = pending.get(String(m.id)); if (p) p.done({ ok: !!m.ok, allowSite: !!m.allowSite }); return true; }
      case 'browser.options': await manual(m, () => call('browser_open_options')); return true;
      case 'browser.open': {
        let u = String(m.url || '').trim(); if (!u) { toast('warn', 'Type an address first.'); return true; } if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
        const why = hardBlock(u) || (hostMatches(u, s.blocked) ? 'You blocked this site.' : ''); if (why) { toast('warn', why); return true; }
        await manual(m, () => call('browser_open', { url: u })); await refresh(); return true;
      }
      case 'browser.adopt': await manual(m, () => call('browser_adopt', { tabId: +m.tabId })); await refresh(); return true;
      case 'browser.release': await manual(m, () => call('browser_release', { tabId: +m.tabId })); await refresh(); return true;
      case 'browser.close': await manual(m, () => call('browser_close', { tabId: +m.tabId })); await refresh(); return true;
      case 'browser.activate': await manual(m, () => call('browser_activate', { tabId: +m.tabId })); return true;
      case 'browser.nav': {
        let args = { tabId: +m.tabId }; if (m.url) { let u = String(m.url).trim(); if (!/^https?:\/\//i.test(u)) u = 'https://' + u; const why = hardBlock(u) || (hostMatches(u, s.blocked) ? 'You blocked this site.' : ''); if (why) { toast('warn', why); return true; } args.url = u; } else args.action = ['back', 'forward', 'reload'].includes(m.action) ? m.action : 'reload';
        await manual(m, () => call('browser_nav', args)); await refresh(); return true;
      }
      case 'browser.snapshot': { const d = await manual(m, () => call('browser_snapshot', { tabId: +m.tabId })); if (d) post({ t: 'browserSnapshot', tabId: +m.tabId, snap: { url: d.url, title: d.title, elements: (d.elements || []).slice(0, 160), text: clip(d.text, 1500), note: d.note || '', hasPassword: !!d.hasPassword } }); return true; }
      case 'browser.act': {
        const act = String(m.action || ''); if (!['click', 'type', 'select', 'scroll', 'key', 'wait', 'find'].includes(act)) return true;
        const d = await manual(m, () => call('browser_act', { tabId: +m.tabId, action: act, args: m.args || {} })); if (d) { toast('info', clip(d.message || 'Done', 120)); }
        await refresh(); return true;
      }
      case 'browser.screenshot': { const d = await manual(m, () => call('browser_screenshot', { tabId: +m.tabId })); if (d && d.image) post({ t: 'browserShot', tabId: +m.tabId, image: d.image }); return true; }
      default: return true;
    }
  }
  async function shutdown() { if (!run) { for (const p of [...pending.values()]) p.done({ ok: false }); return; } await stopAll('VS Code closed while the agent was running'); }
  return { state, handle, stopAll, shutdown, refresh, agent };
}
module.exports = { createBrowserHost, DEFAULTS };
