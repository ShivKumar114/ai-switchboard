// Extra commands: rename, test a saved login end-to-end, probe a chat site's page structure, diagnostics.
SB_CMDS.session_rename = async ({ sid, label }) => {
  label = String(label || '').trim().slice(0, 60); if (!label) throw new Error('Name cannot be empty');
  const st = await sbLoad(); const s = st.sessions.find((x) => x.sid === sid); if (!s) throw new Error('Unknown login');
  s.label = label; await sbStore(st.sessions); await sbReportSessions();
  return { message: 'Renamed', sessions: await sbPublicList() };
};

// Runs a tiny prompt through the real pipeline (cookie swap, window, adapter) without VS Code.
SB_CMDS.session_test = async ({ sid }) => {
  const st = await sbLoad(); const s = st.sessions.find((x) => x.sid === sid); if (!s) throw new Error('Unknown login');
  const sink = sbLocalSink(); const t0 = Date.now();
  await sbRunAsk({ id: 'local-' + sbId(), provider: s.provider, sid, prompt: 'Reply with the single word OK.', timeoutMs: 90000 }, sink);
  const r = sink.final; if (!r) throw new Error('No result');
  if (!r.ok) { const e = new Error((r.error && r.error.message) || 'Failed'); e.kind = r.error && r.error.kind; throw e; }
  await sbReportSessions();
  return { message: 'Works: "' + String(r.text || '').trim().slice(0, 50) + '" in ' + Math.round((Date.now() - t0) / 100) / 10 + 's', sessions: await sbPublicList() };
};

// Opens the site (no typing, no sending) and reports which parts of the page the adapter can find.
SB_CMDS.site_probe = async ({ provider, sid }) => {
  const P = SB_PROVIDERS[provider]; if (!P) throw new Error('Unknown provider');
  const cfg = await sbCfg(); let win = null, bad = false;
  try {
    const act = await sbActivate(provider, sid || ''); win = await sbOpenWindow(act.url, cfg.windowMode);
    let tab = await sbWaitComplete(win.tabId, 45000);
    if (act.swapped && act.session && Object.keys(act.session.ls || {}).length) { await sbWriteLS(win.tabId, act.session.ls); await chrome.tabs.reload(win.tabId); await sbSleep(400); tab = await sbWaitComplete(win.tabId, 45000); }
    await sbSleep(1800);   // let the single-page app draw
    await chrome.scripting.executeScript({ target: { tabId: win.tabId }, files: ['adapters/md.js', 'adapters/engine.js', 'adapters/' + provider + '.js'] });
    const r = await chrome.tabs.sendMessage(win.tabId, { type: 'SB_PROBE', provider });
    if (!r) throw new Error('The page did not answer (it may still be loading)');
    const lines = [P.name + ': ' + (r.loggedOut ? 'NOT logged in' : 'logged in'),
      'chat box: ' + (r.input.found ? 'found (' + r.input.via + ')' : 'NOT found'),
      'send button: ' + (r.send.found ? 'found (' + r.send.via + ')' : 'not visible yet (normal until you type; Enter is used instead)'),
      'answers on page: ' + r.assistant.count + (r.assistant.count ? ' (' + r.assistant.via + ')' : '')];
    bad = r.loggedOut || !r.input.found;
    sbLog(bad ? 'warn' : 'info', 'probe ' + provider + ': ' + lines.join('; '));
    return { message: lines.join(' · '), probe: r };
  } finally { if (win && !bad) chrome.windows.remove(win.windowId).catch(() => {}); }
};

async function sbDiagnostics() {
  const cfg = await sbCfg(); const sessions = await sbPublicList(); await sbLogLoad();
  return {
    app: 'switchboard-bridge', version: SB_VERSION, at: new Date().toISOString(), userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
    connection: { paired: !!cfg.token, connected: SBM.connected, lastError: SBM.lastError, base: SBC.base || '', jobsHandled: SBM.jobs, running: SBA.running },
    settings: { port: cfg.port, windowMode: cfg.windowMode, keepOpenOnError: cfg.keepOpenOnError },
    sessions: sessions.map((s) => ({ provider: s.provider, state: s.state, note: s.note, savedAt: s.savedAt ? new Date(s.savedAt).toISOString() : '' })),
    log: SB_LOG.items.slice(-80).map((e) => new Date(e.at).toISOString().slice(11, 19) + ' ' + e.level + ' ' + e.msg),
  };
}
