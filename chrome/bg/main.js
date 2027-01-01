// Poll loop, pairing, popup API.
const SBM = { ac: null, loop: false, stop: false, connected: false, lastError: '', jobs: 0, lastHello: 0 };

async function sbHello() { await sbPost('/v1/hello', { name: 'Switchboard Chrome', version: SB_VERSION }); SBM.lastHello = Date.now(); await sbReportSessions(); }

async function sbRunCmd(job) {
  try {
    const fn = SB_CMDS[job.cmd]; if (!fn) throw new Error('Unknown command ' + job.cmd);
    const data = await fn(job.args || {});
    await sbPostRetry('/v1/jobs/' + job.id + '/result', { ok: true, text: '', data });
  } catch (e) { await sbPostRetry('/v1/jobs/' + job.id + '/result', { ok: false, error: { kind: e.kind || 'other', message: String(e.message || e).slice(0, 300) } }); }
}

async function sbLoop() {
  if (SBM.loop) return; SBM.loop = true; SBM.stop = false;
  let backoff = 1000;
  try {
    while (!SBM.stop) {
      const cfg = await sbCfg();
      if (!cfg.token) { SBM.connected = false; SBM.lastError = 'Not paired'; await sbSleep(500); continue; }
      try {
        if (!(await sbFindBridge())) { SBM.connected = false; SBM.lastError = SBC.lastError; await sbSleep(Math.min(backoff, 8000)); backoff = Math.min(backoff * 2, 8000); continue; }
        if (!SBM.connected || Date.now() - SBM.lastHello > 5 * 60000) await sbHello();
        if (!SBM.connected) sbLog('info', 'connected to VS Code at ' + SBC.base);
        SBM.connected = true; SBM.lastError = ''; backoff = 1000;
        if (SBA.running >= 4) { await sbSleep(500); continue; }
        SBM.ac = new AbortController();
        const r = await sbFetch('/v1/poll?wait=25', { signal: SBM.ac.signal });
        if (r.status === 204) continue;
        const d = await r.json(); if (!d || !d.job) continue;
        SBM.jobs++;
        const job = d.job;
        if (job.type === 'ask') sbHandleAsk(job).catch(() => {}); else if (job.type === 'cmd') sbRunCmd(job);
      } catch (e) { if (SBM.connected) sbLog('warn', 'connection lost: ' + String(e.message || e).slice(0, 120)); SBM.connected = false; SBM.lastError = String(e.message || e); await sbSleep(Math.min(backoff, 8000)); backoff = Math.min(backoff * 2, 8000); }
    }
  } finally { SBM.loop = false; }
}
function sbEnsure() { if (!SBM.loop) sbLoop(); }

chrome.alarms.create('sb-keep', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'sb-keep') sbEnsure(); });
chrome.runtime.onInstalled.addListener(sbEnsure);
chrome.runtime.onStartup.addListener(sbEnsure);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || !msg.type) return;
  if (msg.type.startsWith('SB_') && sender.tab) return sbOnPageMessage(msg, sender, reply);   // from content scripts
  if (sender.id !== chrome.runtime.id) return;
  if (msg.type === 'POPUP_STATUS') {
    (async () => { const cfg = await sbCfg(); reply({ paired: !!cfg.token, connected: SBM.connected, error: SBM.lastError, running: SBA.running, jobs: SBM.jobs, cfg: { port: cfg.port, windowMode: cfg.windowMode, keepOpenOnError: cfg.keepOpenOnError }, sessions: await sbPublicList(), version: SB_VERSION, log: SB_LOG.items.slice(-40).map((e) => ({ at: e.at, level: e.level, msg: e.msg })) }); })();
    return true;
  }
  if (msg.type === 'POPUP_DIAG') { sbDiagnostics().then((d) => reply({ ok: true, text: JSON.stringify(d, null, 2) })); return true; }
  if (msg.type === 'POPUP_SAVE') {
    (async () => { const patch = {}; if (typeof msg.token === 'string' && msg.token.trim()) patch.token = msg.token.trim(); if (msg.port) patch.port = Math.max(1024, Math.min(65000, +msg.port || 47821)); if (msg.windowMode) patch.windowMode = msg.windowMode; if (typeof msg.keepOpenOnError === 'boolean') patch.keepOpenOnError = msg.keepOpenOnError; await sbSetCfg(patch); SBC.base = ''; SBM.connected = false; try { SBM.ac && SBM.ac.abort(); } catch (e) {} sbEnsure(); reply({ ok: true }); })();
    return true;
  }
  if (msg.type === 'POPUP_CMD') {   // same commands the VS Code panel can send, runnable from the popup too
    (async () => { try { const fn = SB_CMDS[msg.cmd]; if (!fn) throw new Error('Unknown command'); reply({ ok: true, data: await fn(msg.args || {}) }); } catch (e) { reply({ ok: false, error: String(e.message || e) }); } })();
    return true;
  }
});
sbLogLoad().then(() => sbLog('info', 'service worker started v' + SB_VERSION));
sbEnsure();
