// Runs one prompt on a chat site: right login -> window -> inject adapter -> stream progress -> result.
const SBA = { pend: {}, running: 0, locks: {} };
const SB_LOGIN_URL = { deepseek: /sign_in|\/login/i, claude: /^\/(login|logout)/i, chatgpt: /^\/auth\//i, gemini: null };

function sbLock(provider, fn) {   // cookie swaps are browser-global, so one job per provider at a time
  const prev = SBA.locks[provider] || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  SBA.locks[provider] = run.catch(() => {});
  return run;
}
async function sbWaitComplete(tabId, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const t = await chrome.tabs.get(tabId).catch(() => null); if (!t) throw new Error('window was closed'); if (t.status === 'complete') return t; await sbSleep(200); }
  throw Object.assign(new Error('page did not finish loading'), { kind: 'network' });
}
async function sbOpenWindow(url, mode) {
  const o = { url, type: 'normal', focused: mode === 'normal' };
  if (mode === 'peek') Object.assign(o, { width: 560, height: 700, left: 24, top: 24, focused: false });
  if (mode === 'minimized') o.state = 'minimized';
  const w = await chrome.windows.create(o);
  const tab = (w.tabs && w.tabs[0]) || (await chrome.tabs.query({ windowId: w.id }))[0];
  if (mode === 'minimized') await chrome.windows.update(w.id, { state: 'minimized' }).catch(() => {});
  return { windowId: w.id, tabId: tab.id };
}
async function sbTrustedEnter(tabId) {   // some sites ignore synthetic Enter; Chrome's debugger sends a real one
  const t = { tabId };
  await chrome.debugger.attach(t, '1.3');
  try {
    await chrome.debugger.sendCommand(t, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await chrome.debugger.sendCommand(t, 'Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text: '\r', unmodifiedText: '\r' }, k));
    await chrome.debugger.sendCommand(t, 'Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, k));
  } finally { await chrome.debugger.detach(t).catch(() => {}); }
}

async function sbPostRetry(path, body, tries) {
  for (let i = 0; i < (tries || 4); i++) { try { return await sbPost(path, body); } catch (e) { await sbSleep(600 * (i + 1)); } }
  return null;
}
const sbBridgeSink = (job) => ({
  progress: (p) => sbPost('/v1/jobs/' + job.id + '/progress', p),
  result: (r) => sbPostRetry('/v1/jobs/' + job.id + '/result', r),
});
function sbLocalSink() { const o = { steps: [], final: null }; o.progress = async (p) => { if (p.step) o.steps.push(p.step); return {}; }; o.result = async (r) => { o.final = r; }; return o; }

// Runs one prompt; reports through `sink`. Used for jobs from VS Code and for local tests.
async function sbRunAsk(job, sink) {
  const provider = job.provider; const P = SB_PROVIDERS[provider];
  const cfg = await sbCfg();
  const fail = (kind, message, extra) => sink.result({ ok: false, error: Object.assign({ kind, message }, extra || {}) });
  if (!P) return fail('other', 'Unknown provider ' + provider);
  SBA.running++; sbLog('info', 'job ' + job.id.slice(-6) + ' start: ' + provider + (job.sid ? ' ' + job.sid : ''));
  try {
    await sbLock(provider, async () => {
      let win = null, keep = false, sess = null; const t0 = Date.now();
      try {
        const act = await sbActivate(provider, job.sid); sess = act.session;
        win = await sbOpenWindow(act.url, cfg.windowMode);
        let tab = await sbWaitComplete(win.tabId, 45000);
        if (act.swapped && sess && Object.keys(sess.ls || {}).length) { await sbWriteLS(win.tabId, sess.ls); await chrome.tabs.reload(win.tabId); await sbSleep(400); tab = await sbWaitComplete(win.tabId, 45000); }
        const u = new URL(tab.url || act.url);
        if (/accounts\.google\.com$/.test(u.host) || (SB_LOGIN_URL[provider] && SB_LOGIN_URL[provider].test(u.pathname))) throw Object.assign(new Error(P.name + ' is not logged in' + (sess ? ' for "' + sess.label + '"' : '')), { kind: 'login' });

        await chrome.scripting.executeScript({ target: { tabId: win.tabId }, files: ['adapters/md.js', 'adapters/engine.js', 'adapters/' + provider + '.js'] });
        const pend = SBA.pend[job.id] = { tabId: win.tabId, cancelled: false, lastPost: 0, sink };
        const result = new Promise((resolve) => { pend.resolve = resolve; });
        const closed = new Promise((resolve) => { pend.onClosed = (id) => { if (id === win.windowId) resolve({ ok: false, error: { kind: 'other', message: 'The browser window was closed before the answer finished' } }); }; });
        chrome.windows.onRemoved.addListener(pend.onClosed);
        try {
          await chrome.tabs.sendMessage(win.tabId, { type: 'SB_ASK', provider, job: { id: job.id, prompt: job.prompt, timeoutMs: job.timeoutMs } });
          const hard = new Promise((resolve) => { pend.hardTimer = setTimeout(() => resolve({ ok: false, error: { kind: 'timeout', message: 'No answer in time' } }), (job.timeoutMs || 240000) + 5000); });
          const res = await Promise.race([result, closed, hard]);
          clearTimeout(pend.hardTimer);
          if (res.ok) {
            await sbCapture(provider, job.sid, win.tabId);
            sbLog('info', 'job ' + job.id.slice(-6) + ' ok in ' + Math.round((Date.now() - t0) / 100) / 10 + 's, ' + (res.text || '').length + ' chars');
            await sink.result({ ok: true, text: res.text, meta: { account: sess ? sess.label : '' } });
          } else {
            const k = res.error && res.error.kind;
            sbLog('warn', 'job ' + job.id.slice(-6) + ' failed: ' + k + ' - ' + String(res.error && res.error.message).slice(0, 160));
            if (k === 'login' && job.sid) await sbMarkExpired(job.sid, res.error.message);
            keep = cfg.keepOpenOnError && (k === 'login' || k === 'other');
            await sink.result({ ok: false, error: res.error });
          }
        } finally { chrome.windows.onRemoved.removeListener(pend.onClosed); delete SBA.pend[job.id]; }
      } catch (e) {
        sbLog('warn', 'job ' + job.id.slice(-6) + ' error: ' + (e.kind || 'other') + ' - ' + String(e.message || e).slice(0, 160));
        keep = cfg.keepOpenOnError && (e.kind === 'login');
        if (e.kind === 'login' && job.sid) await sbMarkExpired(job.sid, e.message);
        await fail(e.kind || 'other', String(e.message || e).slice(0, 300));
      } finally {
        if (win && !keep) chrome.windows.remove(win.windowId).catch(() => {});
      }
    });
  } finally { SBA.running--; }
}
const sbHandleAsk = (job) => sbRunAsk(job, sbBridgeSink(job));

// page -> background messages
function sbOnPageMessage(msg, sender, reply) {
  if (msg.type === 'SB_BROWSER_STOP') { sbbSetKilled(true, 'Stopped from the page').then(() => reply({ ok: true })); return true; }
  if (msg.type === 'SB_ENTER') { if (sender.tab) sbTrustedEnter(sender.tab.id).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message })); return true; }
  const p = SBA.pend[msg.jobId]; if (!p) return;
  if (msg.type === 'SB_PROGRESS') {
    const now = Date.now(); if (now - p.lastPost < 600) return; p.lastPost = now;
    Promise.resolve(p.sink.progress({ text: msg.text, step: msg.step })).then((r) => {
      if (r && r.cancel && !p.cancelled) { p.cancelled = true; chrome.tabs.sendMessage(p.tabId, { type: 'SB_CANCEL' }).catch(() => {}); p.resolve({ ok: false, error: { kind: 'cancelled', message: 'Cancelled' } }); }
    }).catch(() => {});
    return;
  }
  if (msg.type === 'SB_RESULT') { p.resolve(msg.ok ? { ok: true, text: msg.text } : { ok: false, error: msg.error }); }
}
