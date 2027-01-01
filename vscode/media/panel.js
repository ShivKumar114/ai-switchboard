(function () {
  'use strict';
  const vs = acquireVsCodeApi();
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const send = (m) => vs.postMessage(m);
  const ANSWER = document.body.dataset.view === 'answer';
  const fmtDur = (ms) => { ms = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(ms / 3600), m = Math.floor((ms % 3600) / 60), s = ms % 60; return h ? h + 'h ' + String(m).padStart(2, '0') + 'm' : m ? m + 'm ' + String(s).padStart(2, '0') + 's' : s + 's'; };
  const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0));
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? Math.round(s / 3600) + 'h ago' : Math.round(s / 86400) + 'd ago'; };

  let S = null;
  const saved = vs.getState() || {};
  const UI = Object.assign({ tab: 'ask', acctProv: '', acctQ: '', acctShow: 40, addMode: 'api', addProv: 'deepseek', draft: '', kind: 'auto', prov: 'auto', via: 'any', openFiles: true, useSel: true, editing: '', histFilter: 'all', open: {}, webLabel: '', addLabel: '', addKey: '', addModel: '', addBase: '', bulk: '' }, saved.ui || {});
  let thread = saved.thread || { id: 't' + Date.now(), turns: [] };
  let histEntry = null;
  const persist = (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => { const slim = { id: thread.id, turns: thread.turns.slice(-6).map((x) => Object.assign({}, x, { live: '', text: (x.text || '').slice(0, 30000), events: (x.events || []).slice(-40) })) }; vs.setState({ ui: UI, thread: slim }); }, 250); }; })();
  const det = (k, def) => ' data-k="' + esc(k) + '"' + ((UI.open[k] !== undefined ? UI.open[k] : def) ? ' open' : '');
  const lastTurn = () => thread.turns[thread.turns.length - 1];
  const turnOf = (id) => thread.turns.find((x) => x.taskId === id);
  const prov = (id) => (S && S.providers[id]) || { id, name: id, color: '#888', summary: {} };
  const running = () => thread.turns.some((t) => t.status === 'running');

  // ---------- small renderers ----------
  function pv(id) { const p = prov(id); return '<span class="pv"><i style="background:' + esc(p.color) + '"></i>' + esc(p.name) + '</span>'; }
  function renderProse(text) {
    const parts = String(text || '').split(/```([^\n]*)\n([\s\S]*?)```/g); let out = '';
    for (let i = 0; i < parts.length; i += 3) {
      const prose = parts[i]; if (prose.trim()) out += '<div class="prose">' + prose.trim().split(/\n{2,}/).map((p) => '<p>' + esc(p).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>') + '</p>').join('') + '</div>';
      if (i + 2 < parts.length) { const code = parts[i + 2].replace(/\n$/, ''); out += '<div class="code"><div class="acts"><button class="btn sec mini" data-act="copyText" data-text="' + esc(code) + '">Copy</button><button class="btn sec mini" data-act="insertText" data-text="' + esc(code) + '">Insert</button></div><pre>' + esc(code) + '</pre></div>'; }
    }
    return out;
  }
  const chip = (cls, t) => '<span class="chip ' + cls + '">' + esc(t) + '</span>';
  function statusChip(a) { const map = { ready: 'ready', limited: 'limited', expired: 'expired', disabled: 'disabled', offline: 'offline', capped: 'capped' }; let t = map[a.status] || a.status; if (a.status === 'limited') return '<span class="chip limited" title="' + esc(a.blockReason) + '">limited · <span data-until="' + a.blockedUntil + '"></span></span>'; if (a.status === 'quiet') return '<span class="chip limited" title="Quiet hours: this account is paused on purpose">quiet · back <span data-until="' + a.quietUntil + '"></span></span>'; if (a.status === 'expired') t = a.kind === 'web' ? 'login expired' : 'key rejected'; return chip(a.status, t); }

  // ---------- tabs ----------
  function topBar() {
    const nA = S.accounts.length; const b = S.bridge;
    const nC = S.accounts.filter((a) => a.provider === 'codex').length; const tabs = [['ask', 'Ask'], ['accounts', 'Accounts', nA - nC], ['codex', 'Codex', nC], ['routing', 'Routing'], ['skills', 'Skills', S.skills ? S.skills.items.filter((x) => x.enabled).length : 0], ['browser', 'Browser', S.browser && S.browser.running ? 1 : 0], ['auto', 'Automation'], ['privacy', 'Privacy'], ['usage', 'Usage'], ['settings', 'Settings']];
    const ready = Object.values(S.providers).reduce((n, p) => n + p.summary.ready, 0);
    return '<div class="top"><div class="tabs" role="tablist">' + tabs.map(([k, l, n]) => '<button class="tab' + (UI.tab === k ? ' on' : '') + '" role="tab" data-tab="' + k + '">' + l + (n ? '<span class="n">' + n + '</span>' : '') + '</button>').join('') + '</div>' +
      '<div class="status"><span><span class="dot ' + (ready ? 'ok' : 'bad') + '"></span>' + ready + ' account' + (ready === 1 ? '' : 's') + ' ready</span><span title="Chrome bridge for web logins"><span class="dot ' + (b.connected ? 'ok' : 'warn') + '"></span>browser ' + (b.connected ? 'connected' : 'not connected') + '</span>' + (S.trusted ? '' : '<span class="err">untrusted workspace: edits disabled</span>') + '</div></div>';
  }

  function workRow() {
    const K = SK(); if (!K.modes.length) return ''; const cur = UI.workMode || ''; const m = K.modes.find((x) => x.id === cur);
    return '<div class="row" style="margin-top:6px"><select id="workMode" data-bind="workMode" class="grow" aria-label="Working mode" title="Working mode: adds instructions and skills to this task"><option value="">No special mode</option>' + K.modes.map((x) => '<option value="' + esc(x.id) + '"' + (cur === x.id ? ' selected' : '') + '>Mode: ' + esc(x.name) + '</option>').join('') + '</select><button class="btn sm ghost" data-tab="skills" title="Manage skills and modes">Skills</button></div>' + (m ? '<div class="small muted">' + esc(m.description || '') + '</div>' : '');
  }
  function tabAsk() {
    const e = S.editor; const total = Object.values(S.providers).reduce((n, p) => n + p.summary.ready, 0);
    const kindOpts = '<option value="auto">Auto-detect</option>' + Object.keys(S.kinds).map((k) => '<option value="' + k + '"' + (UI.kind === k ? ' selected' : '') + '>' + esc(S.kinds[k].label) + '</option>').join('');
    const provOpts = '<option value="auto">Auto (by routing)</option>' + Object.values(S.providers).map((p) => '<option value="' + p.id + '"' + (UI.prov === p.id ? ' selected' : '') + '>' + esc(p.name) + ' (' + p.summary.ready + ' ready)</option>').join('');
    const modes = [['single', 'Answer once'], ['review', 'Answer + second opinion'], ['compare', 'Compare two providers'], ['steps', 'Split into steps']]; const curMode = UI.mode || (S.automation && S.automation.mode) || 'single';
    const modeRow = '<div class="row" style="margin-top:6px"><select data-bind="mode" class="grow" aria-label="How to run" title="How the task is run">' + modes.map(([k, l]) => '<option value="' + k + '"' + (curMode === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select><select data-act="tmplPick" id="tmplPick" class="grow" aria-label="Prompt template" title="Fill the box from a template"><option value="">Templates…</option>' + (S.templates || []).map((t) => '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>').join('') + '</select></div>' + workRow();
    let h = renderPlans();
    if (!total) h += '<div class="card"><b>No account is ready yet.</b><div class="muted small" style="margin:4px 0 6px">Add an API key, or log in to a chat website through the browser bridge.</div><button class="btn" data-tab="accounts">Add account</button></div>';
    h += '<div class="card"><h4>Context</h4><div class="ctx">' + (e ? '<span title="' + esc(e.path) + '">file: ' + esc(e.path) + '</span>' + (e.selChars ? '<span>selection: ' + e.selChars + ' chars</span>' : '') : '<span>no file open</span>') + '</div>' +
      '<div class="row small" style="margin-top:6px"><label class="chk"><input type="checkbox" data-bind="openFiles"' + (UI.openFiles ? ' checked' : '') + '> include open tabs</label>' + (e && e.selChars ? '<label class="chk"><input type="checkbox" data-bind="useSel"' + (UI.useSel ? ' checked' : '') + '> use selection</label>' : '') + '<span class="muted">Type @path/to/file.js to attach a file.</span></div></div>';
    h += '<div class="card"><textarea id="prompt" data-bind="draft" placeholder="What should the AI do?  (Ctrl+Enter to send)">' + esc(UI.draft) + '</textarea>' +
      '<div class="row" style="margin-top:6px"><select id="kind" data-bind="kind" class="grow" aria-label="Task type">' + kindOpts + '</select><select id="prov" data-bind="prov" class="grow" aria-label="Provider">' + provOpts + '</select>' +
      '<select id="via" data-bind="via" aria-label="Use"><option value="any">Web or API</option><option value="api"' + (UI.via === 'api' ? ' selected' : '') + '>API only</option><option value="web"' + (UI.via === 'web' ? ' selected' : '') + '>Web only</option></select></div>' +
      modeRow + '<label class="chk small" style="margin-top:6px"><input type="checkbox" data-act="avAuto"' + (UI.answerRight ? ' checked' : '') + '> Show answers on the right</label><div class="row" style="margin-top:6px"><button class="btn" id="sendBtn" data-act="send">' + (thread.turns.length ? 'Send follow-up' : 'Send') + '</button>' + (running() ? '<button class="btn sec" data-act="cancel">Stop</button>' : '') + (thread.turns.length ? '<button class="btn sec" data-act="newThread">New conversation</button>' : '') + '</div></div>';
    h += thread.turns.map(renderTurn).join('');
    if (!thread.turns.length) h += '<div class="empty">Ask anything about your code.<br><span class="small">The router picks a provider by task type and falls back automatically when a limit is hit.</span></div>';
    return h;
  }
  function renderTurn(t) {
    let h = '<div class="card turn" data-task="' + esc(t.taskId) + '"><div class="small muted">' + (t.label ? '<b>' + esc(t.label) + '</b>' : 'You') + '</div><div style="white-space:pre-wrap;word-break:break-word">' + esc(t.prompt) + '</div>';
    if (t.ctx) { const c = t.ctx; h += '<div class="ctx" style="margin-top:6px">' + c.files.map((f) => '<span title="' + esc(f.path) + '">' + esc(f.path) + (f.truncated ? ' (cut)' : '') + '</span>').join('') + (c.selection ? '<span>selection ' + c.selection.lines + ' lines</span>' : '') + (c.picked && c.picked.length ? c.picked.map((p) => '<span class="pick" title="picked automatically: ' + esc(p.why.join(', ')) + '">auto: ' + esc(p.path) + '</span>').join('') : '') + (c.dropped.length ? '<span title="' + esc(c.dropped.map((d) => d.path + ': ' + d.reason).join('\n')) + '">' + c.dropped.length + ' skipped</span>' : '') + '</div>'; }
    if (t.skills && (t.skills.used.length || t.skills.mode)) h += '<div class="small muted" style="margin-top:6px">' + (t.skills.mode ? 'Mode: <b>' + esc(t.skills.mode) + '</b>' + (t.skills.used.length ? ' · ' : '') : '') + (t.skills.used.length ? 'Skills used: ' + t.skills.used.map((u) => esc(u.name)).join(', ') : '') + (t.skills.dropped.length ? ' · left out to fit: ' + t.skills.dropped.map(esc).join(', ') : '') + '</div>';
    h += '<details class="tl-wrap"' + det('tl-' + t.taskId, t.status === 'running') + ' style="margin-top:6px"><summary class="small">Routing log (' + (t.events || []).length + ')</summary><div class="tl">' + (t.events || []).map(evLine).join('') + '</div></details>';
    if (t.status === 'running') h += '<div class="small muted" style="margin-top:6px"><span class="dot warn"></span>working… ' + esc(t.step || '') + '</div><div class="live" id="live-' + esc(t.taskId) + '"' + (t.live ? '' : ' hidden') + '>' + esc((t.live || '').slice(-2500)) + '</div>';
    if (t.status === 'error') h += '<div class="err" style="margin-top:8px"><b>' + (t.errKind === 'cancelled' ? 'Stopped' : 'No answer') + '</b><div>' + esc(t.error) + '</div>' + (t.nextReadyAt ? '<div class="small">Next account ready in <span data-until="' + t.nextReadyAt + '"></span></div>' : '') + '</div><div class="row" style="margin-top:6px"><button class="btn sec mini" data-act="retry" data-id="' + esc(t.taskId) + '">Try again</button></div>';
    if (t.status === 'done') {
      const r = t.result || {}; h += '<div class="row small muted" style="margin:8px 0 4px">' + pv(r.provider) + ' <span>' + esc(r.label || '') + '</span>' + chip('', r.via) + '<span>' + esc(r.model || '') + '</span><span>' + fmtDur(r.ms) + '</span>' + (r.usage ? '<span>' + fmtTok(r.usage.in) + ' in / ' + fmtTok(r.usage.out) + ' out</span>' : '') + '</div>';
      if (r.protected || r.trimmed || r.warning) h += '<div class="small" style="margin-bottom:4px">' + (r.protected ? '<div class="okc">🛡 ' + esc(r.protected.summary) + ' hidden before sending, and put back in this answer.</div>' : '') + (r.trimmed ? '<div class="warnc">✂ ' + esc(r.trimmed) + '</div>' : '') + (r.warning ? '<div class="warnc">! ' + esc(r.warning) + '</div>' : '') + '</div>';
      h += renderProse(t.explanation != null ? t.explanation : t.text);
      if (t.edits && t.edits.length) h += renderEdits(t);
      if (t.rejected && t.rejected.length) h += '<div class="small warnc" style="margin-top:6px">Ignored unsafe/excluded paths: ' + t.rejected.map((x) => esc(x.path || '(no path)') + ' (' + esc(x.reason) + ')').join(', ') + '</div>';
      h += '<div class="row" style="margin-top:8px"><button class="btn mini" data-act="avOpen" data-id="' + esc(t.taskId) + '">Open on the right</button><button class="btn sec mini" data-act="copyText" data-text="' + esc(t.text) + '">Copy answer</button><details' + det('raw-' + t.taskId, false) + '><summary class="small">Raw answer</summary><div class="code"><pre>' + esc(t.text) + '</pre></div></details></div>';
    }
    return h + renderExtras(t) + '</div>';
  }
  function evLine(e) {
    const n = (id) => prov(id).name;
    if (e.type === 'start') return '<div><span class="ic">▶</span><span>Task: ' + esc((S.kinds[e.kind] || {}).label || e.kind) + ' · order ' + e.plan.slice(0, 3).map(n).join(' → ') + (e.plan.length > 3 ? ' …' : '') + '</span></div>';
    if (e.type === 'queued') return '<div><span class="ic">⏳</span><span>Waiting for a free slot (#' + e.position + ')</span></div>';
    if (e.type === 'attempt') return '<div><span class="ic">→</span><span>Trying ' + esc(n(e.provider)) + ' · ' + esc(e.label) + ' (' + esc(e.kind) + (e.kind === 'api' ? ', ' + esc(e.model) : '') + ')</span></div>';
    if (e.type === 'fail') return '<div class="err"><span class="ic">✖</span><span>' + esc(n(e.provider)) + ' · ' + esc(e.label) + ': ' + esc(e.message) + ' <span class="muted">→ ' + esc(e.action) + '</span></span></div>';
    if (e.type === 'skip') return '<div class="warnc"><span class="ic">⤼</span><span>Skipped ' + esc(n(e.provider)) + ': ' + esc(e.reason) + '</span></div>';
    if (e.type === 'trim') return '<div class="warnc"><span class="ic">✂</span><span>' + esc(n(e.provider)) + ' · ' + esc(e.label) + ': ' + esc(e.text) + '</span></div>';
    if (e.type === 'dlp') return '<div class="' + (e.blocked ? 'err' : 'warnc') + '"><span class="ic">🛡</span><span>' + (e.blocked ? 'Blocked, nothing sent to ' : e.mode === 'warn' ? 'Found, sent as it is to ' : 'Protected before sending to ') + esc(n(e.provider)) + ': ' + esc(e.summary) + '</span></div>';
    if (e.type === 'warn') return '<div class="warnc"><span class="ic">!</span><span>' + esc(n(e.provider)) + ' · ' + esc(e.label) + ': ' + esc(e.text) + '</span></div>';
    return '';
  }
  function renderEdits(t) {
    const list = t.edits; const ready = list.filter((e) => (e.status === 'ok' || e.status === 'partial') && !e.applied);
    let h = '<div style="margin-top:8px"><div class="row"><b>' + list.length + ' file change' + (list.length === 1 ? '' : 's') + '</b>' + (ready.length > 1 ? '<button class="btn mini" data-act="applyAll" data-id="' + esc(t.taskId) + '">Apply all (' + ready.length + ')</button>' : '') + '<button class="btn sec mini" data-act="recheck" data-id="' + esc(t.taskId) + '">Re-check files</button></div>';
    for (const e of list) {
      const st = e.applied ? ['applied', 'Applied'] : e.status === 'ok' ? ['ready', e.exists ? 'Ready' : 'New file'] : e.status === 'partial' ? ['limited', 'Partly matches'] : e.status === 'nochange' ? ['disabled', 'No change'] : e.status ? ['expired', 'Cannot apply'] : ['disabled', 'Checking…'];
      h += '<div class="edit ' + (e.status === 'error' ? 'error' : '') + (e.applied ? ' applied' : '') + '"><div class="row"><span class="path grow">' + esc(e.path) + '</span>' + chip(st[0], st[1]) + (e.stats && !e.applied ? '<span class="small"><span class="add">+' + e.stats.add + '</span> <span class="del">−' + e.stats.del + '</span></span>' : '') + '</div>';
      if (e.fuzzy) h += '<div class="small muted">Matched ignoring whitespace differences.</div>';
      (e.applied ? [] : (e.errors || [])).forEach((x) => { h += '<div class="small err">' + (x.block ? 'Block ' + x.block + ': ' : '') + esc(x.reason) + '</div>'; });
      if (e.status && e.status !== 'error' && e.status !== 'nochange') h += '<div class="row" style="margin-top:4px"><button class="btn sec mini" data-act="preview" data-id="' + esc(t.taskId) + '" data-eid="' + esc(e.id) + '">Preview diff</button>' + (e.applied ? '' : '<button class="btn mini" data-act="applyOne" data-id="' + esc(t.taskId) + '" data-eid="' + esc(e.id) + '">Apply</button>') + '</div>';
      h += '</div>';
    }
    return h + '</div>';
  }

  function tabAccounts() {
    const provs = Object.values(S.providers); const f = UI.acctProv; const q = UI.acctQ.toLowerCase();
    const others = S.accounts.filter((a) => a.provider !== 'codex');      // Codex logins have their own tab
    let list = others.filter((a) => (!f || a.provider === f) && (!q || (a.label + ' ' + a.note + ' ' + a.identity + ' ' + a.keyMask).toLowerCase().includes(q)));
    const order = { ready: 0, limited: 1, quiet: 1.5, capped: 2, expired: 3, offline: 4, disabled: 5 };
    list.sort((x, y) => (order[x.status] - order[y.status]) || x.provider.localeCompare(y.provider) || x.priority - y.priority || x.label.localeCompare(y.label));
    const p = prov(UI.addProv); const web = !!p.web; if (UI.addMode === 'web' && !web) UI.addMode = 'api';
    let h = (!others.length && !(S.tourDone === false && tour) ? '<div class="card"><div class="row"><span class="grow"><b>New here?</b> <span class="small muted">See what each tab does in one minute.</span></span><button class="btn sec" data-act="tour">Take the tour</button></div></div>' : '') + '<div class="card"><h4>Add account</h4><div class="row"><select id="addProv" data-bind="addProv" class="grow">' + provs.filter((x) => x.id !== 'codex').map((x) => '<option value="' + x.id + '"' + (UI.addProv === x.id ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select><div class="seg"><button data-mode="api" class="' + (UI.addMode === 'api' ? 'on' : '') + '">API key</button><button data-mode="web" class="' + (UI.addMode === 'web' ? 'on' : '') + '"' + (web ? '' : ' disabled title="No web login for this provider yet"') + '>Web login</button></div></div>';
    if (UI.addMode === 'api') {
      h += '<div style="margin-top:6px;display:grid;gap:6px"><input type="text" id="addLabel" data-bind="addLabel" placeholder="Name (optional)" value="' + esc(UI.addLabel) + '"><input type="password" id="addKey" data-bind="addKey" placeholder="' + (p.keyless ? 'Key (optional, leave empty if not needed)' : 'API key ' + esc(p.keyHint || '')) + '" autocomplete="off" value="' + esc(UI.addKey) + '">' +
        '<div class="row"><input type="text" id="addModel" data-bind="addModel" class="grow" list="models" placeholder="Model (default ' + esc(p.defaultModel) + ')" value="' + esc(UI.addModel) + '"><datalist id="models">' + addModels(p).map((m) => '<option value="' + esc(m) + '">').join('') + '</datalist></div>' +
        (p.style === 'ollama' ? '<div class="row"><button class="btn sec" data-act="ollamaDetect">Detect installed models</button><span class="small muted">' + ollamaNote() + '</span></div>' : '') +
        '<details' + det('adv', !!p.keyless) + '><summary class="small">Advanced: custom endpoint</summary><input type="text" id="addBase" data-bind="addBase" placeholder="https://… (OpenAI-compatible proxy, optional)" value="' + esc(UI.addBase) + '" style="margin-top:4px"></details>' +
        '<div class="row"><button class="btn" data-act="addKey">' + (p.keyless ? 'Add account' : 'Save key') + '</button>' + (p.keyUrl ? '<button class="btn sec" data-act="openUrl" data-url="' + esc(p.keyUrl) + '">' + (p.keyless ? 'Download ↗' : 'Get a key ↗') + '</button>' : '') + '</div>' +
        '<details' + det('bulkd', false) + '><summary class="small">Paste many keys (one per line, “name,key” or just the key)</summary><textarea class="big" id="bulk" data-bind="bulk" placeholder="work1,sk-…\nwork2,sk-…" style="margin-top:4px">' + esc(UI.bulk) + '</textarea><button class="btn sec" data-act="addKeys" style="margin-top:4px">Import keys</button></details></div>';
    } else {
      h += '<div class="small muted" style="margin:6px 0">' + (S.bridge.connected ? 'The browser bridge is connected.' : '<span class="warnc">The browser bridge is not connected. See Settings → Browser bridge.</span>') + '</div>' +
        '<ol class="small" style="margin:0 0 6px 16px;padding:0"><li>Press <b>Prepare browser</b>. Chrome opens the ' + esc(p.name) + ' login page and clears the current login there.</li><li>Log in with the account you want to add.</li><li>Press <b>Save this login</b>.</li></ol>' +
        '<input type="text" id="webLabel" data-bind="webLabel" placeholder="' + (UI.addProv === 'gemini' ? 'Google account number, e.g. 1 or 1: work (0 = first)' : 'Name, e.g. my work account') + '" value="' + esc(UI.webLabel) + '"><div class="row" style="margin-top:6px"><button class="btn" data-act="webPrepare"' + (S.bridge.connected ? '' : ' disabled') + '>1. Prepare browser</button><button class="btn" data-act="webSave"' + (S.bridge.connected ? '' : ' disabled') + '>3. Save this login</button><button class="btn sec" data-act="webProbe" title="Opens the site and reports whether the chat box can be found. Nothing is sent."' + (S.bridge.connected ? '' : ' disabled') + '>Check site</button></div>' +
        '<div class="small muted" style="margin-top:6px">Using a chat website through automation can break its terms of service and may get an account limited. Use accounts you own and keep volume reasonable.</div>';
    }
    h += '</div>';
    h += endpointsCard();
    h += '<div class="card"><h4><span>Accounts (' + list.length + (list.length !== others.length ? ' of ' + others.length : '') + ')</span><span class="row">' + '<input type="number" id="capAll" min="0" max="100000" placeholder="cap" style="width:60px" title="Daily uses per account in this list (0 = unlimited)"><button class="btn sec mini" data-act="capAll">Set daily cap</button><button class="btn sec mini" data-act="bulk" data-op="clearLimits">Clear limits</button><button class="btn sec mini" data-act="bulk" data-op="enableAll">Enable all</button><button class="btn sec mini" data-act="bulk" data-op="disableAll">Disable all</button><button class="btn danger mini" data-act="bulk" data-op="removeExpired">Remove expired</button></span></h4>' +
      '<div class="row" style="margin-bottom:6px"><select id="acctProv" data-bind="acctProv" class="grow"><option value="">All providers (' + others.length + ')</option>' + provs.filter((x) => x.id !== 'codex').map((x) => '<option value="' + x.id + '"' + (f === x.id ? ' selected' : '') + '>' + esc(x.name) + ' (' + x.summary.ready + '/' + x.summary.total + ' ready)</option>').join('') + '</select><input type="search" id="acctQ" data-bind="acctQ" class="grow" placeholder="Search name, note, key…" value="' + esc(UI.acctQ) + '"></div>';
    if (!list.length) h += '<div class="empty">No accounts match.</div>';
    list.slice(0, UI.acctShow).forEach((a) => { h += acctRow(a); });
    if (list.length > UI.acctShow) h += '<div class="row" style="justify-content:center;margin-top:6px"><button class="btn sec" data-act="more">Show ' + Math.min(40, list.length - UI.acctShow) + ' more (' + (list.length - UI.acctShow) + ' hidden)</button></div>';
    return h + '</div>';
  }
  function addModels(p) { const o = UI.ollama; const det = o && o.ok && o.provider === UI.addProv ? o.models : []; return [...new Set([...(det || []), ...(p.models || [])])]; }
  function ollamaNote() { const o = UI.ollama; if (!o || o.provider !== UI.addProv) return 'Finds the models you already pulled.'; return o.ok ? (o.models.length ? o.models.length + ' model(s) found. Pick one above.' : 'Running, but no models yet. Run: ollama pull llama3.1') : o.error; }
  function acctRow(a) {
    const t = a.stats.today || { uses: 0 }; const edit = UI.editing === a.id; const p = prov(a.provider);
    let h = '<div class="acct" data-acct="' + esc(a.id) + '"><div>' + pv(a.provider) + ' <b>' + esc(a.label) + '</b> ' + chip('', a.kind) + ' ' + statusChip(a) + '</div><div class="row"><button class="btn sec mini" data-act="test" data-id="' + esc(a.id) + '">Test</button><button class="btn sec mini" data-act="edit" data-id="' + esc(a.id) + '">' + (edit ? 'Close' : 'Edit') + '</button><label class="chk" title="Enabled"><input type="checkbox" data-act="toggle" data-id="' + esc(a.id) + '"' + (a.enabled ? ' checked' : '') + '></label></div>' +
      '<div class="meta"><span>' + esc(a.kind === 'api' ? a.keyMask : (a.identity || 'browser login')) + '</span><span>today ' + t.uses + '</span><span>' + a.stats.ok + ' ok / ' + a.stats.fail + ' fail / ' + a.stats.limits + ' limits</span>' + (a.stats.avgMs ? '<span>avg ' + fmtDur(a.stats.avgMs) + '</span>' : '') + (a.model ? '<span>' + esc(a.model) + '</span>' : '') + (a.dailyCap ? '<span>cap ' + a.dailyCap + '/day</span>' : '') + (a.stats.last ? '<span>last ' + ago(a.stats.last) + '</span>' : '') + (a.health && a.health.state === 'error' ? '<span class="err" title="' + esc(a.health.note) + '">last error</span>' : '') + '</div>';
    if (edit) {
      h += '<div class="edit-row"><input type="text" class="wide" data-f="label" value="' + esc(a.label) + '" placeholder="Name" title="Name"><input type="text" class="wide" data-f="model" value="' + esc(a.model) + '" placeholder="Model" list="models-' + esc(a.provider) + '" title="Model override"><datalist id="models-' + esc(a.provider) + '">' + (p.models || []).map((m) => '<option value="' + esc(m) + '">').join('') + '</datalist><input type="number" min="0" data-f="priority" value="' + a.priority + '" title="Priority (lower is tried first)"><input type="number" min="0" data-f="dailyCap" value="' + (a.dailyCap || 0) + '" title="Max requests per day (0 = no cap)">' + (a.kind === 'api' ? '<input type="number" min="0" data-f="ctx" value="' + (a.ctx || 0) + '" title="Context window in tokens (0 = provider default)"><input type="text" class="wide" data-f="baseUrl" value="' + esc(a.baseUrl) + '" placeholder="Custom endpoint" title="Custom endpoint"><input type="password" class="wide" data-f="newKey" placeholder="Replace API key" autocomplete="off">' : '') + '<input type="text" class="wide" data-f="note" value="' + esc(a.note) + '" placeholder="Note"></div>' +
        '<div class="edit-row"><button class="btn mini" data-act="saveEdit" data-id="' + esc(a.id) + '">Save</button>' + ((a.status === 'expired' || a.status === 'limited') ? '<button class="btn sec mini" data-act="unexpire" data-id="' + esc(a.id) + '">Mark as working again</button>' : '') + (a.kind === 'web' ? '<button class="btn sec mini" data-act="webVerify" data-id="' + esc(a.id) + '">Check login</button>' : '') + '<button class="btn danger mini" data-act="remove" data-id="' + esc(a.id) + '">Delete</button></div>';
    }
    return h + '</div>';
  }

  // ---------- Codex pool ----------
  const when = (t) => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  function codexLoginBox(c) {
    const L = c.login || {}; if (!L.active) return L.error ? '<div class="small err" style="margin-top:6px">Last sign-in failed: ' + esc(L.error) + '</div>' : '';
    return '<div class="card" style="margin-top:8px"><div class="row"><b class="grow">' + esc(L.step || 'Signing in…') + '</b><button class="btn sec mini" data-act="cxCancel">Cancel</button></div>' +
      (L.code ? '<div style="margin:6px 0"><span class="muted small">Your one-time code</span><div class="kpi" style="letter-spacing:2px">' + esc(L.code) + '</div></div>' : '') +
      (L.url ? '<div class="row small"><code class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(L.url) + '</code><button class="btn sec mini" data-act="openUrl" data-url="' + esc(L.url) + '">Open ↗</button></div>' : '<div class="muted small">Waiting for Codex to print the sign-in link…</div>') +
      '<div class="muted small" style="margin-top:4px">Sign in with the account you want to add. Only one sign-in can be open at a time.</div></div>';
  }
  function codexInstall(c) {
    const g = c.guide; if (!g) return '';
    return '<div class="card"><h4>Codex is not installed</h4><div class="small" style="margin-bottom:6px">' + esc(c.error || 'Codex was not found on this computer.') + ' Install it once (' + esc(g.platform) + '), then press Re-check.</div>' +
      '<ol class="small" style="margin:0 0 8px;padding-left:18px">' + g.steps.map((st, i) => '<li style="margin:5px 0"><b>' + esc(st.title) + '</b>' + (st.note ? '<div class="muted">' + esc(st.note) + '</div>' : '') + (st.cmd ? '<div class="row" style="margin-top:3px"><code class="grow" style="overflow:auto;white-space:nowrap">' + esc(st.cmd) + '</code><button class="btn sec mini" data-act="cxCopy" data-i="' + i + '">Copy</button></div>' : '') + '</li>').join('') + '</ol>' +
      '<div class="row"><button class="btn" data-act="cxDetect">Re-check</button><button class="btn sec" data-act="openUrl" data-url="' + esc(g.docs) + '">Official instructions ↗</button></div>' +
      '<div class="muted small" style="margin-top:6px">Codex installed somewhere unusual? Set its full path in Settings → “Switchboard › Codex: Path”.</div></div>';
  }
  function cxLine(a, now) {
    const lim = a.status === 'limited';
    return '<div class="acct" data-acct="' + esc(a.id) + '"><div><b>' + esc(a.identity || a.label) + '</b> ' + (a.plan ? chip('', a.plan) : '') + ' ' + statusChip(a) + (a.label && a.label !== a.identity ? ' <span class="muted small">' + esc(a.label) + '</span>' : '') + '</div>' +
      '<div class="row"><button class="btn sec mini" data-act="test" data-id="' + esc(a.id) + '">Test</button><button class="btn sec mini" data-act="cxRelogin" data-id="' + esc(a.id) + '">Sign in again</button><label class="small"><input type="checkbox" data-act="toggle" data-id="' + esc(a.id) + '"' + (a.enabled ? ' checked' : '') + '> on</label><button class="btn danger mini" data-act="remove" data-id="' + esc(a.id) + '">Remove</button></div>' +
      '<div class="meta">' + (lim ? '<span class="warnc">limit hit ' + esc(when(a.limitHitAt)) + (a.limitHitAt ? ' (' + ago(a.limitHitAt) + ')' : '') + '</span><span>resets ' + esc(when(a.blockedUntil)) + ' · in <b data-until="' + a.blockedUntil + '"></b></span>' : (a.limitHitAt ? '<span class="muted">last limit ' + esc(when(a.limitHitAt)) + '</span>' : '')) + '<span>today ' + ((a.stats.today || {}).uses || 0) + '</span><span>' + a.stats.ok + ' ok / ' + a.stats.fail + ' fail / ' + a.stats.limits + ' limits</span>' + (a.status === 'expired' ? '<span class="err">' + esc((a.health && a.health.note) || a.blockReason || 'sign in again') + '</span>' : '') + '</div></div>';
  }
  function tabCodex() {
    const c = S.codex || {}; const now = Date.now(); const all = S.accounts.filter((a) => a.provider === 'codex'); const q = (UI.cxQ || '').toLowerCase();
    const sm = (S.providers.codex || {}).summary || { total: 0, ready: 0, limited: 0, expired: 0, disabled: 0, nextReadyAt: 0 };
    let h = '';
    if (!c.checked) h += '<div class="card"><span class="muted">Checking for Codex…</span></div>';
    else if (!c.installed) h += codexInstall(c);
    else h += '<div class="card"><div class="row"><span class="okc">●</span> <b class="grow">Codex ' + esc(c.version) + ' found</b><button class="btn sec mini" data-act="cxDetect">Re-check</button></div><div class="muted small">Each login lives in its own folder, so up to ' + c.max + ' ChatGPT accounts can be signed in at once.</div></div>';
    h += '<div class="grid"><div class="card"><div class="muted small">Accounts</div><div class="kpi">' + sm.total + '<span class="muted small"> / ' + c.max + '</span></div></div><div class="card"><div class="muted small">Ready</div><div class="kpi okc">' + sm.ready + '</div></div><div class="card"><div class="muted small">Limited</div><div class="kpi warnc">' + sm.limited + '</div></div><div class="card"><div class="muted small">Need sign-in</div><div class="kpi ' + (sm.expired ? 'err' : '') + '">' + sm.expired + '</div></div>' +
      (sm.nextReadyAt && !sm.ready ? '<div class="card"><div class="muted small">First one back in</div><div class="kpi" data-until="' + sm.nextReadyAt + '"></div></div>' : '') + '</div>';
    const busy = !!(c.login && c.login.active); const full = sm.total >= c.max;
    h += '<div class="card"><h4>Add a Codex account</h4><div class="row"><input type="text" id="cxLabel" data-bind="cxLabel" class="grow" placeholder="Name (optional, the email is used if empty)" value="' + esc(UI.cxLabel || '') + '"></div>' +
      '<div class="row" style="margin-top:6px"><button class="btn" data-act="cxLogin"' + (!c.installed || busy || full ? ' disabled' : '') + '>Sign in with browser</button><button class="btn sec" data-act="cxDevice"' + (!c.installed || busy || full ? ' disabled' : '') + ' title="Use this when the browser cannot reach this computer (remote, container, blocked port)">Use device code</button></div>' + (full ? '<div class="small err" style="margin-top:4px">The limit of ' + c.max + ' accounts is reached.</div>' : '') + codexLoginBox(c) + '</div>';
    const ready = (c.order || []).map((id) => all.find((a) => a.id === id)).filter(Boolean); const waiting = all.filter((a) => a.status === 'limited').sort((x, y) => x.blockedUntil - y.blockedUntil); const expired = all.filter((a) => a.status === 'expired');
    if (all.length) {
      h += '<div class="card"><h4>Automatic fallback order</h4><div class="small muted" style="margin-bottom:6px">Codex tasks use the first login below. When it hits its limit the next one takes over by itself, and the limited one comes back at its reset time. If none is left, the next provider in Routing answers.</div>' +
        '<div class="small"><b>Next in line</b> (' + ready.length + ')</div>' + (ready.length ? '<div class="route">' + ready.slice(0, 12).map((a, i) => '<span class="p"><span class="muted small">' + (i + 1) + '</span> ' + esc(a.identity || a.label) + '</span>').join('') + (ready.length > 12 ? '<span class="muted small">+' + (ready.length - 12) + ' more</span>' : '') + '</div>' : '<div class="muted small">No login is ready.</div>') +
        '<div class="small" style="margin-top:8px"><b>Waiting for reset</b> (' + waiting.length + ')</div>' + (waiting.length ? waiting.slice(0, 12).map((a) => '<div class="row small" style="margin:3px 0"><span class="grow">' + esc(a.identity || a.label) + '</span><span class="muted">hit ' + esc(when(a.limitHitAt)) + '</span><span>resets ' + esc(when(a.blockedUntil)) + '</span><b class="warnc" data-until="' + a.blockedUntil + '"></b></div>').join('') + (waiting.length > 12 ? '<div class="muted small">+' + (waiting.length - 12) + ' more below</div>' : '') : '<div class="muted small">None. Nothing is limited right now.</div>') +
        (expired.length ? '<div class="small err" style="margin-top:8px"><b>Need sign-in</b> (' + expired.length + '): ' + esc(expired.slice(0, 6).map((a) => a.identity || a.label).join(', ')) + (expired.length > 6 ? '…' : '') + '</div>' : '') + '</div>';
    }
    let list = all.filter((a) => !q || (a.label + ' ' + a.identity + ' ' + a.plan).toLowerCase().includes(q)); const order = { ready: 0, limited: 1, quiet: 1.5, capped: 2, expired: 3, offline: 4, disabled: 5 };
    list.sort((x, y) => (order[x.status] - order[y.status]) || (x.status === 'limited' ? x.blockedUntil - y.blockedUntil : 0) || (x.identity || x.label).localeCompare(y.identity || y.label));
    h += '<div class="card"><h4><span>Accounts (' + all.length + ')</span><span class="row"><button class="btn sec mini" data-act="cxBulk" data-op="clearLimits" title="Treat every limit as over">Clear limits</button><button class="btn sec mini" data-act="cxBulk" data-op="enableAll">All on</button><button class="btn sec mini" data-act="cxBulk" data-op="disableAll">All off</button><button class="btn danger mini" data-act="cxBulk" data-op="removeExpired">Remove signed-out</button></span></h4>' +
      (all.length > 8 ? '<input type="text" id="cxQ" data-bind="cxQ" placeholder="Search by email…" value="' + esc(UI.cxQ || '') + '" style="margin-bottom:6px">' : '') + (list.length ? '' : '<div class="empty">' + (all.length ? 'No accounts match.' : 'No Codex accounts yet. Add one above.') + '</div>');
    list.slice(0, UI.cxShow || 40).forEach((a) => { h += cxLine(a, now); });
    if (list.length > (UI.cxShow || 40)) h += '<div class="row" style="justify-content:center;margin-top:6px"><button class="btn sec" data-act="cxMore">Show more (' + (list.length - (UI.cxShow || 40)) + ' hidden)</button></div>';
    return h + '<div class="muted small" style="margin-top:8px">Logins are kept by Codex itself in this extension’s storage folder (like ~/.codex/auth.json). They are never exported or shown here.</div></div>';
  }

  function tabRouting() {
    const s = S.settings; let h = '<div class="card"><h4>How accounts are chosen</h4><div class="row"><div class="seg" id="strat">' + [['sticky', 'Stick to one'], ['round', 'Rotate'], ['least', 'Least used today'], ['health', 'Healthiest first']].map(([k, l]) => '<button data-strat="' + k + '" class="' + (s.strategy === k ? 'on' : '') + '">' + l + '</button>').join('') + '</div><label class="chk"><input type="checkbox" data-set="preferWeb"' + (s.preferWeb ? ' checked' : '') + '> try web logins before API keys</label></div><div class="small muted" style="margin-top:6px">Stick: keep using the last account that worked until it hits a limit. Rotate: spread requests evenly. Within a provider, lower priority numbers go first.</div></div>';
    h += '<div class="card"><h4><span>Provider order per task type</span><button class="btn sec mini" data-act="routeReset">Reset</button></h4><div class="small muted" style="margin-bottom:6px">The first provider with a ready account answers. If it hits a limit or refuses, the next one is tried.</div>';
    for (const k of Object.keys(S.kinds)) {
      const order = S.routes[k]; h += '<div style="margin:8px 0"><div><b>' + esc(S.kinds[k].label) + '</b> <span class="muted small">' + esc(S.kinds[k].hint) + '</span></div><div class="route">' + order.map((id, i) => { const sm = prov(id).summary; return '<span class="p">' + pv(id) + '<span class="small ' + (sm.ready ? 'okc' : 'muted') + '">' + sm.ready + '</span><button title="Earlier" data-act="routeMove" data-kind="' + k + '" data-i="' + i + '" data-d="-1"' + (i === 0 ? ' disabled' : '') + '>◀</button><button title="Later" data-act="routeMove" data-kind="' + k + '" data-i="' + i + '" data-d="1"' + (i === order.length - 1 ? ' disabled' : '') + '>▶</button></span>'; }).join('') + '</div></div>';
    }
    return h + '</div>';
  }

  function tabUsage() {
    const provs = Object.values(S.providers); const byProv = {};
    S.accounts.forEach((a) => { const b = byProv[a.provider] || (byProv[a.provider] = { uses: 0, ok: 0, fail: 0, limits: 0, tin: 0, tout: 0, ms: 0, today: 0 }); b.uses += a.stats.uses; b.ok += a.stats.ok; b.fail += a.stats.fail; b.limits += a.stats.limits; b.tin += a.stats.tin; b.tout += a.stats.tout; b.ms += a.stats.avgMs * a.stats.ok; b.today += (a.stats.today || {}).uses || 0; });
    const tot = S.accounts.length; const rd = provs.reduce((n, p) => n + p.summary.ready, 0), lim = provs.reduce((n, p) => n + p.summary.limited, 0), ex = provs.reduce((n, p) => n + p.summary.expired, 0);
    let h = '<div class="grid"><div class="card"><div class="muted small">Accounts</div><div class="kpi">' + tot + '</div></div><div class="card"><div class="muted small">Ready</div><div class="kpi okc">' + rd + '</div></div><div class="card"><div class="muted small">Limited</div><div class="kpi warnc">' + lim + '</div></div><div class="card"><div class="muted small">Need attention</div><div class="kpi err">' + ex + '</div></div></div>';
    h += '<div class="card"><h4>By provider</h4>' + provs.map((p) => { const b = byProv[p.id] || { uses: 0, ok: 0, fail: 0, limits: 0, tin: 0, tout: 0, ms: 0, today: 0 }; const sm = p.summary; return '<div style="padding:6px 0;border-top:1px solid var(--vscode-panel-border)"><div class="row">' + pv(p.id) + '<span class="grow"></span><span class="small muted">' + sm.ready + ' ready · ' + sm.limited + ' limited · ' + sm.expired + ' expired · ' + sm.total + ' total</span></div><div class="small muted">today ' + b.today + ' · total ' + b.uses + ' (' + b.ok + ' ok, ' + b.fail + ' failed, ' + b.limits + ' limit hits) · ' + fmtTok(b.tin) + ' in / ' + fmtTok(b.tout) + ' out' + (b.ok ? ' · avg ' + fmtDur(b.ms / b.ok) : '') + (sm.nextReadyAt && !sm.ready ? ' · next ready in <span data-until="' + sm.nextReadyAt + '"></span>' : '') + '</div></div>'; }).join('') + '</div>';
    const top = S.accounts.filter((a) => (a.stats.today || {}).uses).sort((x, y) => y.stats.today.uses - x.stats.today.uses).slice(0, 8); const mx = top.length ? top[0].stats.today.uses : 1;
    if (top.length) h += '<div class="card"><h4>Busiest accounts today</h4>' + top.map((a) => '<div style="margin:5px 0"><div class="row small">' + pv(a.provider) + ' ' + esc(a.label) + '<span class="grow"></span>' + a.stats.today.uses + '</div><div class="bar"><i style="width:' + Math.round(100 * a.stats.today.uses / mx) + '%"></i></div></div>').join('') + '</div>';
    h += healthCard();
    const flt = S.history.filter((x) => UI.histFilter === 'all' || (UI.histFilter === 'ok' ? x.ok : !x.ok));
    h += '<div class="card"><h4><span>History</span><span class="row"><select data-bind="histFilter" style="width:auto"><option value="all">All</option><option value="ok"' + (UI.histFilter === 'ok' ? ' selected' : '') + '>Answered</option><option value="fail"' + (UI.histFilter === 'fail' ? ' selected' : '') + '>Failed</option></select><button class="btn danger mini" data-act="histClear">Clear</button></span></h4>';
    if (histEntry) h += '<div class="card" style="margin-bottom:6px"><div class="row"><b class="grow">' + esc(histEntry.prompt.slice(0, 100)) + '</b><button class="btn sec mini" data-act="histClose">Close</button></div><div class="small muted">' + (histEntry.provider ? esc(prov(histEntry.provider).name) + ' · ' + esc(histEntry.label || '') : 'failed') + ' · ' + new Date(histEntry.at).toLocaleString() + '</div>' + (histEntry.ok ? renderProse(histEntry.text) : '<div class="err">' + esc(histEntry.error) + '</div>') + '<div class="row"><button class="btn mini" data-act="histRerun" data-id="' + esc(histEntry.id) + '">Ask again</button><button class="btn danger mini" data-act="histDel" data-id="' + esc(histEntry.id) + '">Delete</button></div></div>';
    h += flt.length ? flt.map((x) => '<div class="hist" data-act="histOpen" data-id="' + esc(x.id) + '"><div class="row small"><span class="' + (x.ok ? 'okc' : 'err') + '">' + (x.ok ? '●' : '✖') + '</span>' + (x.provider ? pv(x.provider) : '') + '<span class="muted grow">' + esc(x.label || x.error || '') + '</span><span class="muted">' + ago(x.at) + '</span></div><div class="small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(x.prompt) + '</div></div>').join('') : '<div class="empty">Nothing here yet.</div>';
    return h + '</div>';
  }

  function localApi() {
    const a = S.api || {}; const row = (l, v, act) => '<div class="row" style="margin-top:4px"><span class="muted" style="min-width:64px">' + l + '</span><code class="grow" style="overflow:hidden;text-overflow:ellipsis">' + esc(v) + '</code>' + (act ? '<button class="btn sec mini" data-act="' + act[0] + '"' + (act[2] ? ' data-tool="' + act[2] + '"' : '') + '>' + act[1] + '</button>' : '') + '</div>';
    let h = '<label class="chk"><input type="checkbox" data-act="apiToggle"' + (a.enabled ? ' checked' : '') + '> turn on a local OpenAI-compatible server (127.0.0.1 only)</label>';
    h += '<div class="small muted" style="margin:4px 0">Lets other AI coding tools use your accounts and failover. They send their own prompts; Switchboard only picks the account and provider.</div>';
    if (a.error) h += '<div class="small err">' + esc(a.error) + '</div>';
    if (a.enabled && a.running) {
      h += '<div class="row"><span><span class="dot ok"></span>Running · ' + (a.active || 0) + ' active · ' + (a.requests || 0) + ' requests' + (a.errors ? ' · ' + a.errors + ' errors' : '') + '</span></div>';
      h += row('Base URL', a.base) + row('API key', a.keyMask, ['apiCopyKey', 'Copy']) + '<div class="row" style="margin-top:4px"><button class="btn sec mini" data-act="apiRegen">New key</button></div>';
      h += '<div class="small muted" style="margin-top:8px">Copy the setup text for your tool (includes your key):</div><div class="row" style="flex-wrap:wrap;gap:4px;margin-top:4px">' + [['cline', 'Cline / Roo Code'], ['continue', 'Continue'], ['aider', 'Aider'], ['curl', 'curl test']].map((t) => '<button class="btn sec mini" data-act="apiSnip" data-tool="' + t[0] + '">' + t[1] + '</button>').join('') + '</div>';
      h += '<div class="small muted" style="margin-top:8px">Models: <code>' + esc(a.prefix) + 'auto</code> picks by task type; <code>' + esc(a.prefix) + 'deepseek</code> (or gemini, claude, chatgpt, mistral) forces a provider; <code>' + esc(a.prefix) + 'fix</code>, <code>review</code>, <code>test</code>… use that task type\'s routing. Native tool calling is not supported.</div>';
    } else if (a.enabled) h += '<div class="small err">Enabled but not running. Try another port in settings.</div>';
    return h;
  }

  function tabSettings() {
    const b = S.bridge; const s = S.settings; const num = (key, label, min, max, hint) => '<div class="row"><label class="grow">' + label + (hint ? '<div class="small muted">' + hint + '</div>' : '') + '</label><input type="number" style="width:90px" min="' + min + '" max="' + max + '" data-set="' + key + '" value="' + s[key] + '"></div>';
    return '<div class="card"><h4>Browser bridge (web logins)</h4><div class="row"><span><span class="dot ' + (b.connected ? 'ok' : 'warn') + '"></span>' + (b.connected ? 'Connected' + (b.client ? ' · ' + esc(b.client.name) + ' ' + esc(b.client.version) : '') : 'Not connected') + '</span></div>' +
      '<ol class="small" style="margin:6px 0 6px 16px;padding:0"><li>Install the <b>Switchboard Bridge</b> Chrome extension (chrome://extensions → Developer mode → Load unpacked).</li><li>Open its popup, set port <b>' + b.port + '</b> and paste the token.</li><li>The dot above turns green.</li></ol><div class="row"><code>' + esc(b.tokenMask) + '</code><button class="btn sec mini" data-act="tokCopy">Copy token</button><button class="btn danger mini" data-act="tokRegen">New token</button></div><div class="small muted" style="margin-top:4px">The bridge listens on 127.0.0.1 only and needs this token.</div></div>' +
      '<div class="card"><h4>Local API for Cline, Roo Code, Continue, Aider</h4>' + localApi() + '</div>' +
      '<div class="card"><h4>Product tour</h4><div class="small muted">A one-minute walk through every tab.</div><div class="row" style="margin-top:6px"><button class="btn sec" data-act="tour">Take the tour</button></div></div>' +
      '<div class="card"><h4>Limits</h4><div style="display:grid;gap:6px">' + num('timeoutSec', 'Give up after (seconds)', 20, 1800) + num('maxConcurrentTasks', 'Tasks at the same time', 1, 10) + num('contextBudget', 'Context budget (characters)', 5000, 400000, 'How much file text goes with each question') + num('maxAccountsPerProvider', 'Max accounts per provider', 1, 500) + '</div></div>' +
      '<div class="card"><h4>History and privacy</h4><label class="chk"><input type="checkbox" data-set="historyEnabled"' + (s.historyEnabled ? ' checked' : '') + '> keep local history of questions and answers</label><div style="margin-top:6px" class="row"><label class="grow">Entries to keep</label><input type="number" style="width:90px" min="10" max="2000" data-set="historyMax" value="' + s.historyMax + '"></div><div class="small muted" style="margin-top:6px">API keys are stored in VS Code’s secret storage and never shown here. Browser logins stay inside the Chrome extension. Prompts and answers are kept only on this machine.</div></div>' +
      '<div class="card"><h4>Support</h4><div class="small muted" style="margin-bottom:6px">If something does not work, copy the diagnostics and send them with your question. They contain no keys, tokens or cookies.</div><div class="row"><button class="btn sec" data-act="diagCopy">Copy diagnostics</button></div></div>' +
      '<div class="card"><h4>Backup</h4><div class="row"><button class="btn sec" data-act="exportCfg">Export routing (no keys)</button><button class="btn sec" data-act="importCfg">Import routing</button></div></div>';
  }


  // ---------- 0.4: what happened after the answer ----------
  let plans = {}; let lastCheck = null;
  const verdict = (r) => (r.ok ? 'passed' : r.cancelled ? 'was cancelled' : r.timedOut ? 'timed out' : r.error ? 'could not run: ' + esc(r.error) : 'failed (exit ' + r.code + ')');
  function renderExtras(t) {
    let h = '';
    if (t.auto && t.auto.applied && t.auto.applied.length) h += '<div class="note ok"><b>Applied automatically</b> (' + t.auto.applied.length + ' file' + (t.auto.applied.length === 1 ? '' : 's') + ')' + (t.auto.branch ? ' on branch <code>' + esc(t.auto.branch) + '</code>' : '') + '. Press Ctrl+Z in the editor to undo; files are not saved for you.</div>';
    if (t.auto && t.auto.held && t.auto.held.length) h += '<div class="note warn"><b>Held for your review</b>' + t.auto.held.map((x) => '<div class="small">' + esc(x.path || x.id) + ': ' + esc(x.reason) + '</div>').join('') + '</div>';
    const v = t.verify;
    if (v) {
      if (v.running) h += '<div class="note"><span class="dot warn"></span>Running <code>' + esc(v.command) + '</code>…</div>';
      else if (v.result) { const r = v.result; h += '<div class="note ' + (r.ok ? 'ok' : r.cancelled ? '' : 'bad') + '">Check <code>' + esc(r.command) + '</code> ' + verdict(r) + ' · ' + fmtDur(r.ms) + (v.retry ? ' · the AI was asked to fix it (attempt ' + v.retry.round + ' of ' + v.retry.max + ')' : '') + (v.gaveUp ? '<div class="small warnc">' + esc(v.gaveUp) + '</div>' : '') + (r.output ? '<details><summary class="small">Output</summary><div class="code"><pre>' + esc(r.output) + '</pre></div></details>' : '') + (!r.ok && !r.cancelled ? '<div class="row" style="margin-top:6px"><button class="btn mini" data-act="verifyFix" data-id="' + esc(t.taskId) + '">Ask AI to fix this</button></div>' : '') + '</div>'; }
    }
    const g = t.git;
    if (g) {
      if (g.hash) h += '<div class="note ok">Committed <code>' + esc(g.hash) + '</code>. Nothing was pushed.</div>';
      else h += '<div class="note"><b>Commit these ' + g.files.length + ' file' + (g.files.length === 1 ? '' : 's') + '?</b> ' + g.files.map((f) => '<code>' + esc(f) + '</code>').join(' ') + (g.branch ? ' <span class="muted">on ' + esc(g.branch) + '</span>' : '') + '<div class="small muted">Only these files are committed, never your other changes.</div>' + (g.message != null ? '<textarea class="cm" id="cm-' + esc(t.taskId) + '" data-cm="' + esc(t.taskId) + '">' + esc(g.message) + '</textarea>' + (g.note ? '<div class="small warnc">' + esc(g.note) + '</div>' : '') + '<div class="row" style="margin-top:6px"><button class="btn mini" data-act="gitCommit" data-id="' + esc(t.taskId) + '">Commit</button><button class="btn sec mini" data-act="gitDraft" data-id="' + esc(t.taskId) + '">Write again</button></div>' : '<div class="row" style="margin-top:6px"><button class="btn mini" data-act="gitDraft" data-id="' + esc(t.taskId) + '">Write commit message</button></div>') + '</div>';
    }
    return h;
  }
  function renderPlans() {
    const list = Object.values(plans).filter((p) => !p.dismissed); if (!list.length) return '';
    return list.map((p) => '<div class="plan"><div class="row"><b class="grow">Plan</b>' + chip(p.status === 'done' ? 'ready' : p.status === 'running' ? 'limited' : 'disabled', p.status) + '<button class="btn sec mini" data-act="planClose" data-id="' + esc(p.id) + '" title="Hide">×</button></div><div class="small muted">' + esc(p.original) + '</div><ol>' + p.steps.map((s, i) => '<li class="' + (i < p.done ? 'done' : i === p.i && p.status === 'running' ? 'now' : '') + '">' + esc(s) + '</li>').join('') + '</ol>' + (p.reason ? '<div class="small warnc" style="margin-top:4px">' + esc(p.reason) + '</div>' : '') + ((p.status === 'waiting' || p.status === 'paused') && p.i < p.steps.length ? '<div class="row" style="margin-top:6px"><button class="btn mini" data-act="planNext" data-id="' + esc(p.id) + '">Run step ' + (p.i + 1) + '</button><button class="btn sec mini" data-act="planStop" data-id="' + esc(p.id) + '">Stop plan</button></div>' : '') + '</div>').join('');
  }

  // ---------- 0.4: health on the Usage tab ----------
  function healthCard() {
    const sv = (a) => (a.score && a.score.score != null ? a.score.score : 101);
    const ac = S.accounts.filter((a) => a.stats.uses > 0).sort((x, y) => (sv(x) - sv(y)) || y.stats.uses - x.stats.uses).slice(0, 12);
    let h = '<div class="card"><h4><span>Account health</span></h4><div class="sect-desc">Score = success rate, minus points for limits today and slow answers. New accounts need 3 answers before they get a score. Choose "Healthiest first" under Routing to use it.</div>';
    h += ac.length ? '<table class="mini"><tr><th>Account</th><th>Score</th><th>Success</th><th>Avg time</th><th>Limits</th></tr>' + ac.map((a) => { const sc = a.score || {}; return '<tr><td>' + pv(a.provider) + ' ' + esc(a.label) + '</td><td><span class="score ' + esc(sc.grade || 'new') + '">' + (sc.score == null ? '–' : sc.score) + '</span></td><td>' + (sc.rate == null ? '–' : sc.rate + '%') + '</td><td>' + (a.stats.avgMs ? fmtDur(a.stats.avgMs) : '–') + '</td><td>' + a.stats.limits + '</td></tr>'; }).join('') + '</table>' : '<div class="small muted">Nothing to score yet. Ask a few questions first.</div>';
    h += '</div>';
    const ks = S.kindStats || {}; const kinds = Object.keys(ks);
    if (kinds.length) h += '<div class="card"><h4><span>Which provider answers best</span></h4><div class="sect-desc">From your last ' + ((S.automation && S.automation.smartRouting.window) || 60) + ' tasks. Limits and expired logins are not counted against a provider.</div><table class="mini"><tr><th>Task</th><th>Provider</th><th>Answered</th></tr>' + kinds.flatMap((k) => Object.keys(ks[k]).slice(0, 3).map((p) => '<tr><td>' + esc((S.kinds[k] || {}).label || k) + '</td><td>' + pv(p) + '</td><td>' + ks[k][p].ok + ' of ' + ks[k][p].n + ' (' + Math.round(100 * ks[k][p].ok / ks[k][p].n) + '%)</td></tr>')).join('') + '</table></div>';
    return h;
  }

  // ---------- 0.4: Automation tab ----------
  const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function tabAuto() {
    const a = S.automation; if (!a) return '<div class="empty">Loading…</div>';
    const chk = (path, label, val, hint) => '<label class="chk" style="display:block;margin:4px 0"><input type="checkbox" data-auto="' + path + '"' + (val ? ' checked' : '') + '> ' + label + (hint ? '<span class="small muted"> · ' + hint + '</span>' : '') + '</label>';
    const num = (path, label, val, min, max, hint) => '<div class="kv"><label>' + label + (hint ? '<small>' + hint + '</small>' : '') + '</label><input type="number" style="width:80px" min="' + min + '" max="' + max + '" data-auto="' + path + '" value="' + val + '"></div>';
    const seg = (path, val, opts) => '<div class="seg">' + opts.map(([k, l]) => '<button data-autoseg="' + path + '" data-v="' + k + '" class="' + (val === k ? 'on' : '') + '">' + l + '</button>').join('') + '</div>';
    let h = '';
    h += '<div class="card"><h4>Applying edits</h4><div class="sect-desc">What happens when the AI answers with file changes.</div>' + seg('apply.mode', a.apply.mode, [['ask', 'Ask me first'], ['small', 'Auto: small edits'], ['all', 'Auto: everything clean']]);
    h += '<div class="small muted" style="margin-top:6px">' + ({ ask: 'Nothing changes until you press Apply. Safest.', small: 'Clean, exact-match edits within the limits below are applied for you. Anything else is held, with the reason shown.', all: 'Every edit that matches the files exactly is applied, including new files and big rewrites. Edits go through the editor\'s undo stack and are never saved for you.' })[a.apply.mode] + '</div>';
    if (a.apply.mode === 'small') h += num('apply.maxFiles', 'Files at once', a.apply.maxFiles, 1, 20) + num('apply.maxChangedLines', 'Changed lines per file', a.apply.maxChangedLines, 1, 2000) + chk('apply.allowNewFiles', 'Allow new files', a.apply.allowNewFiles);
    h += '</div>';
    h += '<div class="card"><h4>How a task is run</h4><div class="sect-desc">The default for the Ask tab. You can change it per question.</div>' + seg('mode', a.mode, [['single', 'Once'], ['review', '+ Second opinion'], ['compare', 'Compare two'], ['steps', 'Steps']]) + '<div class="small muted" style="margin-top:6px">' + ({ single: 'One provider answers.', review: 'A different provider then reviews the answer and may suggest corrections. Uses twice the quota.', compare: 'Two providers answer the same task side by side. Nothing is applied automatically. Uses twice the quota.', steps: 'The AI splits a big task into up to 6 steps and does them one after another. With auto-apply on it continues by itself; otherwise it waits for you after each step.' })[a.mode] + '</div></div>';
    const v = a.verify; const conf = !!v.command && v.confirmed === v.command;
    h += '<div class="card"><h4>Run my checks after edits</h4><div class="sect-desc">After edits are applied, run your own command (tests, build, lint). If it fails and auto-apply is on, the failure output goes back to the AI for a fix, up to the number of rounds below.</div>' + chk('verify.enabled', 'Run the check after applying edits', v.enabled);
    h += '<div class="row" style="margin-top:6px"><input class="grow" id="vcmd" data-bind="vcmd" placeholder="e.g. npm test   or   pytest -q" value="' + esc(UI.vcmd != null ? UI.vcmd : v.command) + '"><button class="btn sec mini" data-act="vSave">Save</button></div>';
    h += '<div class="row small" style="margin-top:6px">' + (!v.command ? '<span class="muted">No command set.</span>' : conf ? '<span class="okc">● Confirmed. It runs in your workspace folder.</span>' : '<span class="warnc">● Not confirmed: it will not run.</span><button class="btn mini" data-act="vConfirm">Confirm this command</button>') + (conf ? '<button class="btn sec mini" data-act="vTest">Test now</button>' : '') + '</div>';
    if (!conf && v.command) h += '<div class="small muted" style="margin-top:4px">The command runs on your computer with your permissions. Only confirm commands you trust. Changing the text asks for confirmation again.</div>';
    h += num('verify.timeoutSec', 'Give up after (seconds)', v.timeoutSec, 5, 1800) + num('verify.maxRounds', 'Automatic fix attempts', v.maxRounds, 0, 5, '0 = report only');
    const lc = lastCheck || (S.lastVerify && { ok: S.lastVerify.ok, command: S.lastVerify.command, ms: S.lastVerify.ms, code: S.lastVerify.ok ? 0 : 1 });
    if (lc) h += '<div class="note ' + (lc.ok ? 'ok' : 'bad') + '">Last check <code>' + esc(lc.command) + '</code> ' + verdict(lc) + ' · ' + fmtDur(lc.ms) + (lc.output ? '<details><summary class="small">Output</summary><div class="code"><pre>' + esc(lc.output) + '</pre></div></details>' : '') + '</div>';
    h += '</div>';
    const moves = S.smartMoves || {}; const mk = Object.keys(moves);
    h += '<div class="card"><h4>Smart routing</h4><div class="sect-desc">Reorders providers for a task type when your own history shows one clearly answers better. Your order in the Routing tab stays the starting point; an explicit provider choice is never changed.</div>' + chk('smartRouting.enabled', 'Use my history to improve the order', a.smartRouting.enabled);
    if (a.smartRouting.enabled) { h += num('smartRouting.minSamples', 'Answers needed before a provider counts', a.smartRouting.minSamples, 3, 50) + num('smartRouting.window', 'Look at the last N tasks', a.smartRouting.window, 10, 500); h += mk.length ? '<div class="small" style="margin-top:4px"><b>Right now:</b>' + mk.map((k) => '<div>' + esc((S.kinds[k] || {}).label || k) + ': ' + moves[k].map(esc).join('; ') + '</div>').join('') + '</div>' : '<div class="small muted">No reordering yet: not enough clear difference in your history.</div>'; }
    h += '</div>';
    const q = a.quiet; const provOpts = '<option value="">All providers</option>' + Object.values(S.providers).map((p) => '<option value="' + p.id + '"' + (UI.qwProv === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
    const qd = UI.qwDays || [0, 1, 2, 3, 4, 5, 6];
    h += '<div class="card"><h4>Quiet hours</h4><div class="sect-desc">Times when accounts rest: they are not used, and show "quiet · back in …". Uses this computer\'s clock.</div>' + chk('quiet.enabled', 'Use quiet hours', q.enabled);
    h += q.windows.length ? '<table class="mini" style="margin-top:6px">' + q.windows.map((w, i) => '<tr><td>' + esc(w.from) + ' – ' + esc(w.to) + '</td><td>' + (w.days.length === 7 ? 'every day' : w.days.map((d) => DAYN[d]).join(' ')) + '</td><td>' + (w.providers.length ? w.providers.map((p) => esc((S.providers[p] || {}).name || p)).join(', ') : 'all') + (w.kinds.length ? ' · ' + w.kinds.join('/') : '') + '</td><td><button class="btn danger mini" data-act="qwDel" data-i="' + i + '">Remove</button></td></tr>').join('') + '</table>' : '<div class="small muted" style="margin-top:6px">No windows yet.</div>';
    h += '<div class="row" style="margin-top:8px;flex-wrap:wrap"><input type="time" data-bind="qwFrom" value="' + esc(UI.qwFrom || '22:00') + '" aria-label="From"><span>to</span><input type="time" data-bind="qwTo" value="' + esc(UI.qwTo || '07:00') + '" aria-label="To"><select data-bind="qwProv" aria-label="Provider">' + provOpts + '</select><select data-bind="qwKind" aria-label="Kind"><option value="">any kind</option>' + ['api', 'web', 'cli'].map((k) => '<option value="' + k + '"' + (UI.qwKind === k ? ' selected' : '') + '>' + k + ' only</option>').join('') + '</select></div>';
    h += '<div class="row" style="margin-top:6px;flex-wrap:wrap"><span class="days">' + DAYN.map((d, i) => '<label><input type="checkbox" data-qwday="' + i + '"' + (qd.includes(i) ? ' checked' : '') + '><span>' + d + '</span></label>').join('') + '</span><button class="btn mini" data-act="qwAdd">Add window</button></div></div>';
    const al = a.alerts;
    h += '<div class="card"><h4>Alerts</h4><div class="sect-desc">VS Code notifications for things worth knowing. They are rate-limited.</div>' + chk('alerts.enabled', 'Show alerts', al.enabled) + (al.enabled ? chk('alerts.allLimited', 'Every account of a provider is at its limit', al.allLimited, 'tells you when the first one is back') + chk('alerts.back', 'A provider is available again', al.back) + chk('alerts.expired', 'A login expired', al.expired) + chk('alerts.verify', 'My check failed', al.verify) + chk('alerts.done', 'Task finished while VS Code is in the background', al.done) : '') + '</div>';
    const g = S.git; const gline = !g ? 'Not checked yet.' : g.isRepo ? 'Branch <code>' + esc(g.branch) + '</code> · ' + g.dirty + ' uncommitted file' + (g.dirty === 1 ? '' : 's') : esc(g.error || 'Not a git repository') + '.';
    h += '<div class="card"><h4><span>Git</span><button class="btn sec mini" data-act="gitRefresh">Check</button></h4><div class="sect-desc">Helpers around your own repository. Nothing is ever pushed, and only the files a task changed are committed.</div><div class="small" style="margin-bottom:4px">' + gline + '</div>' + chk('git.branchPerTask', 'Create a new branch before the first edit of a task', a.git.branchPerTask, 'e.g. ' + esc(a.git.branchPrefix) + 'fix-the-login-bug') + (a.git.branchPerTask ? '<div class="kv"><label>Branch prefix</label><input style="width:130px" data-auto="git.branchPrefix" value="' + esc(a.git.branchPrefix) + '"></div>' : '') + chk('git.draftCommit', 'Offer to write a commit message after edits are applied', a.git.draftCommit) + '</div>';
    const ix = S.index || {};
    h += '<div class="card"><h4><span>Project index</span><button class="btn sec mini" data-act="ixRebuild"' + (ix.building ? ' disabled' : '') + '>' + (ix.building ? 'Indexing…' : 'Rebuild') + '</button></h4><div class="sect-desc">A local word index of your project (file names, what each file defines, common words). It picks files a question is probably about and sends them with it. Nothing leaves this computer for indexing.</div>' + chk('index.enabled', 'Keep the index', a.index.enabled) + (a.index.enabled ? chk('index.autoPick', 'Add the best matching files to each question automatically', a.index.autoPick) + num('index.autoPickMax', 'Files to add at most', a.index.autoPickMax, 1, 20) + num('index.maxFiles', 'Index at most N files', a.index.maxFiles, 100, 50000) : '') + '<div class="small muted">' + (ix.size || 0) + ' files indexed' + (ix.builtAt ? ' · ' + ago(ix.builtAt) : '') + (ix.error ? ' · <span class="warnc">' + esc(ix.error) + '</span>' : '') + '</div></div>';
    h += '<div class="card"><h4>Prompt templates</h4><div class="sect-desc">Reusable prompts. Variables: <code>{{selection}}</code> <code>{{file}}</code> <code>{{filename}}</code> <code>{{language}}</code> <code>{{clipboard}}</code>. Pick one in the Ask tab.</div>';
    h += '<table class="mini">' + (S.templates || []).map((t) => '<tr><td><b>' + esc(t.name) + '</b>' + (t.builtin ? ' <span class="muted">built-in</span>' : '') + '<div class="small muted" style="white-space:pre-wrap">' + esc(t.prompt.slice(0, 110)) + (t.prompt.length > 110 ? '…' : '') + '</div></td><td>' + chip('', t.kind || 'auto') + '</td><td><button class="btn sec mini" data-act="tmplUse" data-id="' + esc(t.id) + '">Use</button>' + (t.builtin ? '' : '<button class="btn danger mini" data-act="tmplDel" data-id="' + esc(t.id) + '">Delete</button>') + '</td></tr>').join('') + '</table>';
    h += '<div style="margin-top:8px"><input id="tpName" data-bind="tpName" placeholder="Template name" value="' + esc(UI.tpName || '') + '" style="width:100%;margin-bottom:4px"><textarea id="tpText" data-bind="tpText" placeholder="Prompt text, e.g. Add input validation to {{selection}}" style="width:100%;min-height:60px">' + esc(UI.tpText || '') + '</textarea><div class="row" style="margin-top:4px"><select data-bind="tpKind" class="grow">' + ['auto', 'code', 'fix', 'refactor', 'review', 'explain', 'test', 'docs', 'chat'].map((k) => '<option value="' + k + '"' + ((UI.tpKind || 'auto') === k ? ' selected' : '') + '>' + k + '</option>').join('') + '</select><button class="btn" data-act="tmplSave">Save template</button></div></div></div>';
    h += '<div class="card"><h4>Backup and move to another computer</h4><div class="sect-desc">Routing, automation settings and templates. API keys, browser logins and Codex sign-ins are never exported. An imported check command must be confirmed again.</div><div class="row"><button class="btn sec" data-act="exportCfg">Export settings</button><button class="btn sec" data-act="importCfg">Import settings</button></div></div>';
    return h;
  }

  // ---------- render ----------

  // ---------- 0.5: privacy, endpoints, network ----------
  const PV = () => (S && S.privacy) || { dlp: { mode: 'redact', pii: {}, custom: [], exemptLocal: true }, network: {}, audit: {}, custom: [] };
  const segBtn = (act, key, val, cur, label) => '<button data-privseg="' + key + '" data-v="' + esc(val) + '" class="' + (cur === val ? 'on' : '') + '">' + esc(label) + '</button>';
  const tog = (id, on, label, hint) => '<label class="tog" title="' + esc(hint || '') + '"><input type="checkbox" data-priv="' + id + '"' + (on ? ' checked' : '') + '> ' + esc(label) + '</label>';
  function tabPrivacy() {
    const P = PV(); const d = P.dlp; const modeHint = { off: 'Nothing is checked. Everything you attach is sent as it is.', warn: 'Sensitive text is sent, but you see a warning on the task.', redact: 'Secrets are replaced by placeholders before sending, and put back in the answer. (Default)', block: 'If anything sensitive is found, nothing is sent to that provider.' }[d.mode] || '';
    let h = '<div class="card"><h4>Privacy filter</h4><div class="small muted">Checks what is about to leave your computer. API keys, tokens, private keys, passwords in code and connection strings are always on. Models running on this computer (like Ollama on localhost) are never filtered.</div>' +
      '<div class="seg" style="margin:8px 0 4px">' + [['off', 'Off'], ['warn', 'Warn'], ['redact', 'Redact'], ['block', 'Block']].map(([v, l]) => segBtn('dlp', 'mode', v, d.mode, l)).join('') + '</div><div class="small muted" id="modeHint">' + esc(modeHint) + '</div>' +
      '<div class="small" style="margin:10px 0 4px"><b>Also look for personal data</b> <span class="muted">(off by default, because it can catch normal text)</span></div><div class="row" style="flex-wrap:wrap;gap:10px">' +
      tog('pii.card', d.pii.card, 'Card numbers', 'Only numbers that pass the card checksum') + tog('pii.email', d.pii.email, 'Email addresses') + tog('pii.phone', d.pii.phone, 'Phone numbers') + tog('pii.ids', d.pii.ids, 'ID numbers (Aadhaar, PAN, SSN)') + '</div>' +
      '<div style="margin-top:8px">' + tog('exemptLocal', d.exemptLocal, 'Do not filter models on this computer', 'Loopback addresses only. A model on another machine on your network is still filtered.') + '</div></div>';
    h += '<div class="card"><h4><span>Your own words and links</span><span class="small muted">' + d.custom.length + ' of 30</span></h4><div class="small muted">Anything that matches is treated like a secret. Plain text is matched as written; tick “pattern” for a regular expression.</div>';
    d.custom.forEach((c, i) => { h += '<div class="row" style="margin-top:4px"><span class="chip">' + esc(c.name) + '</span><code class="grow" style="overflow:hidden;text-overflow:ellipsis">' + esc(c.pattern) + '</code>' + (c.ignoreCase ? chip('', 'any case') : '') + '<button class="btn danger mini" data-act="dlpDel" data-i="' + i + '">Remove</button></div>'; });
    h += '<div class="row" style="margin-top:8px;flex-wrap:wrap"><input type="text" id="cpName" data-bind="cpName" placeholder="Label, e.g. Client name" value="' + esc(UI.cpName || '') + '" style="max-width:150px"><input type="text" id="cpPat" data-bind="cpPat" class="grow" placeholder="Word, link or pattern" value="' + esc(UI.cpPat || '') + '"><label class="tog"><input type="checkbox" data-bind="cpRegex"' + (UI.cpRegex ? ' checked' : '') + '> pattern</label><button class="btn" data-act="dlpAdd">Add</button></div></div>';
    const pr = UI.dlpPrev;
    h += '<div class="card"><h4>Try it</h4><div class="small muted">Paste some text to see what would be sent. This is not stored or sent anywhere.</div><textarea class="big" id="dlpText" data-bind="dlpText" placeholder="Paste text here…">' + esc(UI.dlpText || '') + '</textarea><div class="row" style="margin-top:6px"><button class="btn sec" data-act="dlpTest">Check</button></div>' +
      (pr ? (pr.blocked ? '<div class="err" style="margin-top:6px">Blocked: ' + esc(pr.summary) + '. Nothing would be sent.</div>' : '<div class="small" style="margin-top:6px">' + (pr.total ? '<b>' + esc(pr.summary) + '</b>' : 'Nothing sensitive found.') + '</div>' + (pr.total ? '<pre class="code" id="dlpOut" style="white-space:pre-wrap">' + esc(pr.text) + '</pre>' : '')) : '') + '</div>';
    const a = P.audit;
    h += '<div class="card"><h4>Audit log</h4><div class="small muted">A private record on this computer of what was sent and where: time, provider, account, model, size, file names and what the filter did. It never stores your prompt, the answer, keys or tokens.</div><div class="row" style="flex-wrap:wrap;gap:10px;margin:8px 0">' +
      tog('audit.enabled', a.enabled !== false, 'Keep an audit log') + tog('audit.includePaths', a.includePaths !== false, 'Include file names') + '</div><div class="small muted">' + (a.entries || 0) + ' entries · ' + fmtTok(a.bytes || 0).replace('k', ' KB').replace('M', ' MB') + ' · old files are removed automatically</div>' +
      '<div class="row" style="margin-top:6px"><button class="btn sec" data-act="auditShow">Show latest</button><button class="btn danger" data-act="auditClear">Clear</button></div>';
    if (UI.auditRows) { h += UI.auditRows.length ? '<div class="small" style="margin-top:6px;max-height:240px;overflow:auto">' + UI.auditRows.slice().reverse().map((r) => '<div class="meta" style="display:block;margin:2px 0"><span class="muted">' + esc(String(r.ts || '').replace('T', ' ').slice(0, 19)) + '</span> ' + esc(r.provider || '') + ' · ' + esc(r.account || '') + ' · ' + esc(r.host || '') + ' · ' + (r.ok ? 'ok' : '<span class="err">' + esc(r.error || 'failed') + '</span>') + (r.dlp ? ' · <span class="warnc">' + esc(r.dlp.summary || r.dlp.total + ' protected') + '</span>' : '') + (r.trim ? ' · ' + esc(r.trim) : '') + '</div>').join('') + '</div>' : '<div class="empty">Nothing logged yet.</div>'; }
    h += '</div>';
    const n = P.network;
    h += '<div class="card"><h4>Network</h4><div class="small muted">For company networks. Only HTTP proxies are supported (not SOCKS). Leave empty to use your system or VS Code proxy settings. Models on this computer never go through the proxy.</div><div style="display:grid;gap:6px;margin-top:6px">' +
      '<input type="text" id="netProxy" data-bind="netProxy" placeholder="Proxy, e.g. http://proxy.company.com:8080" value="' + esc(UI.netProxy != null ? UI.netProxy : n.proxy || '') + '"><input type="text" id="netNo" data-bind="netNo" placeholder="No-proxy list, e.g. .internal,10.0.0.5" value="' + esc(UI.netNo != null ? UI.netNo : n.noProxy || '') + '">' +
      '<input type="text" id="netCa" data-bind="netCa" placeholder="Extra certificate file (.pem) for a company proxy" value="' + esc(UI.netCa != null ? UI.netCa : n.caFile || '') + '"><label class="tog"><input type="checkbox" data-priv="net.strictSSL"' + (n.strictSSL !== false ? ' checked' : '') + '> Check certificates (turn off only if you must)</label></div>' +
      '<div class="row" style="margin-top:8px;flex-wrap:wrap"><button class="btn" data-act="netSave">Save</button><input type="text" id="netUrl" data-bind="netUrl" class="grow" placeholder="https://api.deepseek.com" value="' + esc(UI.netUrl || '') + '"><button class="btn sec" data-act="netTest">Test connection</button></div>' +
      (UI.netRes ? '<div class="small" style="margin-top:6px">' + (UI.netRes.ok ? '<span class="okc">Reached it</span> (HTTP ' + UI.netRes.status + ', ' + UI.netRes.ms + ' ms)' : '<span class="err">Failed: ' + esc(UI.netRes.error) + '</span>') + '</div>' : '') + '</div>';
    return h;
  }
  function endpointsCard() {
    const P = PV(); let h = '<div class="card"><h4><span>Endpoints</span><span class="small muted">' + P.custom.length + ' of ' + (P.maxCustom || 20) + '</span></h4><div class="small muted">Use any other server: Ollama on this computer or a server, LM Studio, vLLM, LiteLLM, Azure OpenAI, or your company gateway. Endpoints are saved on this computer only and are never exported.</div>';
    P.custom.forEach((c) => { h += '<div class="row" style="margin-top:4px"><span class="pv"><i style="background:' + esc(c.color) + '"></i>' + esc(c.name) + '</span><span class="small muted grow" style="overflow:hidden;text-overflow:ellipsis">' + esc(c.baseUrl) + ' · ' + esc(c.style) + (c.keyless ? ' · no key' : '') + '</span><button class="btn danger mini" data-act="epDel" data-id="' + esc(c.id) + '">Remove</button></div>'; });
    h += '<details' + det('epadd', !P.custom.length) + ' style="margin-top:8px"><summary class="small">Add an endpoint</summary><div style="display:grid;gap:6px;margin-top:6px">' +
      '<input type="text" id="epName" data-bind="epName" placeholder="Name, e.g. Company gateway" value="' + esc(UI.epName || '') + '"><input type="text" id="epUrl" data-bind="epUrl" placeholder="Address, e.g. http://10.0.0.7:8000/v1" value="' + esc(UI.epUrl || '') + '">' +
      '<div class="row"><select id="epStyle" data-bind="epStyle" class="grow">' + [['openai', 'OpenAI-compatible (most servers)'], ['anthropic', 'Anthropic-compatible'], ['ollama', 'Ollama']].map(([v, l]) => '<option value="' + v + '"' + ((UI.epStyle || 'openai') === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
      '<select id="epAuth" data-bind="epAuth"><option value="bearer"' + ((UI.epAuth || 'bearer') === 'bearer' ? ' selected' : '') + '>Key as Bearer</option><option value="header"' + (UI.epAuth === 'header' ? ' selected' : '') + '>Key in a header</option><option value="none"' + (UI.epAuth === 'none' ? ' selected' : '') + '>No key</option></select></div>' +
      (UI.epAuth === 'header' ? '<input type="text" id="epHdrName" data-bind="epHdrName" placeholder="Header name, e.g. api-key" value="' + esc(UI.epHdrName || '') + '">' : '') +
      '<div class="row"><input type="text" id="epModels" data-bind="epModels" class="grow" placeholder="Models, comma separated" value="' + esc(UI.epModels || '') + '"><input type="number" min="1024" id="epCtx" data-bind="epCtx" style="width:110px" placeholder="Context (tokens)" value="' + esc(UI.epCtx || '') + '"></div>' +
      '<div class="row"><button class="btn" data-act="epAdd">Add endpoint</button></div></div></details></div>';
    return h;
  }



  // ---------- Skills: modes, your skills, GitHub import ----------
  const SK = () => (S && S.skills) || { items: [], modes: [], budget: 12000, limits: { maxChars: 40000, minBudget: 2000, maxBudget: 40000 }, kinds: {}, suggested: [] };
  const kindName = (k) => (S.kinds && S.kinds[k] ? S.kinds[k].label : k);
  const kindsText = (ks) => (ks && ks.length ? ks.map(kindName).join(', ') : 'All task types');
  function skFiltered() { const q = (UI.skQ || '').toLowerCase(); const flt = UI.skFilter || 'all'; return SK().items.filter((s) => (!q || (s.name + ' ' + (s.description || '')).toLowerCase().includes(q)) && (flt === 'all' || (flt === 'on' && s.enabled) || (flt === 'off' && !s.enabled) || (flt === 'mine' && !s.builtin) || (flt === 'github' && s.source))); }
  function skillRow(s) {
    const open = UI.skOpen === s.id; const src = s.source;
    let h = '<div class="skrow" data-skill="' + esc(s.id) + '"><div class="row"><label class="chk grow" title="' + (s.enabled ? 'On: used for matching tasks' : 'Off') + '"><input type="checkbox" data-act="skToggle" data-id="' + esc(s.id) + '"' + (s.enabled ? ' checked' : '') + ' aria-label="Use ' + esc(s.name) + '"><b>' + esc(s.name) + '</b></label>' +
      (s.builtin ? '<span class="chip">built in</span>' : src ? '<span class="chip">GitHub</span>' : '<span class="chip">yours</span>') + '<button class="btn sm ghost" data-act="skView" data-id="' + esc(s.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? 'Hide' : 'View') + '</button></div>' +
      (s.description ? '<div class="small muted">' + esc(s.description) + '</div>' : '') +
      '<div class="small muted">' + esc(kindsText(s.kinds)) + ' · ' + fmtTok(Math.round(s.chars / 4)) + ' tokens' + (src ? ' · <a href="#" data-act="openUrl" data-url="' + esc(src.url) + '">source</a>' + (src.license ? ' · ' + esc(src.license) : ' · no licence found') : '') + '</div>' +
      ((s.flags || []).length ? '<div class="small warn" role="note">Read before switching on: ' + s.flags.map(esc).join('; ') + '</div>' : '');
    if (open) {
      const v = UI.skView && UI.skView.id === s.id ? UI.skView : null;
      h += '<div class="skview">' + (v ? '<pre class="skpre">' + esc(v.content) + '</pre>' : '<div class="small muted">Loading…</div>');
      h += '<div class="row" style="margin-top:6px;flex-wrap:wrap">' + (s.builtin ? '<button class="btn sm" data-act="skCopy" data-id="' + esc(s.id) + '">Copy to edit</button>' : '<button class="btn sm" data-act="skEdit" data-id="' + esc(s.id) + '">Edit</button><button class="btn sm ghost" data-act="skCopy" data-id="' + esc(s.id) + '">Duplicate</button>' + (src ? '<button class="btn sm ghost" data-act="skRefresh" data-id="' + esc(s.id) + '">Update from GitHub</button>' : '') + '<button class="btn sm ghost danger" data-act="skDel" data-id="' + esc(s.id) + '">Remove</button>') + '</div></div>';
    }
    return h + '</div>';
  }
  function kindChecks(prefix, sel) {
    const ks = Object.keys(S.kinds || {});
    return '<div class="kchips" role="group" aria-label="Applies to">' + ks.map((k) => '<label class="chk"><input type="checkbox" data-kind-for="' + prefix + '" value="' + esc(k) + '"' + ((sel || []).includes(k) ? ' checked' : '') + '> ' + esc(kindName(k)) + '</label>').join('') + '</div>';
  }
  function tabSkills() {
    const K = SK(); const items = K.items; const on = items.filter((s) => s.enabled).length; const flt = UI.skFilter || 'all';
    const list = skFiltered();
    let h = '<div class="card"><h4>Skills and modes</h4><div class="small muted">A <b>skill</b> is a short written guideline the AI follows, like a debugging method or a code review checklist. Skills are only text: they never run anything. A <b>mode</b> picks a way of working (for example Debugging or Production) and brings its own skills. Choose the mode in the Ask tab.</div></div>';
    // ----- modes
    h += '<div class="card"><h4><span>Modes</span><button class="btn sm" data-act="mdNew">New mode</button></h4>' +
      '<div class="small muted">Every mode adds its own instructions and skills to the task, even if those skills are switched off in the list.</div><div style="margin-top:6px;display:grid;gap:6px">' +
      K.modes.map((m) => '<div class="skrow"><div class="row"><b class="grow">' + esc(m.name) + '</b>' + (m.builtin ? '<span class="chip">built in</span>' : '<span class="chip">yours</span>') + '<button class="btn sm ghost" data-act="mdEdit" data-id="' + esc(m.id) + '">' + (m.builtin ? 'View' : 'Edit') + '</button></div><div class="small muted">' + esc(m.description || '') + '</div><div class="small muted">' + (m.kind ? 'Task type: ' + esc(kindName(m.kind)) + ' · ' : '') + (m.skills || []).length + ' skill' + ((m.skills || []).length === 1 ? '' : 's') + '</div></div>').join('') + '</div>';
    if (UI.mdEdit) {
      const e = UI.mdEdit; const ro = !!e.builtin;
      h += '<div class="skform" id="mdForm"><h4>' + (ro ? 'Built-in mode' : e.id ? 'Edit mode' : 'New mode') + '</h4><input type="text" id="mdName" data-bind="mdName" placeholder="Mode name" value="' + esc(UI.mdName != null ? UI.mdName : e.name || '') + '"' + (ro ? ' disabled' : '') + '>' +
        '<input type="text" id="mdDesc" data-bind="mdDesc" placeholder="One line: when to use it" value="' + esc(UI.mdDesc != null ? UI.mdDesc : e.description || '') + '"' + (ro ? ' disabled' : '') + '>' +
        '<select id="mdKind" data-bind="mdKind"' + (ro ? ' disabled' : '') + ' aria-label="Task type"><option value="">Keep the task type I choose</option>' + Object.keys(S.kinds || {}).map((k) => '<option value="' + esc(k) + '"' + ((UI.mdKind != null ? UI.mdKind : e.kind || '') === k ? ' selected' : '') + '>' + esc(kindName(k)) + '</option>').join('') + '</select>' +
        '<textarea class="big" id="mdInstr" data-bind="mdInstr" placeholder="How the AI should work in this mode" ' + (ro ? 'disabled' : '') + '>' + esc(UI.mdInstr != null ? UI.mdInstr : e.instruction || '') + '</textarea>' +
        '<div class="small muted" style="margin-top:4px">Skills in this mode</div><div class="mdskills">' + items.map((s) => '<label class="chk"><input type="checkbox" data-md-skill="' + esc(s.id) + '"' + (((UI.mdSkills || e.skills || []).includes(s.id)) ? ' checked' : '') + (ro ? ' disabled' : '') + '> ' + esc(s.name) + '</label>').join('') + '</div>' +
        '<div class="row" style="margin-top:6px">' + (ro ? '' : '<button class="btn" data-act="mdSave">Save mode</button>') + '<button class="btn ghost" data-act="mdCancel">' + (ro ? 'Close' : 'Cancel') + '</button>' + (ro ? '<button class="btn" data-act="mdDup">Duplicate to edit</button>' : '') + (!ro && e.id ? '<button class="btn ghost danger" data-act="mdDel" data-id="' + esc(e.id) + '">Delete</button>' : '') + '</div></div>';
    }
    h += '</div>';
    // ----- list
    h += '<div class="card"><h4><span>Your skills <span class="muted">(' + on + ' of ' + items.length + ' on)</span></span></h4>' +
      '<div class="row" style="flex-wrap:wrap"><input type="text" id="skQ" data-bind="skQ" class="grow" placeholder="Search skills…" value="' + esc(UI.skQ || '') + '" aria-label="Search skills"><select data-bind="skFilter" aria-label="Show">' + [['all', 'All'], ['on', 'On'], ['off', 'Off'], ['mine', 'Yours'], ['github', 'From GitHub']].map(([k, l]) => '<option value="' + k + '"' + (flt === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></div>' +
      '<div class="row" style="margin-top:6px;flex-wrap:wrap"><button class="btn sm ghost" data-act="skAll" data-on="1">Switch on shown (' + list.length + ')</button><button class="btn sm ghost" data-act="skAll" data-on="0">Switch off shown</button></div>' +
      '<div style="margin-top:6px;display:grid;gap:6px" id="skList">' + (list.length ? list.map(skillRow).join('') : '<div class="small muted">Nothing matches.</div>') + '</div>' +
      '<div class="row" style="margin-top:8px"><span class="small muted grow">Skills may use up to</span><input type="number" id="skBudget" data-bind="skBudget" min="' + K.limits.minBudget + '" max="' + K.limits.maxBudget + '" step="1000" style="width:90px" value="' + esc(UI.skBudget != null ? UI.skBudget : K.budget) + '" aria-label="Skill size budget in characters"><span class="small muted">characters</span><button class="btn sm" data-act="skBudgetSave">Save</button></div>' +
      '<div class="small muted">If skills together are longer than this, the longest ones are shortened or left out, and the task says so.</div></div>';
    // ----- add yours
    h += '<div class="card"><h4>Add your own skill</h4><div class="small muted">Write it, paste a <code>SKILL.md</code>, or add files from your computer.</div>' +
      '<input type="text" id="skName" data-bind="skName" placeholder="Name" value="' + esc(UI.skName || '') + '" style="margin-top:6px"><input type="text" id="skDesc" data-bind="skDesc" placeholder="One line about what it is for (optional)" value="' + esc(UI.skDesc || '') + '" style="margin-top:4px">' +
      '<textarea class="big" id="skText" data-bind="skText" placeholder="The guideline, in plain words. Example: Prefer small functions. Name things for what they do.">' + esc(UI.skText || '') + '</textarea>' +
      '<div class="small muted" style="margin-top:4px">Use it for</div>' + kindChecks('new', UI.skKinds || []) +
      '<div class="row" style="margin-top:6px;flex-wrap:wrap"><button class="btn" data-act="skAdd">' + (UI.skEditId ? 'Save changes' : 'Add skill') + '</button>' + (UI.skEditId ? '<button class="btn ghost" data-act="skCancelEdit">Cancel</button>' : '<button class="btn ghost" data-act="skFile">Add from files…</button>') + '</div></div>';
    // ----- github
    const C = UI.skCand;
    h += '<div class="card"><h4>Find skills on GitHub</h4><div class="small muted">Paste a repository address. You pick which skills to download. Only <code>github.com</code> is contacted, and downloaded skills start <b>switched off</b>.</div>' +
      '<div class="row" style="margin-top:6px"><input type="text" id="skUrl" data-bind="skUrl" class="grow" placeholder="https://github.com/owner/repo" value="' + esc(UI.skUrl || '') + '" aria-label="GitHub repository"><button class="btn" data-act="skFind"' + (UI.skBusy ? ' disabled' : '') + '>' + (UI.skBusy === 'find' ? 'Looking…' : 'Find') + '</button></div>' +
      (K.suggested.length ? '<div class="small muted" style="margin-top:6px">Ideas to try (not reviewed by us. Read what you download and check each repository’s licence):</div><div class="row" style="flex-wrap:wrap;gap:4px">' + K.suggested.map((x) => '<button class="btn sm ghost" data-act="skSuggest" data-url="' + esc(x.url) + '" title="' + esc(x.note) + '">' + esc(x.name) + '</button>').join('') + '</div>' : '');
    if (C && C.ok === false) h += '<div class="err" role="alert" style="margin-top:6px">' + esc(C.error) + '</div>';
    if (C && C.ok) {
      const big = (i) => i.tooLarge || (i.size || 0) > K.limits.maxChars; const sel = new Set(UI.skPick || []); const free = C.items.filter((i) => !i.already && !big(i));
      h += '<div style="margin-top:8px"><div class="small"><b>' + esc(C.owner + '/' + C.repo) + '</b> · ' + (C.info && C.info.license ? esc(C.info.license) : 'no licence found') + (C.info && C.info.stars != null ? ' · ' + C.info.stars + ' stars' : '') + '</div>' + (C.info && C.info.description ? '<div class="small muted">' + esc(C.info.description) + '</div>' : '') +
        (C.truncated ? '<div class="small warn">This repository is very large. Only part of it was listed.</div>' : '') + (C.items.length ? '' : '<div class="small muted">No <code>SKILL.md</code> files found here.</div>') +
        '<div class="row" style="margin-top:6px;flex-wrap:wrap"><button class="btn sm ghost" data-act="skPickAll">Select all (' + free.length + ')</button><button class="btn sm ghost" data-act="skPickNone">None</button></div><div class="skcands">' +
        C.items.map((i) => '<label class="chk' + (i.already || big(i) ? ' dim' : '') + '"><input type="checkbox" data-pick="' + esc(i.path) + '"' + (sel.has(i.path) ? ' checked' : '') + (i.already || big(i) ? ' disabled' : '') + '> ' + esc(i.name) + ' <span class="small muted">' + esc(i.path) + (i.already ? ' · already saved' : big(i) ? ' · too large (over ' + Math.round(K.limits.maxChars / 1000) + ' KB)' : '') + '</span></label>').join('') + '</div>' +
        '<div class="row" style="margin-top:6px"><button class="btn" data-act="skImport"' + (sel.size && !UI.skBusy ? '' : ' disabled') + '>' + (UI.skBusy === 'import' ? 'Downloading…' : 'Download ' + sel.size + ' selected') + '</button></div></div>';
    }
    return h + '</div>';
  }


  // ---------- Browser: let the AI (or you) work in tabs of the connected browser ----------
  const BR = () => (S && S.browser) || null;
  const STATUS = { running: 'Doing', ok: 'Done', blocked: 'Blocked', declined: 'Declined', waiting: 'Needs your OK', error: 'Failed', ask: 'Question' };
  function hostOfUrl(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return String(u || '').slice(0, 40); } }
  function tabBrowser() {
    const B = BR(); if (!B) return '<div class="card"><div class="small muted">Browser control is not available.</div></div>';
    const s = B.settings; const info = B.info; const ch = info && info.ok ? info.chrome : null; const run = B.running;
    if (!UI.brAsked || Date.now() - UI.brAsked > 20000) { UI.brAsked = Date.now(); setTimeout(() => send({ t: 'browser.refresh' }), 0); }
    let h = '<div class="card"><h4><span>Browser control</span><span>' + (ch ? (ch.killed ? '<span class="chip bad">Stopped</span>' : '<span class="chip ok">Connected</span>') : '<span class="chip">Not connected</span>') + '</span></h4>';
    h += '<div class="small muted">Let the AI work in this browser for you: open pages, read them, click and type, and report back. You can also drive tabs yourself from here. Every page the AI touches is outlined in blue with a Stop button, and Stop here or in Chrome always works.</div>';
    if (!B.connected) h += '<div class="err" role="alert" style="margin-top:6px">Chrome is not connected. Install the Switchboard Bridge in Chrome, then in Settings press <b>Copy token</b> and paste it into the bridge.</div>';
    else if (info && !info.ok) h += '<div class="err" role="alert" style="margin-top:6px">' + esc(info.error || 'Chrome did not answer.') + '</div>';
    if (ch) {
      h += '<div class="small" style="margin-top:6px">Website access in Chrome: <b>' + (ch.allSites ? 'all websites' : ch.origins.length ? ch.origins.length + ' allowed' : 'none yet') + '</b> · tabs under control: <b>' + ch.owned + '</b></div>';
      if (!ch.allSites && !ch.origins.length) h += '<div class="small warn" style="margin-top:4px">Nothing works until you allow websites in Chrome. This is Chrome\u2019s own permission, so only you can grant it.</div>';
    }
    h += '<div class="row" style="margin-top:8px;flex-wrap:wrap">' + (ch && ch.killed ? '<button class="btn" data-act="brResume">Resume browser control</button>' : '<button class="btn danger stopbtn" data-act="brStop" aria-label="Stop browser control now">Stop browser control</button>') + '<button class="btn ghost" data-act="brOptions">Allow websites in Chrome…</button><button class="btn ghost" data-act="brRefresh">Refresh</button></div></div>';
    // ----- how careful
    h += '<div class="card"><h4>How careful should it be?</h4><div role="radiogroup" aria-label="Safety mode" style="display:grid;gap:6px">' +
      Object.keys(B.modes).map((k) => '<label class="chk modecard' + (s.mode === k ? ' on' : '') + '"><input type="radio" name="brmode" data-act="brMode" data-brm="' + k + '"' + (s.mode === k ? ' checked' : '') + '><span><b>' + esc(B.modes[k].label) + '</b><br><span class="small muted">' + esc(B.modes[k].short) + '</span></span></label>').join('') + '</div>';
    if (s.mode === 'free' || UI.brFreeOpen) {
      h += '<div class="skform"><div class="small warn" role="note"><b>Free mode</b> lets the AI act on any website without asking, including sending and deleting things in your logged-in accounts. A page it reads could try to trick it. Use it only for tasks you would trust it with, and keep an eye on the blue outline.</div>' +
        (B.freeActive ? '<div class="row" style="margin-top:6px"><span class="grow">On. Turns itself off in <b data-until="' + s.freeUntil + '">' + fmtDur(B.freeLeftMs) + '</b></span><button class="btn" data-act="brFreeOff">Turn off</button></div>'
          : '<div class="row" style="margin-top:6px"><select id="brFreeMin" data-bind="brFreeMin" aria-label="How long">' + B.freeMinutes.map((m) => '<option value="' + m + '"' + (+(UI.brFreeMin || 30) === m ? ' selected' : '') + '>' + m + ' minutes</option>').join('') + '</select><button class="btn" data-act="brFreeOn">Turn on Free mode</button></div>') + '</div>';
    }
    h += '<details class="small" style="margin-top:6px"><summary>Never touched in any mode</summary><div class="muted" style="margin-top:4px">Bank and payment pages, sign-in pages, password managers, AI chat sites, browser pages and files. Password and card fields are never typed into or read. Anything you add to the blocked list below.</div></details></div>';
    // ----- lists
    h += '<div class="card"><h4>Websites</h4>' + (s.mode === 'sites' ? siteList('Allowed', s.allowed, 'brAllow', 'brAllowRm', 'brSite', 'example.com', 'The AI works freely on these, and asks before sending, buying or deleting.') : '<div class="small muted">The allowed list is used in <b>Allowed sites only</b> mode.</div>') + siteList('Blocked by you', s.blocked, 'brBlock', 'brBlockRm', 'brBlockIn', 'site you never want touched', 'Never touched, in any mode.') + '</div>';
    // ----- agent
    h += '<div class="card"><h4>Ask the AI to do something</h4>' +
      '<textarea class="big" id="brGoal" data-bind="brGoal" placeholder="Example: Open example.com, find the pricing page and tell me the monthly price." aria-label="What should the browser do?"' + (run ? ' disabled' : '') + '>' + esc(UI.brGoal || '') + '</textarea>' +
      '<div class="row" style="margin-top:4px;flex-wrap:wrap"><input type="text" id="brStart" data-bind="brStart" class="grow" placeholder="Start at (optional) https://…" value="' + esc(UI.brStart || '') + '" aria-label="Start address"' + (run ? ' disabled' : '') + '><label class="small muted">Up to <input type="number" id="brMax" data-bind="brMax" min="1" max="60" style="width:56px" value="' + esc(UI.brMax || s.maxSteps) + '"' + (run ? ' disabled' : '') + ' aria-label="Maximum steps"> steps</label></div>' +
      '<div class="row" style="margin-top:6px">' + (run ? '<button class="btn danger stopbtn" data-act="brStop">Stop</button><span class="small muted">Step ' + run.step + ' of ' + run.max + '</span>' : '<button class="btn" data-act="brRun">Run</button>') + '</div>';
    if (B.confirm) {
      const c = B.confirm;
      h += '<div class="confirm" role="alertdialog" aria-label="Approval needed"><div><b>Approve this?</b></div><div>' + esc(c.text) + '</div><div class="small muted">' + esc(c.reason || '') + (c.host ? ' · ' + esc(c.host) : '') + '</div><div class="row" style="flex-wrap:wrap;margin-top:6px"><button class="btn" data-act="brOk" data-id="' + esc(c.id) + '">Approve</button>' + (c.offerAllow ? '<button class="btn ghost" data-act="brOkSite" data-id="' + esc(c.id) + '">Approve and always allow ' + esc(c.offerAllow) + '</button>' : '') + '<button class="btn ghost danger" data-act="brNo" data-id="' + esc(c.id) + '">Decline</button></div></div>';
    }
    if (run && run.events.length) h += '<div class="brlog" aria-live="polite">' + run.events.filter((e) => e.status !== 'waiting').slice(-30).map((e) => '<div class="brev ' + e.status + '"><span class="brst">' + esc(STATUS[e.status] || e.status) + '</span> ' + esc(e.text) + (e.thought ? '<div class="small muted">' + esc(e.thought) + '</div>' : '') + '</div>').join('') + '</div>';
    if (B.last && !run) {
      const L = B.last; h += '<div class="brresult' + (L.ok ? '' : ' bad') + '"><div><b>' + (L.ok ? (L.why === 'question' ? 'The AI has a question' : 'Finished') : 'Stopped') + '</b> · ' + L.steps + ' step' + (L.steps === 1 ? '' : 's') + (L.why && L.why !== 'question' ? ' · ' + esc(L.why) : '') + '</div>' + (L.answer ? '<div class="brans">' + esc(L.answer) + '</div>' : '') + '<div class="small muted">Goal: ' + esc(L.goal) + '</div></div>';
    }
    h += '</div>';
    // ----- tabs
    const tabs = (info && info.ok ? info.tabs : []);
    h += '<div class="card"><h4>Tabs</h4><div class="row"><input type="text" id="brUrl" data-bind="brUrl" class="grow" placeholder="Open a website in a new controlled tab" value="' + esc(UI.brUrl || '') + '" aria-label="Website address"><button class="btn" data-act="brOpen">Open</button></div>';
    h += '<div class="small muted" style="margin-top:4px">' + (tabs.length ? 'Controlled tabs are in the blue Switchboard group in Chrome. Press Adopt to let the AI use another tab.' : 'No tabs yet.') + '</div><div style="display:grid;gap:6px;margin-top:6px">' +
      tabs.filter((t) => t.owned || UI.brAll).slice(0, 40).map(tabRow).join('') + '</div>' +
      '<label class="chk" style="margin-top:6px"><input type="checkbox" data-act="brAll"' + (UI.brAll ? ' checked' : '') + '> Show all tabs in the browser</label>';
    if (UI.brSnap) h += snapView(UI.brSnap);
    if (UI.brShot) h += '<div style="margin-top:6px"><img alt="Screenshot of the tab" src="' + esc(UI.brShot.image) + '" style="max-width:100%;border-radius:4px"></div>';
    return h + '</div>';
  }
  function siteList(title, list, addAct, rmAct, inputKey, ph, help) {
    return '<div style="margin-bottom:8px"><div class="small"><b>' + esc(title) + '</b> <span class="muted">· ' + esc(help) + '</span></div>' +
      '<div class="row" style="flex-wrap:wrap;gap:4px;margin:4px 0">' + (list.length ? list.map((x) => '<span class="chip">' + esc(x) + ' <button class="x" data-act="' + rmAct + '" data-host="' + esc(x) + '" aria-label="Remove ' + esc(x) + '">×</button></span>').join('') : '<span class="small muted">None</span>') + '</div>' +
      '<div class="row"><input type="text" id="' + inputKey + '" data-bind="' + inputKey + '" class="grow" placeholder="' + esc(ph) + '" value="' + esc(UI[inputKey] || '') + '" aria-label="' + esc(title) + ' website"><button class="btn sm" data-act="' + addAct + '">Add</button></div></div>';
  }
  function tabRow(t) {
    return '<div class="skrow"><div class="row"><b class="grow" title="' + esc(t.url) + '">' + esc(t.title || hostOfUrl(t.url) || 'Untitled') + '</b>' + (t.owned ? '<span class="chip ok">Controlled</span>' : '') + (t.blocked ? '<span class="chip bad">Never</span>' : '') + '</div><div class="small muted">' + esc(hostOfUrl(t.url)) + (t.blocked ? ' · ' + esc(t.blocked) : '') + '</div>' +
      '<div class="row" style="flex-wrap:wrap;gap:4px;margin-top:4px">' + (t.owned ? '<button class="btn sm ghost" data-act="brLook" data-id="' + t.id + '">Look</button><button class="btn sm ghost" data-act="brShow" data-id="' + t.id + '">Show tab</button><button class="btn sm ghost" data-act="brNav" data-id="' + t.id + '" data-nav="back" aria-label="Back">←</button><button class="btn sm ghost" data-act="brNav" data-id="' + t.id + '" data-nav="reload" aria-label="Reload">↻</button><button class="btn sm ghost" data-act="brShot" data-id="' + t.id + '">Screenshot</button><button class="btn sm ghost" data-act="brRelease" data-id="' + t.id + '">Release</button><button class="btn sm ghost danger" data-act="brClose" data-id="' + t.id + '">Close</button>' : (t.blocked ? '' : '<button class="btn sm" data-act="brAdopt" data-id="' + t.id + '">Adopt</button>')) + '</div></div>';
  }
  function snapView(sn) {
    const snap = sn.snap; return '<div class="skform"><h4><span>What the AI would see</span><button class="btn sm ghost" data-act="brSnapClose">Close</button></h4><div class="small muted">' + esc(snap.title || '') + ' · ' + esc(hostOfUrl(snap.url)) + '</div>' + (snap.note ? '<div class="small warn">' + esc(snap.note) + '</div>' : '') +
      '<div class="skcands" style="max-height:240px">' + (snap.elements.length ? snap.elements.map((e) => '<div class="row"><span class="small muted" style="min-width:26px">[' + e.ref + ']</span><span class="grow small">' + esc(e.role) + ' ' + esc(e.name || '') + (e.secret ? ' <i>(private)</i>' : '') + '</span>' + (e.role === 'textbox' && !e.secret ? '<input type="text" data-brtype="' + e.ref + '" placeholder="text" style="width:90px" aria-label="Text for ' + esc(e.name || 'field') + '"><button class="btn sm ghost" data-act="brType" data-ref="' + e.ref + '" data-id="' + sn.tabId + '">Type</button>' : (e.secret || e.disabled ? '' : '<button class="btn sm ghost" data-act="brClick" data-ref="' + e.ref + '" data-id="' + sn.tabId + '">Click</button>')) + '</div>').join('') : '<div class="small muted">Nothing to click on this page.</div>') + '</div></div>';
  }

  // ---------- answer view: a wide tab beside the editor ----------
  let AVB = [];   // code blocks of the answer on screen, referenced by index (keeps big code out of the HTML attributes)
  const slimTurn = (t) => ({ taskId: t.taskId, prompt: t.prompt, text: t.text, explanation: t.explanation, edits: t.edits, rejected: t.rejected, result: t.result, skills: t.skills, label: t.label });
  const EXT = { javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', python: 'py', py: 'py', bash: 'sh', sh: 'sh', shell: 'sh', json: 'json', html: 'html', css: 'css', php: 'php', java: 'java', go: 'go', rust: 'rs', rs: 'rs', ruby: 'rb', sql: 'sql', yaml: 'yml', yml: 'yml', markdown: 'md', md: 'md', c: 'c', cpp: 'cpp', csharp: 'cs', cs: 'cs', kotlin: 'kt', swift: 'swift', dart: 'dart', jsx: 'jsx', tsx: 'tsx' };
  function avSplit(text) {
    const parts = String(text || '').split(/```([^\n]*)\n([\s\S]*?)```/g); const out = [];
    for (let i = 0; i < parts.length; i += 3) {
      if (parts[i].trim()) out.push({ type: 'prose', text: parts[i] });
      if (i + 2 < parts.length) out.push({ type: 'code', lang: String(parts[i + 1] || '').trim().split(/\s+/)[0].slice(0, 20), code: parts[i + 2].replace(/\n$/, '') });
    }
    return out;
  }
  const avInline = (t) => esc(t).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  function avProse(text) {
    return String(text).trim().split(/\n{2,}/).map((blk) => {
      const lines = blk.split('\n'); const h = /^(#{1,4})\s+(.*)$/.exec(lines[0]);
      if (h && lines.length === 1) return '<h' + (h[1].length + 1) + ' class="avh">' + avInline(h[2]) + '</h' + (h[1].length + 1) + '>';
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) return '<ul>' + lines.map((l) => '<li>' + avInline(l.replace(/^\s*[-*]\s+/, '')) + '</li>').join('') + '</ul>';
      if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) return '<ol>' + lines.map((l) => '<li>' + avInline(l.replace(/^\s*\d+[.)]\s+/, '')) + '</li>').join('') + '</ol>';
      return '<p>' + lines.map(avInline).join('<br>') + '</p>';
    }).join('');
  }
  const avBtn = (act, i, label, cls) => '<button class="btn ' + (cls || 'sec') + ' mini" data-act="' + act + '" data-i="' + i + '" data-lbl="' + esc(label) + '">' + esc(label) + '</button>';
  function avCode(seg) {
    const i = AVB.push({ code: seg.code, lang: seg.lang }) - 1; const n = seg.code.split('\n').length;
    return '<div class="avcode"><div class="avch"><span class="avlang">' + esc(seg.lang || 'code') + '</span><span class="small muted">' + n + ' line' + (n === 1 ? '' : 's') + '</span><span class="grow"></span>' +
      avBtn('avCopy', i, 'Copy', 'sec') + avBtn('avInsert', i, 'Insert at cursor') + avBtn('avReplace', i, 'Replace selection') + avBtn('avNew', i, 'New file') + avBtn('avSaveCode', i, 'Save…') + '</div>' +
      '<pre class="avpre' + (UI.avWrap === false ? '' : ' wrap') + '" tabindex="0"><code>' + esc(seg.code) + '</code></pre></div>';
  }
  function answerView() {
    const done = thread.turns.filter((t) => t.status === 'done'); const t = turnOf(UI.ansId) || done[done.length - 1];
    if (!t) return '<div class="av"><div class="empty">Waiting for an answer…<br><span class="small">In the Ask tab, press <b>Open on the right</b> under an answer, or turn on <b>Show answers on the right</b>.</span></div></div>';
    AVB = []; const r = t.result || {}; const segs = avSplit(t.explanation != null ? t.explanation : t.text);
    const body = segs.map((sg) => (sg.type === 'prose' ? avProse(sg.text) : avCode(sg))).join('');
    const ready = (t.edits || []).filter((e) => (e.status === 'ok' || e.status === 'partial') && !e.applied);
    const first = String(t.prompt || '').split('\n').find((l) => l.trim()) || 'Answer';
    const hist = done.length > 1 ? '<select data-act="avPick" aria-label="Earlier answers">' + done.slice().reverse().map((x) => '<option value="' + esc(x.taskId) + '"' + (x.taskId === t.taskId ? ' selected' : '') + '>' + esc(String(x.prompt || '').replace(/\s+/g, ' ').slice(0, 60) || 'Answer') + '</option>').join('') + '</select>' : '';
    return '<div class="av" style="--avfs:' + (UI.avFs || 13) + 'px"><header class="avbar"><div class="avt"><b title="' + esc(first) + '">' + esc(first.slice(0, 140)) + '</b><div class="row small muted">' + pv(r.provider) + '<span>' + esc(r.label || '') + '</span><span>' + esc(r.model || '') + '</span>' + (r.ms ? '<span>' + fmtDur(r.ms) + '</span>' : '') + '</div></div>' +
      '<div class="avact">' + hist + '<button class="btn sec mini" data-act="avCopyAll" data-lbl="Copy answer">Copy answer</button>' + (AVB.length > 1 ? '<button class="btn sec mini" data-act="avCopyCode" data-lbl="Copy all code">Copy all code</button>' : '') +
      '<button class="btn sec mini" data-act="avSaveMd">Save as .md</button><button class="btn sec mini" data-act="avWrap" aria-pressed="' + (UI.avWrap !== false) + '">Wrap lines: ' + (UI.avWrap === false ? 'off' : 'on') + '</button>' +
      '<button class="btn sec mini" data-act="avFs" data-d="-1" aria-label="Smaller text">A−</button><button class="btn sec mini" data-act="avFs" data-d="1" aria-label="Larger text">A+</button>' +
      (ready.length > 1 ? '<button class="btn mini" data-act="applyAll" data-id="' + esc(t.taskId) + '">Apply all (' + ready.length + ')</button>' : '') + '</div></header>' +
      '<div class="avbody"><details class="small" style="margin-bottom:8px"><summary>Your question</summary><div style="white-space:pre-wrap;word-break:break-word;margin-top:4px">' + esc(t.prompt) + '</div></details>' + body +
      ((t.edits && t.edits.length) ? '<div class="avedits">' + renderEdits(t) + '</div>' : '') + (t.rejected && t.rejected.length ? '<div class="small warnc" style="margin-top:6px">Ignored unsafe/excluded paths: ' + t.rejected.map((x) => esc(x.path || '(no path)') + ' (' + esc(x.reason) + ')').join(', ') + '</div>' : '') + '</div></div>';
  }
  function copyTo(text, el) {
    const ok = () => { if (el) { const l = el.dataset.lbl || el.textContent; el.textContent = 'Copied ✓'; setTimeout(() => { if (el.isConnected) el.textContent = l; }, 1400); } };
    try { navigator.clipboard.writeText(text).then(ok, () => { send({ t: 'copy', text }); ok(); }); } catch (e) { send({ t: 'copy', text }); ok(); }
  }
  const avTurn = () => { const done = thread.turns.filter((t) => t.status === 'done'); return turnOf(UI.ansId) || done[done.length - 1]; };

  // ---------- guided tour ----------
  // Steps point at a tab button or a card. The overlay lives outside #app, so re-rendering does not remove it.
  const TOUR = [
    { tab: null, title: 'Welcome to AI Switchboard', body: 'It sends your coding questions to the AI you choose, and moves on to your next account when one runs out. This tour takes about a minute. Press Esc to leave at any time.' },
    { tab: 'accounts', target: '[data-tab="accounts"]', title: 'Accounts: where answers come from', body: 'Connect an AI in one of three ways: an API key (most stable), a website you are logged into in Chrome, or Codex sign-ins. You can add up to 100 accounts per provider. When one hits a limit it rests until it resets, and the next takes over.' },
    { tab: 'accounts', target: '#addProv', closest: '.card', title: 'Add an account', body: 'Pick a provider, paste your key and press Save key. Ollama and your own servers need no key. Then press Test on the account to check that it works.' },
    { tab: 'accounts', target: '[data-act="epAdd"]', closest: '.card', title: 'Ollama, LM Studio, company gateways', body: 'Add any OpenAI-compatible, Anthropic-compatible or Ollama server as an endpoint. Endpoints are saved on this computer only and are never exported.' },
    { tab: 'ask', target: '[data-tab="ask"]', title: 'Ask: your daily workspace', body: 'Type a question and attach the selection, the current file, open files or @path files. Code changes arrive as cards: preview the diff, then apply. Edits go through the editor undo (Ctrl+Z). Under each answer, the routing log shows which account answered and why others were skipped.' },
    { tab: 'routing', target: '[data-tab="routing"]', title: 'Routing: who goes first', body: 'For each kind of task (code, fix, refactor, review, explain, test, docs, chat) choose which provider is tried first and the order after that.' },
    { tab: 'skills', target: '[data-tab="skills"]', title: 'Skills and modes', body: 'Skills are short written guidelines the AI follows, such as a debugging method. Modes (Debugging, Production, Review…) bring the right skills for the job. You can download skills from GitHub, write your own, and switch each one on or off. They are only text and never run anything.' },
    { tab: 'browser', target: '[data-tab="browser"]', title: 'Browser control', body: 'Let the AI work in your browser: open pages, read them, click and type, then report back. You choose how careful it is, which websites it may use, and you can stop it any moment. It never touches bank, payment, sign-in or password pages. Nothing works until you allow websites in Chrome.' },
    { tab: 'auto', target: '[data-tab="auto"]', title: 'Automation (all opt-in)', body: 'Auto-apply small clean edits, run your own check command after edits, ask a second opinion or compare two providers, smart routing, quiet hours, git helpers, alerts and prompt templates. Nothing here is on until you turn it on.' },
    { tab: 'codex', target: '[data-tab="codex"]', title: 'Codex accounts', body: 'Sign in several Codex accounts, each in its own private folder. When one reaches its limit the next takes over, and you can see when each one comes back.' },
    { tab: 'privacy', target: '[data-tab="privacy"]', title: 'Privacy', body: 'Secrets are replaced by placeholders before anything leaves your computer, and put back in the answer. Try it with your own text. The audit log shows what was sent and where, never the content. Proxy and certificate settings for company networks are here too.' },
    { tab: 'usage', target: '[data-tab="usage"]', title: 'Usage', body: 'Requests, tokens, failures and limit hits for each account, plus your history. Use it to see which accounts you rely on.' },
    { tab: 'settings', target: '[data-tab="settings"]', title: 'Settings', body: 'Connect the Chrome extension for website logins, let Cline, Roo Code, Continue or Aider use the local API, set limits, export your settings (never keys or logins) and copy diagnostics for support.' },
    { tab: 'accounts', title: 'You are ready', body: 'Start in Accounts: add one API key, or Ollama, and press Test. Then ask your first question. You can open this tour again from Settings, or with the command “AI Switchboard: Take the tour”.' },
  ];
  let tour = null; let tourAutoTried = false;
  function tourEl() { return document.getElementById('tour'); }
  function startTour() {
    if (tour) return; tour = { i: 0, prev: UI.tab };
    const d = document.createElement('div'); d.id = 'tour'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'tourT');
    d.innerHTML = '<div id="tourHole"></div><div id="tourCard"><div class="tour-step" id="tourN"></div><h3 id="tourT"></h3><p id="tourB" aria-live="polite"></p><div class="tour-dots" id="tourDots"></div><div class="tour-btns"><button class="btn sec" id="tourSkip">Skip</button><span class="grow"></span><button class="btn sec" id="tourBack">Back</button><button class="btn" id="tourNext">Next</button></div></div>';
    document.body.appendChild(d); tourGo(0);
  }
  function tourGo(i) {
    tour.i = Math.max(0, Math.min(TOUR.length - 1, i)); const s = TOUR[tour.i];
    if (s.tab && UI.tab !== s.tab) { UI.tab = s.tab; render(); }
    $('#tourN').textContent = 'Step ' + (tour.i + 1) + ' of ' + TOUR.length; $('#tourT').textContent = s.title; $('#tourB').textContent = s.body;
    $('#tourDots').innerHTML = TOUR.map((_, k) => '<i class="' + (k === tour.i ? 'on' : k < tour.i ? 'done' : '') + '"></i>').join('');
    $('#tourBack').style.visibility = tour.i ? 'visible' : 'hidden'; const last = tour.i === TOUR.length - 1; $('#tourNext').textContent = last ? 'Done' : tour.i === 0 ? 'Start the tour' : 'Next'; $('#tourSkip').style.display = last ? 'none' : '';
    tourPlace(true); $('#tourNext').focus();
  }
  function tourPlace(scroll) {
    const d = tourEl(); if (!d || !tour) return; const s = TOUR[tour.i]; let el = s.target ? document.querySelector(s.target) : null; if (el && s.closest) el = el.closest(s.closest) || el;
    const hole = $('#tourHole'), card = $('#tourCard'); d.classList.toggle('nohole', !el);
    if (!el) { hole.style.display = 'none'; card.className = ''; return; }
    if (scroll && el.scrollIntoView && !el.closest('.top')) el.scrollIntoView({ block: 'center', behavior: 'auto' });
    const vw = window.innerWidth, vh = window.innerHeight; const r = el.getBoundingClientRect(); const pad = 4;
    const x = Math.max(2, r.left - pad), y = Math.max(2, r.top - pad), w = Math.min(vw - 4, r.right + pad) - x, h = Math.min(vh - 4, r.bottom + pad) - y;
    hole.style.display = 'block'; hole.style.left = x + 'px'; hole.style.top = y + 'px'; hole.style.width = Math.max(8, w) + 'px'; hole.style.height = Math.max(8, h) + 'px';
    card.className = (y + h / 2) > vh * 0.5 ? 'top' : 'bottom';      // keep the explanation away from what it points at
  }
  function endTour(finished) { const d = tourEl(); if (d) d.remove(); const prev = tour && tour.prev; tour = null; send({ t: 'tour.done' }); if (finished) { UI.tab = 'accounts'; } else if (prev) { UI.tab = prev; } render(); }
  document.addEventListener('click', (e) => {
    if (!tour) return; const id = e.target.id;
    if (id === 'tourNext') { tour.i === TOUR.length - 1 ? endTour(true) : tourGo(tour.i + 1); } else if (id === 'tourBack') tourGo(tour.i - 1); else if (id === 'tourSkip') endTour(false);
    e.stopPropagation(); e.preventDefault();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!tour) return;
    if (e.key === 'Escape') { endTour(tour.i === TOUR.length - 1); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'ArrowRight') { if (tour.i < TOUR.length - 1) tourGo(tour.i + 1); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'ArrowLeft') { if (tour.i > 0) tourGo(tour.i - 1); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'Tab') { const b = [...document.querySelectorAll('#tourCard button')].filter((x) => x.offsetParent && x.style.visibility !== 'hidden'); if (!b.length) return; const f = b.indexOf(document.activeElement); const n = e.shiftKey ? (f <= 0 ? b.length - 1 : f - 1) : (f === b.length - 1 ? 0 : f + 1); b[n].focus(); e.preventDefault(); }
    else if (e.key === 'Enter' || e.key === ' ') { if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#tourCard')) return; e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('resize', () => tourPlace(false));

  function render() {
    if (ANSWER) { const sc = document.scrollingElement.scrollTop; $('#app').innerHTML = answerView(); document.scrollingElement.scrollTop = sc; return; }
    if (!S) return;
    const ae = document.activeElement; const focus = ae && ae.id ? { id: ae.id, s: ae.selectionStart, e: ae.selectionEnd } : null; const scroll = document.scrollingElement.scrollTop;
    const main = { ask: tabAsk, accounts: tabAccounts, codex: tabCodex, routing: tabRouting, skills: tabSkills, browser: tabBrowser, auto: tabAuto, privacy: tabPrivacy, usage: tabUsage, settings: tabSettings }[UI.tab]();
    $('#app').innerHTML = topBar() + '<main>' + main + '</main>';
    if (focus) { const el = document.getElementById(focus.id); if (el) { el.focus(); try { el.setSelectionRange(focus.s, focus.e); } catch (e) {} } }
    document.scrollingElement.scrollTop = scroll; tick();
    if (tour) tourPlace(false);
    const onTab = document.querySelector('.tab.on'); if (onTab && onTab.scrollIntoView) { const y = document.scrollingElement.scrollTop; onTab.scrollIntoView({ inline: 'center', block: 'nearest' }); document.scrollingElement.scrollTop = y; }   // with many tabs the active one must stay visible
  }
  const tick = () => document.querySelectorAll('[data-until]').forEach((el) => { const d = +el.dataset.until - Date.now(); el.textContent = d > 0 ? fmtDur(d) : 'now'; });
  setInterval(tick, 1000);
  function toast(kind, text) { const d = document.createElement('div'); d.className = 'toast ' + kind; d.textContent = text; $('#toasts').appendChild(d); setTimeout(() => d.remove(), kind === 'error' ? 7000 : 3500); }

  // ---------- events from the extension ----------
  window.addEventListener('message', (ev) => {
    const m = ev.data; if (!m || !m.t) return;
    if (m.t === 'state') { S = m.state; render(); if (!ANSWER && !S.tourDone && !tourAutoTried && !S.accounts.length) { tourAutoTried = true; setTimeout(startTour, 600); } }
    else if (m.t === 'answerSeed') { if (!ANSWER) return; const t = Object.assign({ status: 'done' }, m.turn); const i = thread.turns.findIndex((x) => x.taskId === t.taskId); if (i >= 0) thread.turns[i] = t; else thread.turns.push(t); if (thread.turns.length > 30) thread.turns.shift(); UI.ansId = t.taskId; persist(); render(); document.scrollingElement.scrollTop = 0; }
    else if (m.t === 'answer.requestOpen') { if (ANSWER) return; const d = thread.turns.filter((x) => x.status === 'done'); const t = d[d.length - 1]; if (t) send({ t: 'answer.open', turn: slimTurn(t) }); else toast('warn', 'No answer yet. Ask something first.'); }
    else if (m.t === 'tourStart') { if (!ANSWER) startTour(); }
    else if (m.t === 'browserSnapshot') { UI.brSnap = { tabId: m.tabId, snap: m.snap }; render(); }
    else if (m.t === 'browserShot') { UI.brShot = { tabId: m.tabId, image: m.image }; render(); }
    else if (m.t === 'browserDone') { UI.brSnap = null; render(); }
    else if (m.t === 'skillsUsed') { const t = turnOf(m.taskId); if (t) { t.skills = { used: m.used || [], dropped: m.dropped || [], mode: m.mode || '' }; render(); } }
    else if (m.t === 'skillView') { UI.skView = { id: m.id, content: m.content, builtin: m.builtin }; render(); }
    else if (m.t === 'skillSaved') { Object.assign(UI, { skName: '', skDesc: '', skText: '', skKinds: [], skEditId: '' }); persist(); render(); if (UI.skOpen) send({ t: 'skill.get', id: UI.skOpen }); }
    else if (m.t === 'modeSaved') { UI.mdEdit = null; ['mdName', 'mdDesc', 'mdKind', 'mdInstr', 'mdSkills'].forEach((k) => { UI[k] = null; }); render(); }
    else if (m.t === 'skillCandidates') { UI.skBusy = ''; UI.skCand = m; UI.skPick = []; render(); }
    else if (m.t === 'skillImported') { UI.skBusy = ''; UI.skPick = []; if (UI.skUrl) send({ t: 'skill.discover', url: UI.skUrl }); render(); }
    else if (m.t === 'toast') toast(m.kind, m.text);
    else if (m.t === 'taskStart') { if (ANSWER) return; const turn = { taskId: m.taskId, prompt: m.prompt, ctx: m.ctx, status: 'running', events: [], live: '', step: '', startedAt: Date.now() }; thread.turns.push(turn); UI.draft = ''; persist(); render(); scrollEnd(); }
    else if (m.t === 'event') { const t = turnOf(m.ev.taskId); if (!t) return; const e = m.ev; if (e.type === 'progress') { t.live = e.text || ''; t.step = e.step || t.step; const box = document.getElementById('live-' + t.taskId); if (box) { box.hidden = false; box.textContent = t.live.slice(-2500); box.scrollTop = box.scrollHeight; } return; } if (['start', 'queued', 'attempt', 'fail', 'skip', 'trim', 'dlp', 'warn'].includes(e.type)) { t.events.push(e); t.live = ''; render(); } }
    else if (m.t === 'answer') { const t = turnOf(m.taskId); if (!t) return; Object.assign(t, { status: 'done', text: m.text, explanation: m.explanation, edits: m.edits, rejected: m.rejected, result: m.result, live: '' }); persist(); render(); scrollEnd(); if (!ANSWER && UI.answerRight) send({ t: 'answer.open', turn: slimTurn(t), auto: true }); }
    else if (m.t === 'taskError') { const t = turnOf(m.taskId); if (!t) return; Object.assign(t, { status: 'error', error: m.message, errKind: m.kind, nextReadyAt: m.nextReadyAt, live: '' }); persist(); render(); }
    else if (m.t === 'edits') { const t = turnOf(m.taskId); if (!t) return; const keep = {}; (t.edits || []).forEach((e) => { if (e.applied) keep[e.id] = true; }); t.edits = m.edits.map((e) => Object.assign(e, keep[e.id] ? { applied: true } : {})); persist(); render(); }
    else if (m.t === 'applied') { const t = turnOf(m.taskId); if (!t) return; (t.edits || []).forEach((e) => { if (m.ids.includes(e.id)) e.applied = true; }); persist(); render(); }
    else if (m.t === 'ollamaModels') { UI.ollama = m; render(); }
    else if (m.t === 'dlpPreview') { UI.dlpPrev = m; render(); }
    else if (m.t === 'auditTail') { UI.auditRows = m.rows || []; render(); }
    else if (m.t === 'netTest') { UI.netRes = m; render(); }
    else if (m.t === 'historyEntry') { histEntry = m.entry; render(); }
    else if (m.t === 'taskDrop') { thread.turns = thread.turns.filter((x) => x.taskId !== m.taskId); persist(); render(); }
    else if (m.t === 'autoApplied') { const t = turnOf(m.taskId); if (!t) return; t.auto = { applied: m.ids, held: m.held || [], branch: m.branch || '' }; (t.edits || []).forEach((e) => { if (m.ids.includes(e.id)) e.applied = true; }); persist(); render(); }
    else if (m.t === 'autoHeld') { const t = turnOf(m.taskId); if (!t) return; t.auto = Object.assign({ applied: [] }, t.auto, { held: m.held || [] }); persist(); render(); }
    else if (m.t === 'verifyStart') { const t = turnOf(m.taskId); if (t) { t.verify = Object.assign({}, t.verify, { running: true, command: m.command, result: null }); render(); } }
    else if (m.t === 'verifyDone') { lastCheck = m.result; const t = turnOf(m.taskId); if (t) { t.verify = Object.assign({}, t.verify, { running: false, result: m.result }); persist(); } render(); }
    else if (m.t === 'verifyRetry') { const t = turnOf(m.taskId); if (t) { t.verify = Object.assign({}, t.verify, { retry: { round: m.round, max: m.max } }); render(); } }
    else if (m.t === 'verifyGaveUp') { const t = turnOf(m.taskId); if (t) { t.verify = Object.assign({}, t.verify, { gaveUp: m.reason || (m.auto ? 'The automatic fix attempts ran out. Look at the output and the fix proposals above.' : '') }); persist(); render(); } }
    else if (m.t === 'gitReady') { const t = turnOf(m.taskId); if (t) { t.git = { files: m.files, branch: m.branch }; persist(); render(); } }
    else if (m.t === 'commitDraft') { const t = turnOf(m.taskId); if (t) { t.git = Object.assign({}, t.git, { message: m.message, note: m.note || '', files: m.files || (t.git && t.git.files) }); persist(); render(); } }
    else if (m.t === 'committed') { const t = turnOf(m.taskId); if (t) { t.git = Object.assign({}, t.git, { hash: m.hash }); persist(); render(); } }
    else if (m.t === 'plan') { plans[m.plan.id] = Object.assign(m.plan, { reason: m.reason || '' }); render(); }
    else if (m.t === 'draftSet') { UI.draft = m.text; if (m.kind && m.kind !== 'auto') UI.kind = m.kind; UI.tab = 'ask'; persist(); render(); if (m.missing && m.missing.length) toast('warn', 'Nothing available for: ' + m.missing.join(', ') + '. Select code or open a file first.'); const p = document.getElementById('prompt'); if (p) p.focus(); }
    else if (m.t === 'index') { if (S) { S.index = Object.assign({}, S.index, m.info); if (UI.tab === 'auto') render(); } }

  });
  const scrollEnd = () => setTimeout(() => { const el = document.querySelector('.turn:last-of-type'); if (el) el.scrollIntoView({ block: 'nearest' }); }, 30);

  // ---------- user actions ----------
  function doSend(override) {
    const prompt = (override || UI.draft || '').trim(); if (!prompt) return toast('warn', 'Type a task first.');
    const history = []; thread.turns.filter((t) => t.status === 'done').slice(-3).forEach((t) => { history.push({ role: 'user', content: t.prompt }, { role: 'assistant', content: (t.text || '').slice(0, 12000) }); });
    send({ t: 'run', workMode: UI.workMode || '', mode: UI.mode || (S.automation && S.automation.mode) || 'single', prompt, kind: UI.kind, provider: UI.prov, via: UI.via, includeOpen: UI.openFiles, useSelection: UI.useSel, history, threadId: thread.id });
  }
  const A = {
    send: () => doSend(), cancel: () => thread.turns.filter((t) => t.status === 'running').forEach((t) => send({ t: 'cancel', taskId: t.taskId })),
    newThread: () => { thread = { id: 't' + Date.now(), turns: [] }; persist(); render(); },
    retry: (d) => { const t = turnOf(d.id); if (t) { thread.turns = thread.turns.filter((x) => x !== t); doSend(t.prompt); } },
    copyText: (d) => send({ t: 'copy', text: d.text }), insertText: (d) => send({ t: 'insert', text: d.text }),
    preview: (d) => send({ t: 'edits.preview', taskId: d.id, id: d.eid }), applyOne: (d) => send({ t: 'edits.apply', taskId: d.id, ids: [d.eid] }),
    applyAll: (d) => { const t = turnOf(d.id); send({ t: 'edits.apply', taskId: d.id, ids: (t.edits || []).filter((e) => (e.status === 'ok' || e.status === 'partial') && !e.applied).map((e) => e.id) }); }, recheck: (d) => send({ t: 'edits.recheck', taskId: d.id }),
    openUrl: (d) => send({ t: 'openUrl', url: d.url }),
    addKey: () => { send({ t: 'acct.addKey', provider: UI.addProv, label: UI.addLabel, key: UI.addKey, model: UI.addModel, baseUrl: UI.addBase }); UI.addKey = ''; UI.addLabel = ''; persist(); },
    addKeys: () => { send({ t: 'acct.addKeys', provider: UI.addProv, text: UI.bulk }); UI.bulk = ''; persist(); },
    webProbe: () => send({ t: 'web.cmd', cmd: 'site_probe', args: { provider: UI.addProv } }), diagCopy: () => send({ t: 'diag.copy' }),
    webPrepare: () => send({ t: 'web.cmd', cmd: 'login_prepare', args: { provider: UI.addProv } }), webSave: () => { const g = UI.addProv === 'gemini'; const m = String(UI.webLabel || '').match(/^\s*(\d)\s*(?:[:,-]\s*(.*))?$/); send({ t: 'web.cmd', cmd: 'session_save', args: g ? { provider: 'gemini', index: m ? +m[1] : 0, label: (m && m[2]) || '' } : { provider: UI.addProv, label: UI.webLabel } }); UI.webLabel = ''; persist(); },
    webVerify: (d) => { const a = S.accounts.find((x) => x.id === d.id); if (a) send({ t: 'web.cmd', cmd: 'session_verify', args: { sid: a.sid || '', provider: a.provider } }); },
    more: () => { UI.acctShow += 40; render(); }, test: (d) => send({ t: 'acct.test', id: d.id }), edit: (d) => { UI.editing = UI.editing === d.id ? '' : d.id; render(); },
    unexpire: (d) => send({ t: 'acct.unexpire', id: d.id }), remove: (d) => { const a = S.accounts.find((x) => x.id === d.id); send({ t: 'acct.remove', id: d.id }); UI.editing = ''; if (a && a.kind === 'web') send({ t: 'web.cmd', cmd: 'session_remove', args: { sid: a.sid } }); },
    saveEdit: (d) => { const row = document.querySelector('[data-acct="' + d.id + '"]'); const g = (f) => { const el = row.querySelector('[data-f="' + f + '"]'); return el ? el.value : undefined; }; const patch = { label: g('label'), model: g('model'), priority: g('priority'), dailyCap: g('dailyCap'), note: g('note') }; if (g('baseUrl') !== undefined) patch.baseUrl = g('baseUrl'); if (g('ctx') !== undefined) patch.ctx = g('ctx'); send({ t: 'acct.update', id: d.id, patch }); const nk = g('newKey'); if (nk) send({ t: 'acct.setKey', id: d.id, key: nk }); UI.editing = ''; },
    bulk: (d) => send({ t: 'acct.bulk', op: d.op, provider: UI.acctProv }),
    cxDetect: () => send({ t: 'codex.detect' }), cxLogin: () => { send({ t: 'codex.login', label: UI.cxLabel || '' }); UI.cxLabel = ''; persist(); }, cxDevice: () => { send({ t: 'codex.login', label: UI.cxLabel || '', device: true }); UI.cxLabel = ''; persist(); },
    cxCancel: () => send({ t: 'codex.cancel' }), cxRelogin: (d) => send({ t: 'codex.relogin', id: d.id }), cxCopy: (d) => send({ t: 'codex.copy', index: +d.i }), cxMore: () => { UI.cxShow = (UI.cxShow || 40) + 40; render(); },
    cxBulk: (d) => { if (d.op === 'removeExpired' || d.op === 'clearLimits' || d.op === 'enableAll' || d.op === 'disableAll') send({ t: 'acct.bulk', op: d.op, provider: 'codex' }); },
    routeReset: () => send({ t: 'route.reset' }), routeMove: (d) => { const k = d.kind, i = +d.i, dd = +d.d; const o = S.routes[k].slice(); const j = i + dd; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; S.routes[k] = o; render(); send({ t: 'route.set', kind: k, order: o }); },
    histOpen: (d) => send({ t: 'history.get', id: d.id }), histClose: () => { histEntry = null; render(); }, histClear: () => { send({ t: 'history.clear' }); histEntry = null; }, histDel: (d) => { send({ t: 'history.delete', id: d.id }); histEntry = null; }, histRerun: (d) => { if (histEntry) { UI.tab = 'ask'; render(); doSend(histEntry.prompt); } },
    apiToggle: (d, el) => send({ t: 'api.enable', value: !!(el && el.checked) }), apiCopyKey: () => send({ t: 'api.copyKey' }), apiRegen: () => send({ t: 'api.regen' }), apiSnip: (d) => send({ t: 'api.copySnippet', tool: d.tool }),
    capAll: () => { const el = document.getElementById('capAll'); const v = el ? Math.max(0, parseInt(el.value, 10) || 0) : 0; send({ t: 'acct.bulk', op: 'setCap', value: v, provider: UI.acctProv }); },
    verifyFix: (d) => send({ t: 'verify.fix', taskId: d.id }), planNext: (d) => send({ t: 'plan.next', planId: d.id }), planStop: (d) => send({ t: 'plan.stop', planId: d.id }), planClose: (d) => { if (plans[d.id]) plans[d.id].dismissed = true; render(); },
    gitDraft: (d) => send({ t: 'git.draft', taskId: d.id, files: ((turnOf(d.id) || {}).git || {}).files || [] }), gitRefresh: () => send({ t: 'git.refresh' }),
    gitCommit: (d) => { const t = turnOf(d.id); const el = document.getElementById('cm-' + d.id); if (t && t.git) send({ t: 'git.commit', taskId: d.id, files: t.git.files, message: el ? el.value : t.git.message }); },
    vSave: () => send({ t: 'auto.set', patch: { verify: { command: UI.vcmd != null ? UI.vcmd : S.automation.verify.command } } }), vConfirm: () => { send({ t: 'auto.set', patch: { verify: { command: UI.vcmd != null ? UI.vcmd : S.automation.verify.command } } }); send({ t: 'auto.confirmVerify' }); UI.vcmd = null; }, vTest: () => send({ t: 'auto.testVerify' }),
    qwAdd: () => { const w = { from: UI.qwFrom || '22:00', to: UI.qwTo || '07:00', days: UI.qwDays || [0, 1, 2, 3, 4, 5, 6], providers: UI.qwProv ? [UI.qwProv] : [], kinds: UI.qwKind ? [UI.qwKind] : [] }; send({ t: 'auto.set', patch: { quiet: { enabled: true, windows: S.automation.quiet.windows.concat([w]) } } }); },
    qwDel: (d) => send({ t: 'auto.set', patch: { quiet: { windows: S.automation.quiet.windows.filter((_, i) => i !== +d.i) } } }),
    ixRebuild: () => send({ t: 'index.rebuild' }), tmplUse: (d) => send({ t: 'tmpl.use', id: d.id }), tmplDel: (d) => send({ t: 'tmpl.delete', id: d.id }),
    tmplSave: () => { if (!String(UI.tpName || '').trim() || !String(UI.tpText || '').trim()) return toast('warn', 'Give the template a name and some text.'); send({ t: 'tmpl.save', template: { name: UI.tpName, prompt: UI.tpText, kind: UI.tpKind || 'auto' } }); UI.tpName = ''; UI.tpText = ''; persist(); },
    dlpAdd: () => { const name = String(UI.cpName || '').trim(); const raw = String(UI.cpPat || '').trim(); if (!name || !raw) return toast('warn', 'Give it a label and the word, link or pattern.'); const pattern = UI.cpRegex ? raw : raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); send({ t: 'dlp.set', patch: { custom: PV().dlp.custom.concat([{ name, pattern, ignoreCase: !UI.cpRegex }]) } }); UI.cpName = ''; UI.cpPat = ''; persist(); },
    dlpDel: (d) => send({ t: 'dlp.set', patch: { custom: PV().dlp.custom.filter((_, i) => i !== +d.i) } }),
    dlpTest: () => { UI.dlpPrev = null; send({ t: 'dlp.test', text: document.getElementById('dlpText') ? document.getElementById('dlpText').value : UI.dlpText }); },
    auditShow: () => send({ t: 'audit.open', n: 60 }), auditClear: () => { UI.auditRows = null; send({ t: 'audit.clear' }); },
    netSave: () => send({ t: 'net.set', patch: { proxy: UI.netProxy != null ? UI.netProxy : PV().network.proxy || '', noProxy: UI.netNo != null ? UI.netNo : PV().network.noProxy || '', caFile: UI.netCa != null ? UI.netCa : PV().network.caFile || '' } }),
    netTest: () => { UI.netRes = null; send({ t: 'net.test', url: UI.netUrl }); },
    epAdd: () => { const def = { name: UI.epName, baseUrl: UI.epUrl, style: UI.epStyle || 'openai', models: UI.epModels || '', ctx: UI.epCtx || '', auth: { type: UI.epAuth || 'bearer', name: UI.epHdrName || '' } }; send({ t: 'custom.add', def }); ['epName', 'epUrl', 'epModels', 'epCtx', 'epHdrName'].forEach((k) => { UI[k] = ''; }); persist(); },
    epDel: (d) => { if (confirm('Remove this endpoint and its accounts?')) send({ t: 'custom.remove', id: d.id }); },
    ollamaDetect: () => send({ t: 'ollama.detect', provider: UI.addProv, baseUrl: UI.addBase }),
    tour: () => startTour(),
    skToggle: () => {},
    avOpen: (d) => { const t = turnOf(d.id); if (t) send({ t: 'answer.open', turn: slimTurn(t) }); },
    avCopy: (d, el) => copyTo(AVB[+d.i].code, el), avInsert: (d) => send({ t: 'insert', text: AVB[+d.i].code }), avReplace: (d) => send({ t: 'code.replace', text: AVB[+d.i].code }),
    avNew: (d) => send({ t: 'code.newfile', text: AVB[+d.i].code, lang: AVB[+d.i].lang }), avSaveCode: (d) => send({ t: 'code.save', text: AVB[+d.i].code, name: 'snippet.' + (EXT[String(AVB[+d.i].lang).toLowerCase()] || 'txt') }),
    avCopyAll: (d, el) => { const t = avTurn(); if (t) copyTo(t.text, el); }, avCopyCode: (d, el) => copyTo(AVB.map((b) => b.code).join('\n\n'), el),
    avSaveMd: () => { const t = avTurn(); if (t) send({ t: 'code.save', text: t.text, name: 'answer.md' }); },
    avWrap: () => { UI.avWrap = UI.avWrap === false; persist(); render(); }, avFs: (d) => { UI.avFs = Math.max(10, Math.min(22, (UI.avFs || 13) + (+d.d))); persist(); render(); },
    brRefresh: () => { UI.brAsked = Date.now(); send({ t: 'browser.refresh' }); },
    brOptions: () => send({ t: 'browser.options' }), brStop: () => send({ t: 'browser.stop' }), brResume: () => send({ t: 'browser.resume' }),
    brMode: (d) => { const mode = d.brm; if (mode === 'free') { UI.brFreeOpen = true; render(); } else { UI.brFreeOpen = false; send({ t: 'browser.settings', patch: { mode } }); } },
    brFreeOn: () => { send({ t: 'browser.free.on', minutes: +(UI.brFreeMin || 30) }); UI.brFreeOpen = false; }, brFreeOff: () => { send({ t: 'browser.free.off' }); UI.brFreeOpen = false; },
    brAllow: () => { send({ t: 'browser.allow.add', host: UI.brSite }); UI.brSite = ''; persist(); }, brAllowRm: (d) => send({ t: 'browser.allow.remove', host: d.host }),
    brBlock: () => { send({ t: 'browser.block.add', host: UI.brBlockIn }); UI.brBlockIn = ''; persist(); }, brBlockRm: (d) => send({ t: 'browser.block.remove', host: d.host }),
    brRun: () => { const goal = String(UI.brGoal || '').trim(); if (!goal) { toast('warn', 'Write what you want the browser to do.'); return; } send({ t: 'browser.run', goal, startUrl: UI.brStart || '', maxSteps: +(UI.brMax || 0) || undefined }); },
    brOk: (d) => send({ t: 'browser.confirm', id: d.id, ok: true }), brOkSite: (d) => send({ t: 'browser.confirm', id: d.id, ok: true, allowSite: true }), brNo: (d) => send({ t: 'browser.confirm', id: d.id, ok: false }),
    brOpen: () => { send({ t: 'browser.open', url: UI.brUrl }); UI.brUrl = ''; persist(); },
    brAdopt: (d) => send({ t: 'browser.adopt', tabId: +d.id }), brRelease: (d) => send({ t: 'browser.release', tabId: +d.id }), brShow: (d) => send({ t: 'browser.activate', tabId: +d.id }),
    brClose: (d) => { if (confirm('Close this tab?')) send({ t: 'browser.close', tabId: +d.id }); }, brNav: (d) => send({ t: 'browser.nav', tabId: +d.id, action: d.nav }),
    brLook: (d) => { UI.brShot = null; send({ t: 'browser.snapshot', tabId: +d.id }); }, brShot: (d) => { UI.brSnap = null; send({ t: 'browser.screenshot', tabId: +d.id }); }, brSnapClose: () => { UI.brSnap = null; UI.brShot = null; render(); },
    brClick: (d) => { send({ t: 'browser.act', tabId: +d.id, action: 'click', args: { ref: +d.ref } }); setTimeout(() => send({ t: 'browser.snapshot', tabId: +d.id }), 900); },
    brType: (d) => { const i = document.querySelector('[data-brtype="' + d.ref + '"]'); send({ t: 'browser.act', tabId: +d.id, action: 'type', args: { ref: +d.ref, text: i ? i.value : '' } }); setTimeout(() => send({ t: 'browser.snapshot', tabId: +d.id }), 900); },
    skView: (d) => { if (UI.skOpen === d.id) { UI.skOpen = ''; UI.skView = null; render(); } else { UI.skOpen = d.id; UI.skView = null; render(); send({ t: 'skill.get', id: d.id }); } },
    skCopy: (d) => send({ t: 'skill.copy', id: d.id }), skRefresh: (d) => send({ t: 'skill.refresh', id: d.id }),
    skDel: (d) => { if (confirm('Remove this skill?')) { send({ t: 'skill.delete', id: d.id }); if (UI.skOpen === d.id) { UI.skOpen = ''; UI.skView = null; } } },
    skEdit: (d) => { const it = SK().items.find((x) => x.id === d.id); if (!it || !UI.skView || UI.skView.id !== d.id) return; Object.assign(UI, { skEditId: d.id, skName: it.name, skDesc: it.description || '', skText: UI.skView.content, skKinds: it.kinds || [] }); render(); const f = document.getElementById('skName'); if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); } },
    skCancelEdit: () => { Object.assign(UI, { skEditId: '', skName: '', skDesc: '', skText: '', skKinds: [] }); render(); },
    skAdd: () => { if (!String(UI.skName || '').trim()) { toast('error', 'Give the skill a name.'); return; } if (!String(UI.skText || '').trim()) { toast('error', 'Write what the skill should say.'); return; } const kinds = [...document.querySelectorAll('[data-kind-for="new"]:checked')].map((x) => x.value); send({ t: 'skill.save', skill: { id: UI.skEditId || undefined, name: UI.skName, description: UI.skDesc, content: UI.skText, kinds, enabled: false } }); },
    skFile: () => send({ t: 'skill.importFile' }),
    skAll: (d) => { const ids = skFiltered().map((x) => x.id); if (ids.length) send({ t: 'skill.bulk', ids, enabled: d.on === '1' }); },
    skBudgetSave: () => send({ t: 'skill.budget', n: +UI.skBudget }),
    skFind: () => { const u = String(UI.skUrl || '').trim(); if (!u) { toast('warn', 'Paste a GitHub address first.'); return; } UI.skBusy = 'find'; UI.skCand = null; render(); send({ t: 'skill.discover', url: u }); },
    skSuggest: (d) => { UI.skUrl = d.url; persist(); A.skFind(); },
    skPickAll: () => { UI.skPick = ((UI.skCand && UI.skCand.items) || []).filter((i) => !i.already && !i.tooLarge && !((i.size || 0) > SK().limits.maxChars)).map((i) => i.path); render(); },
    skPickNone: () => { UI.skPick = []; render(); },
    skImport: () => { const C = UI.skCand; if (!C || !(UI.skPick || []).length) return; UI.skBusy = 'import'; render(); send({ t: 'skill.import', owner: C.owner, repo: C.repo, ref: C.ref, info: C.info, paths: UI.skPick }); },
    mdNew: () => { UI.mdEdit = {}; ['mdName', 'mdDesc', 'mdKind', 'mdInstr'].forEach((k) => { UI[k] = null; }); UI.mdSkills = []; render(); const f = document.getElementById('mdName'); if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); } },
    mdEdit: (d) => { const m = SK().modes.find((x) => x.id === d.id); if (!m) return; UI.mdEdit = Object.assign({}, m); ['mdName', 'mdDesc', 'mdKind', 'mdInstr'].forEach((k) => { UI[k] = null; }); UI.mdSkills = (m.skills || []).slice(); render(); const f = document.getElementById('mdForm'); if (f) f.scrollIntoView({ block: 'center' }); },
    mdDup: () => { const e = UI.mdEdit; if (!e) return; UI.mdEdit = { name: e.name + ' (copy)', description: e.description, kind: e.kind, instruction: e.instruction, skills: (e.skills || []).slice() }; ['mdName', 'mdDesc', 'mdKind', 'mdInstr'].forEach((k) => { UI[k] = null; }); render(); },
    mdCancel: () => { UI.mdEdit = null; ['mdName', 'mdDesc', 'mdKind', 'mdInstr', 'mdSkills'].forEach((k) => { UI[k] = null; }); render(); },
    mdDel: (d) => { if (confirm('Delete this mode?')) { send({ t: 'mode.delete', id: d.id }); A.mdCancel(); if (UI.workMode === d.id) UI.workMode = ''; } },
    mdSave: () => { const e = UI.mdEdit; if (!e) return; const skills = [...document.querySelectorAll('[data-md-skill]:checked')].map((x) => x.dataset.mdSkill); send({ t: 'mode.save', mode: { id: e.id, name: UI.mdName != null ? UI.mdName : e.name, description: UI.mdDesc != null ? UI.mdDesc : e.description, kind: UI.mdKind != null ? UI.mdKind : e.kind || '', instruction: UI.mdInstr != null ? UI.mdInstr : e.instruction, skills } }); },
    tokCopy: () => send({ t: 'token.copy' }),
 tokRegen: () => send({ t: 'token.regen' }), exportCfg: () => send({ t: 'config.export' }), importCfg: () => send({ t: 'config.import' }),
  };
  document.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]'); if (tab) { UI.tab = tab.dataset.tab; persist(); render(); return; }
    const mode = e.target.closest('[data-mode]'); if (mode && !mode.disabled) { UI.addMode = mode.dataset.mode; render(); return; }
    const as = e.target.closest('[data-autoseg]'); if (as) { send({ t: 'auto.set', patch: setPath(as.dataset.autoseg, as.dataset.v) }); return; }
    const ps = e.target.closest('[data-privseg]'); if (ps) { send({ t: 'dlp.set', patch: { [ps.dataset.privseg]: ps.dataset.v } }); return; }
    const st = e.target.closest('[data-strat]'); if (st) { send({ t: 'setting', key: 'strategy', value: st.dataset.strat }); return; }
    const el = e.target.closest('[data-act]'); if (!el || el.disabled || el.tagName === 'INPUT') return; const fn = A[el.dataset.act]; if (fn) fn(el.dataset, el);
  });
  const setPath = (path, v) => { const o = {}; let c = o; const ks = path.split('.'); ks.forEach((k, i) => { if (i === ks.length - 1) c[k] = v; else c = c[k] = {}; }); return o; };
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.priv) { const k = t.dataset.priv; const v = t.checked; if (k.startsWith('pii.')) send({ t: 'dlp.set', patch: { pii: { [k.slice(4)]: v } } }); else if (k === 'exemptLocal') send({ t: 'dlp.set', patch: { exemptLocal: v } }); else if (k.startsWith('audit.')) send({ t: 'audit.set', [k.slice(6)]: v }); else if (k === 'net.strictSSL') send({ t: 'net.set', patch: { strictSSL: v } }); return; }
    if (t.dataset.auto) { const v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? +t.value : t.value; send({ t: 'auto.set', patch: setPath(t.dataset.auto, v) }); return; }
    if (t.dataset.qwday !== undefined) { const d = +t.dataset.qwday; const cur = new Set(UI.qwDays || [0, 1, 2, 3, 4, 5, 6]); if (t.checked) cur.add(d); else cur.delete(d); UI.qwDays = [...cur].sort(); persist(); return; }
    if (t.dataset.act === 'tmplPick') { if (t.value) send({ t: 'tmpl.use', id: t.value }); t.value = ''; return; } if (t.dataset.act === 'apiToggle') { send({ t: 'api.enable', value: t.checked }); return; } if (t.dataset.act === 'toggle') { send({ t: 'acct.update', id: t.dataset.id, patch: { enabled: t.checked } }); return; }
    if (t.dataset.act === 'avPick') { UI.ansId = t.value; persist(); render(); return; }
    if (t.dataset.act === 'avAuto') { UI.answerRight = t.checked; persist(); return; }
    if (t.dataset.act === 'brMode') { A.brMode(t.dataset); return; }
    if (t.dataset.act === 'brAll') { UI.brAll = t.checked; render(); return; }
    if (t.dataset.act === 'skToggle') { send({ t: 'skill.toggle', id: t.dataset.id, enabled: t.checked }); return; }
    if (t.dataset.pick !== undefined) { const cur = new Set(UI.skPick || []); if (t.checked) cur.add(t.dataset.pick); else cur.delete(t.dataset.pick); UI.skPick = [...cur]; render(); return; }
    if (t.dataset.kindFor) { UI.skKinds = [...document.querySelectorAll('[data-kind-for="new"]:checked')].map((x) => x.value); persist(); return; }
    if (t.dataset.mdSkill) { UI.mdSkills = [...document.querySelectorAll('[data-md-skill]:checked')].map((x) => x.dataset.mdSkill); return; }
    if (t.dataset.set) { const v = t.type === 'checkbox' ? t.checked : +t.value; send({ t: 'setting', key: t.dataset.set, value: v }); return; }
    if (t.dataset.bind) { UI[t.dataset.bind] = t.type === 'checkbox' ? t.checked : t.value; persist(); if (['addProv', 'acctProv', 'histFilter', 'epAuth', 'epStyle', 'skFilter', 'workMode', 'brFreeMin'].includes(t.dataset.bind)) { UI.acctShow = 40; render(); } }
  });
  document.addEventListener('input', (e) => { const t = e.target; if (t.dataset && t.dataset.bind && t.type !== 'checkbox' && t.tagName !== 'SELECT') { UI[t.dataset.bind] = t.value; persist(); if (t.dataset.bind === 'acctQ' || t.dataset.bind === 'cxQ' || t.dataset.bind === 'skQ') render(); } });
  document.addEventListener('toggle', (e) => { const d = e.target; if (d && d.tagName === 'DETAILS' && d.dataset.k) { UI.open[d.dataset.k] = d.open; persist(); } }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'prompt') { e.preventDefault(); doSend(); } });
  if (ANSWER) { render(); send({ t: 'refresh' }); send({ t: 'answerReady' }); } else send({ t: 'init' });
})();
