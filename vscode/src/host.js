'use strict';
// All extension logic lives here and receives the `vscode` module as a parameter, so it can be tested with a fake.
const crypto = require('crypto');
const { Store } = require('./store'); const { AccountPool } = require('./pool'); const { Router } = require('./router'); const { Engine } = require('./engine'); const { Bridge } = require('./bridge');
const { PROVIDERS, TASK_KINDS, isCustom } = require('./providers/catalog'); const { parseAnswer, resolveEdits, DEFAULT_EXCLUDES } = require('./apply'); const { buildContext } = require('./context');
const { redact, fmtDur, uid, stripToolbarNoise } = require('./util');
const { OpenAIServer, PREFIX: API_PREFIX, modelList } = require('./openai');
const { createPrivacy } = require('./privacy'); const { createBrowserHost } = require('./browser/host');
const { createSkillsHost } = require('./skills-host'); const { Skills, parseSkillText, discover: ghDiscover, fetchSkillFile, hash: skillHash, MAX_IMPORT_AT_ONCE } = require('./skills'); const { classify } = require('./router'); const { CodexManager } = require('./codex'); const { createFeatures } = require('./features'); const automationCfg = require('./automation');
const path = require('path'); const os = require('os');
const VERSION = '1.2.0';

function createHost(vscode, ctx, opts = {}) {
  const cfg = () => vscode.workspace.getConfiguration('switchboard');
  let _auSrc = null, _auVal = null; const getAu = () => { const src = store.get('automation', {}); if (src !== _auSrc) { _auSrc = src; _auVal = automationCfg.sanitize({}, src); } return _auVal; };
  const settings = () => { const c = cfg(); const s = store.get('settings', {}); return { maxAccountsPerProvider: c.get('maxAccountsPerProvider', 100), preferWeb: c.get('preferWeb', true), strategy: s.strategy || 'sticky', timeoutSec: c.get('timeoutSec', 240), maxConcurrentTasks: c.get('maxConcurrentTasks', 3), historyEnabled: c.get('history.enabled', true), historyMax: c.get('history.max', 200), contextBudget: c.get('contextBudgetChars', 60000), excludes: c.get('excludeGlobs', DEFAULT_EXCLUDES), port: c.get('bridge.port', 47821), automation: getAu(), quiet: getAu().quiet }; };
  const store = new Store({ get: (k, d) => ctx.globalState.get(k, d), set: (k, v) => ctx.globalState.update(k, v) });
  const secrets = { get: (k) => ctx.secrets.get(k), set: (k, v) => ctx.secrets.store(k, v), delete: (k) => ctx.secrets.delete(k) };
  const pool = new AccountPool({ store, secrets, getSettings: settings });
  const router = new Router(store);
  let feats = null; let priv = null; let skills = null; let skillsHost = null; let browserHost = null; let bridge = null, engine = null, views = new Set(), answerOpener = null, token = '', oai = null, apiKey = '', apiError = '';
  const tasks = new Map();            // taskId -> { answer, edits(resolved), prompt, kind }
  const lastAnswers = [];             // newest first, for "apply last"
  const proposed = new Map();         // uri string -> content for diff views
  let pushTimer = null;

  const pickEditor = () => vscode.window.activeTextEditor || (vscode.window.visibleTextEditors || []).find((e) => e && e.document && e.document.uri && e.document.uri.scheme !== 'output') || null;
  const LANG = { js: 'javascript', javascript: 'javascript', ts: 'typescript', typescript: 'typescript', py: 'python', python: 'python', sh: 'shellscript', bash: 'shellscript', shell: 'shellscript', zsh: 'shellscript', json: 'json', md: 'markdown', markdown: 'markdown', html: 'html', css: 'css', php: 'php', java: 'java', c: 'c', cpp: 'cpp', 'c++': 'cpp', cs: 'csharp', csharp: 'csharp', go: 'go', rs: 'rust', rust: 'rust', rb: 'ruby', ruby: 'ruby', sql: 'sql', yaml: 'yaml', yml: 'yaml', xml: 'xml', kt: 'kotlin', kotlin: 'kotlin', swift: 'swift', dart: 'dart', jsx: 'javascriptreact', tsx: 'typescriptreact', ps1: 'powershell', powershell: 'powershell' };
  const langId = (l) => LANG[String(l).toLowerCase()] || String(l).toLowerCase();
  const post = (msg) => { for (const v of views) { try { v.webview.postMessage(msg); } catch (e) {} } };
  const toast = (kind, text) => post({ t: 'toast', kind, text });
  const diagLog = [];                 // last events for the support report (already redacted)
  const dlog = (level, msg) => { diagLog.push({ at: Date.now(), level, msg: redact(msg).slice(0, 300) }); if (diagLog.length > 200) diagLog.splice(0, diagLog.length - 200); };
  let statusItem = null;
  const pushState = () => { clearTimeout(pushTimer); pushTimer = setTimeout(() => { post({ t: 'state', state: fullState() }); updateStatusBar(); }, 120); };

  function workspaceRoot() { const ed = vscode.window.activeTextEditor; const f = ed && vscode.workspace.getWorkspaceFolder(ed.document.uri); return (f || (vscode.workspace.workspaceFolders || [])[0] || {}).uri || null; }
  const rel = (uri) => vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
  async function readFile(path) { const root = workspaceRoot(); if (!root) return null; try { const b = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, path)); return Buffer.from(b).toString('utf8'); } catch (e) { return null; } }
  function editorInfo() {
    const ed = vscode.window.activeTextEditor; if (!ed || ed.document.uri.scheme !== 'file') return null;
    const sel = ed.selection && !ed.selection.isEmpty ? ed.document.getText(ed.selection) : '';
    return { path: rel(ed.document.uri), lines: ed.document.lineCount, selChars: sel.length, selStart: ed.selection ? ed.selection.start.line + 1 : 1 };
  }
  async function contextAdapter(extra) {
    const ed = vscode.window.activeTextEditor; const open = [];
    try { for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) { const u = t.input && t.input.uri; if (u && u.scheme === 'file') open.push(rel(u)); } } catch (e) {}
    const info = ed && ed.document.uri.scheme === 'file' ? ed : null;
    return {
      read: readFile, attached: (extra && extra.attached) || [],
      resolve: async (name) => { try { const r = await vscode.workspace.findFiles('**/' + name, '**/node_modules/**', 3); return r.length ? rel(r[0]) : null; } catch (e) { return null; } },
      active: info ? { path: rel(info.document.uri), text: info.document.getText() } : null,
      selection: info && info.selection && !info.selection.isEmpty && (!extra || extra.useSelection !== false) ? { path: rel(info.document.uri), startLine: info.selection.start.line + 1, text: info.document.getText(info.selection) } : null,
      openFiles: open,
    };
  }

  function fullState() {
    const s = settings(); const now = Date.now();
    const accounts = pool.list().map((a) => pool.publicView(a, now));
    const prov = {}; for (const id of Object.keys(PROVIDERS)) { const p = PROVIDERS[id]; prov[id] = { id, name: p.name, color: p.color, models: p.api ? p.api.models : [], defaultModel: p.api ? p.api.default : '', keyHint: p.api ? p.api.keyHint : '', keyUrl: p.api ? p.api.keyUrl : '', web: !!p.web, cli: !!p.cli, tags: p.tags, custom: isCustom(id), keyless: !!(p.api && p.api.keyless), style: p.api ? p.api.style : '', ctx: p.api ? (p.api.ctx || 0) : 0, local: !!(p.tags && p.tags.includes && p.tags.includes('local')), summary: pool.summary(id, now) }; }
    const b = bridge ? bridge.status() : { connected: false };
    return Object.assign({ api: apiState(), codex: codexState(), version: VERSION, now, providers: prov, kinds: TASK_KINDS, accounts, routes: router.routes(), settings: { strategy: s.strategy, preferWeb: s.preferWeb, timeoutSec: s.timeoutSec, maxConcurrentTasks: s.maxConcurrentTasks, historyEnabled: s.historyEnabled, historyMax: s.historyMax, contextBudget: s.contextBudget, maxAccountsPerProvider: s.maxAccountsPerProvider, port: s.port }, bridge: { connected: b.connected, port: bridge ? bridge.port : 0, client: b.client, sessions: b.sessions, running: b.running, tokenMask: token ? token.slice(0, 4) + '…' + token.slice(-4) : '' }, editor: editorInfo(), workspace: workspaceRoot() ? rel(workspaceRoot()) || vscode.workspace.name || '' : '', trusted: vscode.workspace.isTrusted !== false, history: (store.get('history', []) || []).slice(0, 60).map((h) => ({ id: h.id, at: h.at, ok: h.ok, prompt: String(h.prompt).slice(0, 160), kind: h.kind, provider: h.provider, label: h.label, via: h.via, ms: h.ms, usage: h.usage, error: h.error })), running: [...engine.running.keys()], privacy: priv ? priv.state() : null, tourDone: !!store.get('tourDone', false), skills: skills ? skills.state() : null, browser: browserHost ? browserHost.state() : null }, feats ? feats.state() : {});
  }

  // ---- Codex CLI pool ----
  let codex = null, codexInfo = null, loginAbort = null; const wasLimited = new Set();
  const codexMax = () => settings().maxAccountsPerProvider;
  function codexState() {
    const now = Date.now(); const order = pool.candidates('codex').map((a) => a.id);
    return { installed: !!(codexInfo && codexInfo.installed), checked: !!codexInfo, version: codexInfo ? codexInfo.version : '', bin: codexInfo ? codexInfo.bin : '', error: codexInfo ? codexInfo.error : '',
      guide: codex ? codex.guide() : null, login: codex ? codex.loginState() : { active: false }, order, max: codexMax(), now };
  }
  async function refreshCodex(force) {
    if (!codex) return null;
    codexInfo = await codex.detect(!!force);
    for (const a of pool.list({ provider: 'codex', kind: 'cli' })) if (!codex.hasAuth(a.id) && !a.expired) pool.expire(a.id, 'no saved Codex login in this account folder');
    pushState(); return codexInfo;
  }
  function watchCodexLimits() {      // log when a limited Codex login becomes usable again
    const now = Date.now();
    for (const a of pool.list({ provider: 'codex' })) {
      const lim = pool.status(a, now) === 'limited';
      if (lim) wasLimited.add(a.id); else if (wasLimited.delete(a.id)) dlog('info', 'Codex login ' + (a.identity || a.label) + ' is available again');
    }
  }
  const urlAllowed = (u) => { try { const x = new URL(u); if (x.protocol !== 'https:') return false; return /(^|\.)(openai\.com|chatgpt\.com)$/.test(x.hostname); } catch (_) { return false; } };
  async function codexLogin({ label, device, reloginId }) {
    if (!codex) throw new Error('Codex support is not available');
    if (codex.login.active) throw new Error('Another Codex login is already open. Finish or cancel it first.');
    if (!reloginId && pool.count('codex') >= codexMax()) throw new Error('Limit of ' + codexMax() + ' Codex accounts reached');
    const id = reloginId || uid('acc'); const old = reloginId ? pool.get(reloginId) : null; if (reloginId && !old) throw new Error('Account not found');
    loginAbort = new AbortController(); toast('info', 'Opening the Codex login…');
    try {
      const a = await codex.startLogin(id, { device: !!device, signal: loginAbort.signal });
      const key = (a.email || 'apikey') + '|' + (a.accountId || '');
      const dup = pool.list({ provider: 'codex', kind: 'cli' }).find((x) => x.id !== id && x.loginKey === key);
      if (dup) { if (!reloginId) codex.removeHome(id); throw new Error('That login is already saved as "' + dup.label + '".'); }
      if (old) {
        if (old.loginKey && old.loginKey !== key && !(a.email === old.identity)) { throw new Error('You signed in as ' + (a.email || 'another account') + ', but this entry is ' + old.identity + '. Sign in as ' + old.identity + ' or remove this entry.'); }
        old.plan = a.plan; old.loginKey = key; pool.unexpire(id); toast('ok', 'Signed in again as ' + (a.email || old.label));
      } else {
        const acc = await pool.add({ id, provider: 'codex', kind: 'cli', label: String(label || '').trim() || a.email || ('Codex ' + (pool.count('codex') + 1)), identity: a.email || '(API key)', plan: a.plan });
        acc.loginKey = key; pool._save(); toast('ok', 'Added ' + acc.label + (a.plan ? ' (' + a.plan + ')' : ''));
      }
      dlog('info', 'Codex login saved for ' + (a.email || 'an account'));
    } catch (e) {
      if (!reloginId && !pool.get(id)) { try { codex.removeHome(id); } catch (_) { /* nothing saved */ } }
      dlog('warn', 'Codex login failed: ' + e.message); throw e;
    } finally { loginAbort = null; pushState(); }
  }

  // ---- status bar and support report ----
  function readyCount() { const now = Date.now(); return pool.list().map((a) => pool.publicView(a, now)).filter((a) => a.status === 'ready').length; }
  function updateStatusBar() {
    if (!statusItem) return;
    const n = readyCount(), b = bridge ? bridge.status() : { connected: false }, webAccts = pool.list().filter((a) => a.kind === 'web').length;
    statusItem.text = '$(plug) Switchboard ' + n + (webAccts && !b.connected ? ' $(warning)' : '');
    statusItem.tooltip = n + ' account' + (n === 1 ? '' : 's') + ' ready' + (webAccts ? '\nBrowser: ' + (b.connected ? 'connected' : 'NOT connected (web accounts cannot run)') : '') + (oai && oai.status().running ? '\nLocal API: on port ' + oai.status().port : '') + '\nClick to open';
    if (statusItem.backgroundColor !== undefined || vscode.ThemeColor) statusItem.backgroundColor = n === 0 && vscode.ThemeColor ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    statusItem.show();
  }
  function diagnostics() {
    const now = Date.now(), b = bridge ? bridge.status() : {}, a = apiState();
    return JSON.stringify({
      app: 'ai-switchboard', version: VERSION, at: new Date(now).toISOString(), vscode: vscode.version || '', platform: process.platform, node: process.version,
      bridge: { port: b.port || null, connected: !!b.connected, lastPollAgoSec: b.lastPollAt ? Math.round((now - b.lastPollAt) / 1000) : null, browser: b.client ? { name: b.client.name, version: b.client.version } : null, queued: b.queued || 0, running: b.running || 0 },
      codex: { installed: !!(codexInfo && codexInfo.installed), version: codexInfo ? codexInfo.version : '', error: codexInfo ? codexInfo.error : '', accounts: pool.list({ provider: 'codex' }).map((x) => pool.publicView(x, now)).map((x) => ({ status: x.status, plan: x.plan, limitHitAt: x.limitHitAt ? new Date(x.limitHitAt).toISOString() : '', resetAt: x.blockedUntil > now ? new Date(x.blockedUntil).toISOString() : '', reason: x.blockReason || '' })) },
      localApi: { enabled: !!a.enabled, running: !!a.running, port: a.port, error: a.error || '' },
      accounts: pool.list().map((x) => pool.publicView(x, now)).map((x) => ({ provider: x.provider, kind: x.kind, status: x.status, enabled: x.enabled, uses: x.stats.uses, ok: x.stats.ok, fail: x.stats.fail, limits: x.stats.limits, reason: x.blockReason || '' })),
      browserLogins: (b.sessions || []).map((x) => ({ provider: x.provider, state: x.state, note: x.note || '' })),
      routes: router.routes(), log: diagLog.slice(-80).map((e) => new Date(e.at).toISOString().slice(11, 19) + ' ' + e.level + ' ' + e.msg),
    }, null, 2);
  }

  // ---- local OpenAI-compatible API (Cline, Roo Code, Continue, Aider ...) ----
  const apiCfg = () => { const s = store.get('settings', {}); return { enabled: !!s.apiEnabled, port: Math.max(1024, Math.min(65000, +s.apiPort || 47822)) }; };
  const mask = (k) => (k ? k.slice(0, 8) + '…' + k.slice(-4) : '');
  async function ensureApiKey() { if (!apiKey) { apiKey = (await secrets.get('api.key')) || ''; } if (!apiKey) { apiKey = 'sk-sb-' + crypto.randomBytes(24).toString('hex'); await secrets.set('api.key', apiKey); } return apiKey; }
  async function startApi() {
    if (oai && oai.server) return; apiError = ''; await ensureApiKey();
    oai = new OpenAIServer({ engine, getKey: () => apiKey, port: apiCfg().port, version: VERSION });
    try { await oai.start(); } catch (e) { apiError = redact(e.message); oai = null; }
  }
  function stopApi() { if (oai) { oai.stop(); oai = null; } }
  function apiState() {
    const c = apiCfg(); const st = oai ? oai.status() : { running: false, port: c.port, active: 0, requests: 0, errors: 0 };
    const base = 'http://127.0.0.1:' + st.port + '/v1';
    return { enabled: c.enabled, running: st.running, port: st.port, base, keyMask: mask(apiKey), hasKey: !!apiKey, error: apiError, active: st.active, requests: st.requests, errors: st.errors, models: modelList().map((m) => m.id), prefix: API_PREFIX };
  }
  function apiSnippet(tool) {
    const st = apiState(); const k = apiKey || 'YOUR_KEY'; const m = API_PREFIX + 'auto';
    const T = {
      cline: 'Cline / Roo Code -> Settings -> API Provider: "OpenAI Compatible"\n  Base URL: ' + st.base + '\n  API Key:  ' + k + '\n  Model ID: ' + m + '\n  (turn off "Use native tool calling" if your version has that switch; Switchboard does not do native tools)',
      continue: 'name: Switchboard\nversion: 0.0.1\nschema: v1\nmodels:\n  - name: Switchboard\n    provider: openai\n    model: ' + m + '\n    apiBase: ' + st.base + '\n    apiKey: ' + k + '\n    roles: [chat, edit, apply]',
      aider: 'aider --openai-api-base ' + st.base + ' --openai-api-key ' + k + ' --model openai/' + m,
      curl: 'curl ' + st.base + '/chat/completions -H "Authorization: Bearer ' + k + '" -H "Content-Type: application/json" -d \'{"model":"' + m + '","messages":[{"role":"user","content":"Say OK"}]}\'',
    };
    return T[tool] || T.curl;
  }

  // ---- tasks ----
  async function runTask(m, { silent, rethrow } = {}) {
    const s = settings(); const picked = m.attached && m.attached.length >= 8 ? [] : await feats.autoPick(m).catch(() => []); const extra = { attached: (m.attached || []).concat(picked.map((x) => x.path)), useSelection: m.useSelection };
    const adapter = await contextAdapter(extra);
    const c = await buildContext({ prompt: m.prompt, adapter, budget: s.contextBudget, excludes: s.excludes, includeOpen: m.includeOpen !== false && !m.noContext });
    const id = m.taskId || uid('task'); tasks.set(id, { prompt: m.prompt, kind: m.kind, answer: '', edits: null, m: { prompt: m.prompt, planId: m.planId, fixRound: m.fixRound, noAuto: m.noAuto }, planId: m.planId });
    post({ t: 'taskStart', taskId: id, prompt: m.prompt, ctx: { files: c.files.map((f) => ({ path: f.path, chars: f.content.length, truncated: f.truncated })), selection: c.selection ? { path: c.selection.path, lines: c.selection.text.split('\n').length } : null, dropped: c.dropped, picked }, threadId: m.threadId || '', label: m.label || '', parent: m.parent || '', planId: m.planId || '' });
    pushState();
    try {
      const wm = skills.mode(m.workMode); let kind = m.kind && m.kind !== 'auto' ? m.kind : (wm && wm.kind) || 'auto'; const sk = skills.compose({ kind: kind === 'auto' ? classify(c.prompt) : kind, modeId: wm ? wm.id : '' });
      if (sk.text) post({ t: 'skillsUsed', taskId: id, used: sk.used, dropped: sk.dropped, mode: wm ? wm.name : '' });
      const r = await engine.run({ id, prompt: c.prompt, kind, system: sk.text || undefined, context: m.noContext ? null : { files: c.files, selection: c.selection }, provider: m.provider || 'auto', via: m.via || 'any', accountId: m.accountId || undefined, fallback: m.fallback !== false, history: m.history || [], exclude: m.exclude || undefined });
      if (r.via === 'web' && typeof r.text === 'string') r.text = stripToolbarNoise(r.text);
      const rec = tasks.get(id); rec.answer = r.text; rec.result = r; lastAnswers.unshift(id); lastAnswers.length = Math.min(lastAnswers.length, 20);
      const parsed = parseAnswer(r.text, { excludes: s.excludes }); rec.parsed = parsed;
      post({ t: 'answer', taskId: id, text: r.text, explanation: parsed.explanation, edits: parsed.edits.map((e) => ({ id: e.id, path: e.path, type: e.type, blocks: e.blocks ? e.blocks.length : 0 })), rejected: parsed.rejected, result: { provider: r.provider, label: r.label, via: r.via, model: r.model, ms: r.ms, usage: r.usage, kind: r.kind, protected: r.protected || null, trimmed: r.trimmed || '', warning: r.warning || '' } });
      if (parsed.edits.length) { await resolveFor(id); await feats.afterAnswer(id, Object.assign({}, m, { taskId: id })); }
      return r;
    } catch (e) { if (rethrow) { post({ t: 'taskDrop', taskId: id }); throw e; } post({ t: 'taskError', taskId: id, kind: e.kind || 'other', message: redact(e.message), nextReadyAt: e.nextReadyAt || 0 }); if (!silent) {/* error already shown in the panel */} return null; }
    finally { pushState(); }
  }
  async function resolveFor(taskId) {
    const rec = tasks.get(taskId); if (!rec || !rec.parsed) return;
    rec.edits = await resolveEdits(rec.parsed, readFile);
    post({ t: 'edits', taskId, edits: rec.edits.map((r) => ({ id: r.id, path: r.path, exists: r.exists, type: r.type, status: r.status, errors: r.errors, fuzzy: !!r.fuzzy, stats: r.stats })) });
  }
  async function previewEdit(taskId, editId) {
    const rec = tasks.get(taskId); const r = rec && rec.edits && rec.edits.find((x) => x.id === editId); if (!r) return;
    const root = workspaceRoot(); const key = 'switchboard-proposed:/' + r.path; proposed.set(key, r.after);
    const right = vscode.Uri.parse(key); const left = r.exists ? vscode.Uri.joinPath(root, r.path) : vscode.Uri.parse('switchboard-proposed:/__empty__'); if (!r.exists) proposed.set('switchboard-proposed:/__empty__', '');
    await vscode.commands.executeCommand('vscode.diff', left, right, 'Switchboard: ' + r.path + (r.exists ? ' (proposed changes)' : ' (new file)'));
  }
  async function applyEdits(taskId, ids, opts = {}) {
    if (vscode.workspace.isTrusted === false) { toast('error', 'This workspace is not trusted. Trust it to let AI edit files.'); return false; }
    const rec = tasks.get(taskId); if (!rec || !rec.edits) return false; const root = workspaceRoot(); if (!root) { toast('error', 'Open a folder first.'); return false; }
    const pick = rec.edits.filter((r) => (!ids || ids.includes(r.id)) && (r.status === 'ok' || r.status === 'partial'));
    if (!pick.length) { toast('warn', 'Nothing applicable. Fix the errors shown on the cards or edit by hand.'); return false; }
    const created = pick.filter((r) => !r.exists).length; const partial = pick.filter((r) => r.status === 'partial').length;
    if (!opts.auto) { const b = await feats.beforeApply(taskId, rec.m); if (!b.ok) { toast('error', b.error); return false; } }
    if (!opts.auto && (created || partial || pick.length > 3)) {
      const msg = 'Apply changes to ' + pick.length + ' file(s)?' + (created ? ' ' + created + ' new file(s) will be created.' : '') + (partial ? ' ' + partial + ' file(s) will get only the blocks that matched.' : '') + ' You can undo with Ctrl+Z; files are not saved automatically.';
      const ans = await vscode.window.showWarningMessage(msg, { modal: true }, 'Apply'); if (ans !== 'Apply') return false;
    }
    const we = new vscode.WorkspaceEdit();
    for (const r of pick) {
      const uri = vscode.Uri.joinPath(root, r.path);
      if (r.exists) { const doc = await vscode.workspace.openTextDocument(uri); we.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), r.final); }
      else { we.createFile(uri, { ignoreIfExists: false }); we.insert(uri, new vscode.Position(0, 0), r.final); }
    }
    const ok = await vscode.workspace.applyEdit(we);
    if (ok) { for (const r of pick) { r.applied = true; } post({ t: 'applied', taskId, ids: pick.map((r) => r.id) }); toast('ok', 'Applied to ' + pick.length + ' file(s). Review and save, or press Ctrl+Z to undo.'); try { const first = pick[0]; await vscode.window.showTextDocument(vscode.Uri.joinPath(root, first.path), { preview: false }); } catch (e) {} }
    else toast('error', 'VS Code refused the edit. A file may have changed; ask again.');
    if (ok && !opts.auto) feats.onApplied(taskId).catch((e) => dlog('warn', 'after-apply failed: ' + e.message));
    return !!ok;
  }

  // ---- messages from the webview ----
  async function onMessage(m) {
    try {
      switch (m.t) {
        case 'init': case 'refresh': return post({ t: 'state', state: fullState() });
        case 'tour.start': return post({ t: 'tourStart' });
        case 'tour.done': store.set('tourDone', true); return pushState();
        case 'run': return void feats.run(m);
        case 'cancel': engine.cancel(m.taskId); feats.stop(); return;
        case 'cancelAll': engine.cancelAll(); feats.stop(); return;
        case 'edits.preview': return previewEdit(m.taskId, m.id);
        case 'edits.apply': return applyEdits(m.taskId, m.ids);
        case 'edits.recheck': return resolveFor(m.taskId);
        case 'copy': await vscode.env.clipboard.writeText(String(m.text || '')); return toast('ok', 'Copied');
        case 'insert': { const ed = pickEditor(); if (!ed) return toast('warn', 'Open a file in the editor first, then press Insert.'); await ed.edit((b) => b.insert(ed.selection.active, String(m.text || ''))); return toast('ok', 'Inserted at the cursor'); }
        case 'code.replace': { const ed = pickEditor(); if (!ed) return toast('warn', 'Open a file in the editor first.'); if (ed.selection.isEmpty) return toast('warn', 'Select the text you want to replace in the editor first.'); await ed.edit((b) => b.replace(ed.selection, String(m.text || ''))); return toast('ok', 'Replaced the selection (Ctrl+Z undoes it)'); }
        case 'code.newfile': { const text = String(m.text || '').slice(0, 2000000); const lang = /^[\w+#.-]{1,20}$/.test(String(m.lang || '')) ? langId(m.lang) : undefined; const doc = await vscode.workspace.openTextDocument(lang ? { content: text, language: lang } : { content: text }); await vscode.window.showTextDocument(doc, { preview: false }); return toast('ok', 'Opened as a new file. Save it where you want.'); }
        case 'code.save': { const text = String(m.text || '').slice(0, 5000000); const name = String(m.name || 'answer.md').replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'answer.md'; const root = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]; const dflt = root ? vscode.Uri.joinPath(root.uri, name) : undefined; const uri = await vscode.window.showSaveDialog(dflt ? { defaultUri: dflt } : {}); if (!uri) return; await vscode.workspace.fs.writeFile(uri, Buffer.from(text, 'utf8')); return toast('ok', 'Saved ' + (uri.fsPath || name)); }
        case 'answer.open': { if (!answerOpener) return toast('warn', 'This editor cannot open the answer view.'); const t = m.turn; if (!t || typeof t.taskId !== 'string') return; const turn = { taskId: String(t.taskId).slice(0, 80), prompt: String(t.prompt || '').slice(0, 20000), status: 'done', text: String(t.text || '').slice(0, 400000), explanation: t.explanation == null ? null : String(t.explanation).slice(0, 400000), edits: Array.isArray(t.edits) ? t.edits.slice(0, 200) : [], rejected: Array.isArray(t.rejected) ? t.rejected.slice(0, 50) : [], result: t.result && typeof t.result === 'object' ? t.result : {}, skills: t.skills || null, label: t.label || '' }; return answerOpener(turn, { quiet: !!m.auto }); }
        case 'openUrl': { const u = String(m.url || ''); const okHost = Object.values(PROVIDERS).some((p) => (p.api && u.startsWith(p.api.keyUrl)) || (p.web && u.startsWith(p.web.origin)) || (p.cli && u === p.cli.docs)) || urlAllowed(u); if (okHost) await vscode.env.openExternal(vscode.Uri.parse(u)); return; }
        case 'acct.addKey': { const a = await pool.add({ provider: m.provider, kind: 'api', key: m.key, label: m.label, model: m.model, baseUrl: m.baseUrl }); toast('ok', 'Saved ' + a.label); break; }
        case 'acct.addKeys': { const r = await pool.addKeys(m.provider, m.text); toast(r.errors.length ? 'warn' : 'ok', r.added + ' added' + (r.skipped.length ? ', ' + r.skipped.length + ' duplicates skipped' : '') + (r.errors.length ? ', ' + r.errors.length + ' failed: ' + r.errors[0] : '')); break; }
        case 'acct.update': pool.update(m.id, m.patch || {}); break;
        case 'acct.setKey': await pool.setKey(m.id, m.key); toast('ok', 'Key replaced'); break;
        case 'acct.remove': { const ids = m.ids || [m.id]; const cli = ids.filter((i) => { const a = pool.get(i); return a && a.kind === 'cli'; }); const n = await pool.remove(ids); if (codex) for (const i of cli) { try { codex.removeHome(i); } catch (_) { /* folder already gone */ } } toast('ok', n + ' removed'); break; }
        case 'codex.detect': { const i = await refreshCodex(true); toast(i && i.installed ? 'ok' : 'warn', i && i.installed ? 'Codex ' + i.version + ' found' : (i ? i.error : 'Codex support unavailable')); break; }
        case 'codex.login': await codexLogin({ label: m.label, device: !!m.device }); break;
        case 'codex.relogin': await codexLogin({ reloginId: m.id, device: !!m.device }); break;
        case 'codex.cancel': if (loginAbort) loginAbort.abort(); break;
        case 'codex.copy': { const g = codex && codex.guide(); const st = g && g.steps[+m.index]; if (st && st.cmd) { await vscode.env.clipboard.writeText(st.cmd); toast('ok', 'Command copied. Paste it in a terminal.'); } break; }
        case 'acct.bulk': {
          const f = m.provider ? { provider: m.provider } : {}; let n = 0;
          if (m.op === 'setCap') n = pool.setCapMany(f, m.value); else if (m.op === 'enableAll') n = pool.setEnabledMany(f, true); else if (m.op === 'disableAll') n = pool.setEnabledMany(f, false); else if (m.op === 'clearLimits') n = pool.clearLimits(f); else if (m.op === 'removeExpired') { const cli = pool.list(f).filter((x) => x.expired && x.kind === 'cli').map((x) => x.id); n = await pool.removeExpired(f); if (codex) for (const i of cli) { try { codex.removeHome(i); } catch (_) { /* already gone */ } } }
          toast('ok', n + ' account(s) changed'); break;
        }
        case 'acct.unexpire': pool.unexpire(m.id); break;
        case 'acct.test': { toast('info', 'Testing…'); const r = await engine.run({ prompt: 'Reply with the single word OK.', kind: 'chat', provider: pool.get(m.id).provider, accountId: m.id, via: pool.get(m.id).kind, fallback: false, context: null }).catch((e) => ({ err: e })); toast(r.err ? 'error' : 'ok', r.err ? 'Test failed: ' + redact(r.err.message) : 'Works: "' + String(r.text).trim().slice(0, 40) + '" in ' + fmtDur(r.ms)); break; }
        case 'web.cmd': { toast('info', 'Sent to browser…'); const r = await bridge.command(m.cmd, Object.assign({}, m.args), 90000).catch((e) => ({ err: e })); if (r.err) toast('error', redact(r.err.message)); else { toast('ok', (r.data && r.data.message) || 'Done'); if (r.data && r.data.sessions) pool.syncWeb(r.data.sessions); } break; }
        case 'route.set': router.setRoute(m.kind, m.order); break;
        case 'route.reset': router.resetRoutes(); break;
        case 'setting': {
          const k = m.key, v = m.value;
          if (k === 'strategy') { const s = store.get('settings', {}); s.strategy = ['sticky', 'round', 'least', 'health'].includes(v) ? v : 'sticky'; store.set('settings', s); }
          else { const map = { preferWeb: 'preferWeb', timeoutSec: 'timeoutSec', maxConcurrentTasks: 'maxConcurrentTasks', historyEnabled: 'history.enabled', historyMax: 'history.max', contextBudget: 'contextBudgetChars', maxAccountsPerProvider: 'maxAccountsPerProvider' }; if (map[k]) await cfg().update(map[k], v, vscode.ConfigurationTarget.Global); }
          break;
        }
        case 'history.get': { const h = (store.get('history', []) || []).find((x) => x.id === m.id); return post({ t: 'historyEntry', entry: h || null }); }
        case 'history.clear': store.set('history', []); break;
        case 'history.delete': store.set('history', (store.get('history', []) || []).filter((x) => x.id !== m.id)); break;
        case 'token.copy': await vscode.env.clipboard.writeText(token); return toast('ok', 'Bridge token copied. Paste it in the Chrome bridge extension.');
        case 'token.regen': token = crypto.randomBytes(24).toString('hex'); await secrets.set('bridge.token', token); bridge.setToken(token); toast('ok', 'New token created. Re-pair the browser extension.'); break;
        case 'diag.copy': await vscode.env.clipboard.writeText(diagnostics()); return toast('ok', 'Diagnostics copied. Paste them in your message. They contain no keys or tokens.');
        case 'api.enable': { const sv = store.get('settings', {}); sv.apiEnabled = !!m.value; store.set('settings', sv); if (m.value) await startApi(); else stopApi(); if (m.value && apiError) toast('error', 'Local API could not start: ' + apiError); else toast('ok', m.value ? 'Local API is on: ' + apiState().base : 'Local API is off'); break; }
        case 'api.port': { const sv = store.get('settings', {}); sv.apiPort = Math.max(1024, Math.min(65000, parseInt(m.value, 10) || 47822)); store.set('settings', sv); if (apiCfg().enabled) { stopApi(); await startApi(); } break; }
        case 'api.copyKey': await ensureApiKey(); await vscode.env.clipboard.writeText(apiKey); return toast('ok', 'API key copied.');
        case 'api.regen': apiKey = 'sk-sb-' + crypto.randomBytes(24).toString('hex'); await secrets.set('api.key', apiKey); toast('ok', 'New API key created. Update it in Cline / Roo / Continue / Aider.'); break;
        case 'api.copySnippet': await ensureApiKey(); await vscode.env.clipboard.writeText(apiSnippet(m.tool)); return toast('ok', 'Setup text copied (it contains your key).');
        default: if (priv && await priv.handle(m)) break; if (skillsHost && await skillsHost.handle(m)) break; if (browserHost && await browserHost.handle(m)) break; if (await feats.handle(m)) break; return;
      }
      pushState();
    } catch (e) { toast('error', redact(e && e.message || String(e))); pushState(); }
  }

  async function start() {
    token = (await secrets.get('bridge.token')) || ''; if (!token) { token = crypto.randomBytes(24).toString('hex'); await secrets.set('bridge.token', token); }
    const s = settings();
    bridge = new Bridge({ port: s.port, token, version: VERSION, log: () => {} });
    codex = opts.codex || new CodexManager({ baseDir: (ctx.globalStorageUri && ctx.globalStorageUri.fsPath) || path.join(os.tmpdir(), 'ai-switchboard'), getBin: () => cfg().get('codex.path', ''), log: (m) => dlog('info', m) });
    codex.on('login', () => pushState());
    skills = new Skills({ store });
    priv = createPrivacy({ store, vscode, post, toast, dlog, baseDir: (ctx.globalStorageUri && ctx.globalStorageUri.fsPath) || path.join(os.tmpdir(), 'ai-switchboard'), fetchImpl: opts.fetchImpl, pool, router }); priv.loadCustom();
    skillsHost = createSkillsHost({ skills, vscode, post, toast, getFetch: () => priv.getFetch(), pushState });
    engine = new Engine({ store, pool, router, bridge, secrets, getSettings: settings, fetchImpl: opts.fetchImpl, codex, getFetch: priv.getFetch, getDlp: priv.getDlp, audit: priv.audit, auditOptions: priv.auditOptions });
    browserHost = createBrowserHost({ store, bridge, engine, post, toast, pushState, audit: priv.audit });
    feats = createFeatures({ vscode, store, pool, router, post, toast, dlog, workspaceRoot, readFile, rel, settings, version: VERSION, getEngine: () => engine, getAu, listFiles: opts.listFiles, runTask: (...a) => runTask(...a), applyEdits: (...a) => applyEdits(...a), tasks });
    engine.on('event', (ev) => {
      post({ t: 'event', ev });
      if (ev.type === 'error') dlog('warn', 'task ' + String(ev.taskId).slice(0, 6) + ' failed (' + ev.kind + '): ' + ev.message); else if (ev.type === 'done') dlog('info', 'task ' + String(ev.taskId).slice(0, 6) + ' done');
      if (['done', 'error'].includes(ev.type)) pushState();
    });
    bridge.on('sessions', (list) => { pool.syncWeb(list); dlog('info', 'browser logins reported: ' + list.length); pushState(); }); bridge.on('hello', (c) => { dlog('info', 'browser connected' + (c && c.name ? ' (' + c.name + ')' : '')); pushState(); });
    if (apiCfg().enabled) { await startApi(); }
    try { await bridge.start(); } catch (e) { vscode.window.showWarningMessage('AI Switchboard: browser bridge could not start (' + e.message + '). API keys still work.'); }
    try { if (vscode.window.createStatusBarItem) { statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment ? vscode.StatusBarAlignment.Right : 2, 90); statusItem.command = 'switchboard.open'; ctx.subscriptions.push(statusItem); updateStatusBar(); } } catch (e) { statusItem = null; }
    dlog('info', 'started v' + VERSION + ', bridge port ' + s.port);
    refreshCodex(false).catch((e) => dlog('warn', 'Codex check failed: ' + e.message));
    const iv = setInterval(() => { watchCodexLimits(); try { feats.tick(); } catch (e) { dlog('warn', 'alerts: ' + e.message); } pushState(); }, 15000); if (iv.unref) iv.unref(); host.timer = iv;
    try { const w = vscode.workspace; if (w.onDidSaveTextDocument) ctx.subscriptions.push(w.onDidSaveTextDocument((d) => feats.indexFile(d.uri))); if (w.onDidCreateFiles) ctx.subscriptions.push(w.onDidCreateFiles((e) => e.files.forEach((u) => feats.indexFile(u)))); if (w.onDidDeleteFiles) ctx.subscriptions.push(w.onDidDeleteFiles((e) => e.files.forEach((u) => feats.unindexFile(u)))); } catch (e) { dlog('warn', 'file watchers: ' + e.message); }
    const ixT = setTimeout(() => { if (getAu().index.enabled && vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length) feats.rebuildIndex(); }, 4000); if (ixT.unref) ixT.unref();
    ctx.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('switchboard-proposed', { provideTextDocumentContent: (uri) => proposed.get(uri.toString()) || proposed.get('switchboard-proposed:' + uri.path) || '' }));
    ctx.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(pushState), vscode.window.onDidChangeTextEditorSelection(() => pushState()), vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('switchboard')) pushState(); }));
  }

  const host = {
    start, diagnostics, store, pool, get feats() { return feats; }, get codex() { return codex; }, refreshCodex, router, get engine() { return engine; }, get bridge() { return bridge; }, onMessage, fullState, post, tasks, lastAnswers, runTask, applyEdits, resolveFor, settings,
    attach(v) { views.add(v); v.webview.onDidReceiveMessage(onMessage); if (typeof v.onDidDispose === 'function') v.onDidDispose(() => views.delete(v)); },
    setAnswerOpener(fn) { answerOpener = fn; },
    async ask(prompt, o = {}) { if (!prompt) return; await vscode.commands.executeCommand('switchboard.panel.focus'); return runTask(Object.assign({ prompt, kind: 'auto' }, o)); },
    async dispose() { clearInterval(host.timer); if (browserHost) { try { await browserHost.shutdown(); } catch (e) {} } if (loginAbort) loginAbort.abort(); if (engine) engine.cancelAll(); stopApi(); if (bridge) bridge.stop(); await store.flush(); },
  };
  return host;
}
module.exports = { createHost };
