'use strict';
// The 0.4 features, kept apart from host.js: auto-apply, verify loop, second opinion, compare, steps, project index, git, templates, alerts, settings export.
const automation = require('./automation'); const templates = require('./templates'); const { Alerts } = require('./alerts'); const P = require('./pipeline');
const { runVerify } = require('./verify'); const { ProjectIndex, TEXT_EXT } = require('./projectindex'); const G = require('./gitx'); const portable = require('./portable');
const { kindStats } = require('./insights'); const { PROVIDERS, TASK_KINDS } = require('./providers/catalog');
const { redact, uid, fmtDur } = require('./util'); const { safePath } = require('./apply');

function createFeatures(h) {
  const { vscode, store, pool, router, post, toast, dlog } = h;
  const alerts = new Alerts(); const idx = new ProjectIndex(); const plans = new Map(); const branches = new Map();
  let idxInfo = { building: false, builtAt: 0, files: 0, error: '' }, idxPromise = null, gitInfo = null, gitAt = 0, verifyCtl = null, lastVerify = null, stopped = false;

  const au = () => (h.getAu ? h.getAu() : automation.sanitize({}, store.get('automation', {})));
  const setAu = (patch) => { const next = automation.sanitize(patch, au()); store.set('automation', next); return next; };
  const cwd = () => { const r = h.workspaceRoot(); return r && r.fsPath ? r.fsPath : null; };
  const notify = (kind, text, always) => {
    toast(kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : 'ok', text);
    const focused = vscode.window && vscode.window.state ? vscode.window.state.focused !== false : true; if (!always && focused) return;
    try { const f = kind === 'error' ? 'showErrorMessage' : kind === 'warn' ? 'showWarningMessage' : 'showInformationMessage'; if (vscode.window[f]) vscode.window[f]('AI Switchboard: ' + text); } catch (_) { /* no UI */ }
  };

  // ---------- project index ----------
  function rebuildIndex() {
    if (idxPromise) return idxPromise; const cfg = au().index; if (!cfg.enabled) return Promise.resolve();
    idxInfo = Object.assign({}, idxInfo, { building: true, error: '' }); post({ t: 'index', info: idxInfo });
    idxPromise = (async () => {
      const t0 = Date.now(); let n = 0;
      try {
        idx.clear(); const list = h.listFiles ? await h.listFiles(cfg.maxFiles) : await defaultList(cfg.maxFiles); const excludes = h.settings().excludes;
        const queue = list.map((u) => h.rel(u)).filter((p) => TEXT_EXT.test(p) && safePath(p, excludes));
        let i = 0; const worker = async () => { while (i < queue.length && Date.now() - t0 < 30000) { const p = queue[i++]; const t = await h.readFile(p); if (t != null && !t.includes('\0') && idx.set(p, t)) n++; } };
        await Promise.all(Array.from({ length: 12 }, worker)); idxInfo = { building: false, builtAt: Date.now(), files: idx.size, error: i < queue.length ? 'Stopped after 30 s: ' + (queue.length - i) + ' files not indexed' : '' };
      } catch (e) { idxInfo = { building: false, builtAt: Date.now(), files: idx.size, error: redact(e.message) }; }
      idxPromise = null; post({ t: 'index', info: idxInfo }); return idxInfo;
    })(); return idxPromise;
  }
  async function defaultList(max) { return vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,build,out,.next,venv,.venv,__pycache__,coverage}/**', max); }
  async function autoPick(m) {
    const c = au().index; if (!c.enabled || !c.autoPick || m.noContext || m.autoPick === false) return [];
    if (!idx.size) { await Promise.race([rebuildIndex(), new Promise((r) => setTimeout(r, 4000))]); }
    if (!idx.size) return []; const have = new Set(m.attached || []);
    return idx.search(m.prompt, { max: c.autoPickMax, exclude: have });
  }
  const indexFile = async (uri) => { try { const p = h.rel(uri); if (!TEXT_EXT.test(p) || !safePath(p, h.settings().excludes)) return; const t = await h.readFile(p); if (t != null) idx.set(p, t); } catch (_) { /* ignore */ } };
  const unindexFile = (uri) => { try { idx.remove(h.rel(uri)); } catch (_) { /* ignore */ } };

  // ---------- git ----------
  async function refreshGit(force) { const c = cwd(); if (!c) { gitInfo = { isRepo: false, error: 'no folder open' }; return gitInfo; } if (!force && gitInfo && Date.now() - gitAt < 5000) return gitInfo; gitInfo = await G.status(c); gitAt = Date.now(); return gitInfo; }
  async function beforeApply(taskId, m) {
    const a = au(); if (!a.git.branchPerTask) return { ok: true }; const c = cwd(); if (!c) return { ok: true };
    const rec = h.tasks.get(taskId) || {}; const key = (m && m.planId) || rec.planId || taskId; if (branches.has(key)) return { ok: true, name: branches.get(key) };
    const st = await refreshGit(true); if (!st.isRepo) return { ok: true };                           // not a repo: nothing to branch
    if (st.detached) return { ok: false, error: 'git is on a detached HEAD; switch to a branch or turn off "new branch per task"' };
    const r = await G.createBranch(c, a.git.branchPrefix, (rec.prompt || (m && m.prompt) || 'task'));
    if (!r.ok) return { ok: false, error: 'could not create a git branch: ' + r.error }; branches.set(key, r.name); gitAt = 0; notify('ok', 'Working on new branch ' + r.name); return { ok: true, name: r.name };
  }

  // ---------- verify ----------
  const verifyReady = () => { const v = au().verify; return !!(v.enabled && v.command && v.confirmed === v.command); };
  async function verifyNow(taskId) {
    const v = au().verify; const c = cwd(); if (!c) return { ok: false, error: 'no folder open' };
    if (!v.command || v.confirmed !== v.command) return { ok: false, error: 'The check command has not been confirmed in Automation settings' };
    verifyCtl = new AbortController(); post({ t: 'verifyStart', taskId, command: v.command });
    const r = await runVerify({ command: v.command, cwd: c, timeoutSec: v.timeoutSec, signal: verifyCtl.signal }); verifyCtl = null;
    lastVerify = { taskId, ok: r.ok, code: r.code, timedOut: !!r.timedOut, cancelled: !!r.cancelled, ms: r.ms, command: v.command, at: Date.now(), output: String(r.output || '').slice(-6000), error: r.error || '' };
    post({ t: 'verifyDone', taskId, result: lastVerify }); dlog(r.ok ? 'info' : 'warn', 'check "' + v.command.slice(0, 60) + '" ' + (r.ok ? 'passed' : r.cancelled ? 'cancelled' : 'failed (' + (r.timedOut ? 'timeout' : 'exit ' + r.code) + ')')); return lastVerify;
  }

  // ---------- after an answer or an apply ----------
  async function afterAnswer(taskId, m) {
    const rec = h.tasks.get(taskId); if (!rec || !rec.edits || m.noAuto) return; const a = au();
    const dec = P.autoApplyDecision(rec.edits, a.apply); rec.after = { applied: [], held: dec.hold, verify: null };
    if (a.apply.mode === 'ask') return;
    if (!dec.apply.length) { if (dec.hold.length) post({ t: 'autoHeld', taskId, held: dec.hold }); return; }
    const b = await beforeApply(taskId, m); if (!b.ok) { rec.after.held = dec.apply.map((id) => ({ id, reason: b.error })); post({ t: 'autoHeld', taskId, held: rec.after.held }); notify('warn', b.error); return; }
    const ok = await h.applyEdits(taskId, dec.apply, { auto: true }); if (!ok) { post({ t: 'autoHeld', taskId, held: dec.apply.map((id) => ({ id, reason: 'the editor refused the change' })) }); return; }
    rec.after.applied = dec.apply; post({ t: 'autoApplied', taskId, ids: dec.apply, held: dec.hold, branch: (b && b.name) || '' });
    rec.after.verify = await afterApply(taskId, m);
  }
  async function onApplied(taskId) { const rec = h.tasks.get(taskId); if (!rec) return; if (!rec.after) rec.after = { applied: [], held: [] }; const m = rec.m || {}; rec.after.verify = await afterApply(taskId, m); }
  async function afterApply(taskId, m) {
    const a = au(); const rec = h.tasks.get(taskId) || {}; const round = m.fixRound || 0; let res = null;
    const files = ((rec.edits || []).filter((r) => r.applied).map((r) => r.path));
    if (verifyReady()) {
      res = await verifyNow(taskId);
      if (!res.ok && !res.cancelled && !stopped) {
        if (a.apply.mode !== 'ask' && round < a.verify.maxRounds) {
          post({ t: 'verifyRetry', taskId, round: round + 1, max: a.verify.maxRounds });
          const fr = await h.runTask({ prompt: P.fixPrompt({ command: res.command, output: res.output, round: round + 1, maxRounds: a.verify.maxRounds, original: rec.prompt }), kind: 'fix', label: 'Fix attempt ' + (round + 1) + ' of ' + a.verify.maxRounds, attached: files, autoPick: false, fixRound: round + 1, planId: rec.planId || m.planId, parent: taskId });
          const fa = fr && (h.tasks.get(fr.id) || {}).after;
          if (!fa || !fa.applied || !fa.applied.length) { notify('warn', 'The check "' + res.command + '" failed and the AI\'s fix could not be applied automatically. See the answer for the held edits.', a.alerts.verify); post({ t: 'verifyGaveUp', taskId, auto: true, round: round + 1, reason: 'The fix could not be applied automatically' }); return res; }
          return fa.verify || res;
        }
        notify('warn', 'The check "' + res.command + '" failed' + (round ? ' after ' + round + ' fix attempt' + (round > 1 ? 's' : '') : '') + '.', a.alerts.verify);
        post({ t: 'verifyGaveUp', taskId, auto: a.apply.mode !== 'ask', round });
      } else if (res.ok && a.alerts.done) notify('ok', 'Edits applied and the check passed.');
    } else if (a.alerts.done && files.length) notify('ok', 'Applied ' + files.length + ' file(s).');
    if (files.length && a.git.draftCommit) { const st = await refreshGit(true); if (st.isRepo) post({ t: 'gitReady', taskId, files, branch: st.branch }); }
    return res;
  }
  async function verifyFix(m) {      // user pressed "Ask AI to fix" after a failed check
    const rec = h.tasks.get(m.taskId); if (!rec || !lastVerify || lastVerify.ok) return; const a = au();
    return h.runTask({ prompt: P.fixPrompt({ command: lastVerify.command, output: lastVerify.output, round: 1, maxRounds: a.verify.maxRounds, original: rec.prompt }), kind: 'fix', label: 'Fix the failing check', attached: (rec.edits || []).filter((r) => r.applied).map((r) => r.path), autoPick: false, noAuto: true, parent: m.taskId });
  }

  // ---------- modes ----------
  async function run(m) {
    stopped = false; const mode = m.mode || au().mode;
    if (mode === 'review') return runReview(m); if (mode === 'compare') return runCompare(m); if (mode === 'steps') return runSteps(m);
    return h.runTask(m);
  }
  async function runReview(m) {
    const r = await h.runTask(m); if (!r || stopped) return r;
    const others = Object.keys(PROVIDERS).some((p) => p !== r.provider && pool.summary(p).ready > 0);
    const rev = { prompt: P.reviewPrompt({ original: m.prompt, answer: r.text }), kind: 'review', label: 'Second opinion on the answer above', attached: m.attached, useSelection: m.useSelection, includeOpen: m.includeOpen, autoPick: false, noAuto: true, parent: r.id, via: m.via, noContext: m.noContext };
    if (!others) { await h.runTask(Object.assign({}, rev, { label: 'Second opinion (same provider, another account)' })); return r; }
    try { await h.runTask(Object.assign({}, rev, { exclude: [r.provider] }), { rethrow: true }); } catch (e) {
      if (stopped || e.kind === 'cancelled') return r;
      if (e.kind === 'exhausted') await h.runTask(Object.assign({}, rev, { label: 'Second opinion (same provider, another account)' })); }
    return r;
  }
  function pickTwo(kind, m) {
    const order = router.plan(kind, { provider: m.provider, fallback: true }); const out = [];
    for (const p of order) { if (!PROVIDERS[p]) continue; const s = pool.summary(p); if (s.ready > 0 && (m.via === 'api' || m.via === 'web' ? pool.candidates(p, { via: m.via }).length : true)) out.push(p); if (out.length === 2) break; }
    return out;
  }
  async function runCompare(m) {
    const { classify } = require('./router'); const kind = !m.kind || m.kind === 'auto' ? classify(m.prompt) : m.kind; const two = pickTwo(kind, m);
    if (two.length < 2) { toast('warn', 'Compare needs two providers with a ready account. Running a normal task instead.'); return h.runTask(Object.assign({}, m, { mode: 'single' })); }
    const mk = (p, tag) => Object.assign({}, m, { taskId: uid('task'), provider: p, fallback: false, label: 'Compare ' + tag + ': ' + PROVIDERS[p].name, noAuto: true, autoPick: tag === 'A' ? m.autoPick : false, attached: m.attached });
    const picked = await autoPick(m); const attached = (m.attached || []).concat(picked.map((x) => x.path));
    const [a, b] = await Promise.all([h.runTask(Object.assign(mk(two[0], 'A'), { attached, autoPick: false })), h.runTask(Object.assign(mk(two[1], 'B'), { attached, autoPick: false }))]);
    return a || b;
  }
  async function runSteps(m) {
    const eng = h.getEngine(); toast('info', 'Planning the steps…'); let steps = [];
    try { const r = await eng.run({ id: uid('plan'), prompt: P.planPrompt(m.prompt, 6), kind: 'chat', context: null, provider: 'auto', via: m.via || 'any', fallback: true, maxTokens: 900 }); steps = P.parseSteps(r.text, 6); } catch (e) { if (e.kind === 'cancelled') return null; }
    if (steps.length < 2) { toast('warn', steps.length ? 'Only one step found. Running it as a normal task.' : 'Could not split this task. Running it as a normal task.'); return h.runTask(Object.assign({}, m, { mode: 'single' })); }
    const pid = uid('plan'); plans.set(pid, { id: pid, steps, i: 0, original: m.prompt, m, done: [], status: 'ready' }); post({ t: 'plan', plan: planView(plans.get(pid)) });
    return nextStep(pid);
  }
  const planView = (p) => ({ id: p.id, steps: p.steps, i: p.i, done: p.done.length, status: p.status, original: p.original.slice(0, 300) });
  async function nextStep(pid) {
    const p = plans.get(pid); if (!p || stopped) return null; if (p.i >= p.steps.length) { p.status = 'done'; post({ t: 'plan', plan: planView(p) }); notify('ok', 'All ' + p.steps.length + ' steps finished.', au().alerts.done); return null; }
    const a = au(); const i = p.i; p.status = 'running'; post({ t: 'plan', plan: planView(p) });
    const r = await h.runTask(Object.assign({}, p.m, { mode: 'single', prompt: P.stepPrompt(p.steps[i], i, p.steps.length, p.original, p.done), label: 'Step ' + (i + 1) + ' of ' + p.steps.length + ': ' + p.steps[i], planId: pid, taskId: uid('task'), autoPick: true }));
    if (!r || stopped) { p.status = 'paused'; post({ t: 'plan', plan: planView(p) }); return r; }
    const rec = h.tasks.get(r.id) || {}; const after = rec.after || {}; p.done.push(p.steps[i]); p.i++;
    const clean = a.apply.mode !== 'ask' && (!rec.edits || !rec.edits.length || (after.applied && after.applied.length && !(after.held && after.held.length))) && (!after.verify || after.verify.ok);
    if (clean) return nextStep(pid);
    p.status = 'waiting'; post({ t: 'plan', plan: planView(p), reason: a.apply.mode === 'ask' ? 'Apply or skip this step, then continue.' : (after.verify && !after.verify.ok ? 'The check failed. Fix it, then continue.' : 'Some edits were held for your review.') }); return r;
  }
  function stop() { stopped = true; if (verifyCtl) verifyCtl.abort(); for (const p of plans.values()) if (p.status === 'running') p.status = 'paused'; }

  // ---------- messages ----------
  async function handle(m) {
    switch (m.t) {
      case 'auto.set': { const next = setAu(m.patch || {}); if (m.patch && m.patch.index) { if (!next.index.enabled) idx.clear(); else rebuildIndex(); } return true; }
      case 'auto.confirmVerify': { const cur = au(); if (!cur.verify.command) throw new Error('Type a command first'); setAu({ verify: { command: cur.verify.command, confirmed: cur.verify.command } }); toast('ok', 'Command confirmed. It will run in your workspace folder.'); return true; }
      case 'auto.testVerify': { const r = await verifyNow('manual'); if (r.error) toast('error', r.error); else toast(r.ok ? 'ok' : 'warn', r.ok ? 'The command passed (' + fmtDur(r.ms) + ')' : 'The command failed (exit ' + r.code + ')'); return true; }
      case 'verify.fix': await verifyFix(m); return true;
      case 'plan.next': { const p = plans.get(m.planId); if (p && p.status !== 'running') { stopped = false; nextStep(p.id); } return true; }
      case 'plan.stop': { const p = plans.get(m.planId); if (p) { p.status = 'stopped'; post({ t: 'plan', plan: planView(p) }); } return true; }
      case 'index.rebuild': rebuildIndex(); return true;
      case 'git.refresh': await refreshGit(true); return true;
      case 'git.draft': return draftCommit(m);
      case 'git.commit': return doCommit(m);
      case 'tmpl.save': { const r = templates.upsert(store.get('templates', []), m.template || {}); store.set('templates', r.list); toast('ok', 'Template saved'); return true; }
      case 'tmpl.delete': store.set('templates', store.get('templates', []).filter((t) => t.id !== m.id)); return true;
      case 'tmpl.use': return useTemplate(m);
      case 'config.export': return exportSettings();
      case 'config.import': return importSettings();
      default: return false;
    }
  }
  async function useTemplate(m) {
    const t = templates.list(store.get('templates', [])).find((x) => x.id === m.id); if (!t) return true;
    const ed = vscode.window.activeTextEditor; const info = ed && ed.document && ed.document.uri.scheme === 'file' ? ed : null;
    const sel = info && info.selection && !info.selection.isEmpty ? info.document.getText(info.selection).slice(0, 20000) : '';
    let clip = ''; if (t.vars.includes('clipboard')) { try { clip = String(await vscode.env.clipboard.readText()).slice(0, 8000); } catch (_) { clip = ''; } }
    const file = info ? h.rel(info.document.uri) : ''; const r = templates.render(t, { selection: sel, file, filename: file.split('/').pop(), language: info ? info.document.languageId || '' : '', clipboard: clip });
    post({ t: 'draftSet', text: r.prompt, kind: t.kind, missing: r.missing, name: t.name }); return true;
  }
  async function draftCommit(m) {
    const c = cwd(); const rec = h.tasks.get(m.taskId); const files = (m.files || []).filter(G.safePathArg); if (!c || !files.length) return true;
    const diff = await G.diffFor(c, files); if (!diff.trim()) { post({ t: 'commitDraft', taskId: m.taskId, message: (rec && rec.prompt ? 'Update: ' + rec.prompt.split('\n')[0].slice(0, 50) : 'Update files'), files, note: 'No diff found against HEAD; check the files are saved.' }); return true; }
    toast('info', 'Writing a commit message…'); let msg = '';
    try { const r = await h.getEngine().run({ id: uid('commit'), prompt: G.commitPrompt(diff, rec && rec.prompt), kind: 'chat', context: null, provider: 'auto', via: 'any', fallback: true, maxTokens: 300 }); msg = G.cleanMessage(r.text); } catch (e) { if (e.kind === 'cancelled') return true; msg = 'Update ' + files.slice(0, 3).join(', '); }
    post({ t: 'commitDraft', taskId: m.taskId, message: msg || 'Update files', files }); return true;
  }
  async function doCommit(m) {
    const c = cwd(); if (!c) return true; const files = (m.files || []).filter(G.safePathArg); const msg = String(m.message || '').trim(); if (!files.length || !msg) throw new Error('Nothing to commit');
    if (vscode.window.showWarningMessage) { const ans = await vscode.window.showWarningMessage('Commit ' + files.length + ' file(s) with this message?\n\n' + msg.slice(0, 300), { modal: true }, 'Commit'); if (ans !== 'Commit') return true; }
    const r = await G.commit(c, msg, files); gitAt = 0; if (!r.ok) throw new Error('Commit failed: ' + r.error);
    toast('ok', 'Committed ' + r.hash + '. Nothing was pushed.'); post({ t: 'committed', taskId: m.taskId, hash: r.hash }); return true;
  }
  async function exportSettings() {
    const uri = await vscode.window.showSaveDialog({ filters: { JSON: ['json'] }, defaultUri: vscode.Uri.file('switchboard-settings.json') }); if (!uri) return true;
    const b = portable.buildBundle({ version: h.version, routes: router.routes(), automationCfg: au(), strategy: (store.get('settings', {}) || {}).strategy, tmpl: store.get('templates', []), accounts: pool.exportConfig() });
    await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(b, null, 2))); toast('ok', 'Settings exported. API keys, logins and Codex sign-ins are not included.'); return true;
  }
  async function importSettings() {
    const pick = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { JSON: ['json'] } }); if (!pick || !pick[0]) return true;
    const p = portable.parseBundle(Buffer.from(await vscode.workspace.fs.readFile(pick[0])).toString('utf8'), au()); const d = p.data;
    for (const k of Object.keys(d.routes)) { try { router.setRoute(k, d.routes[k]); } catch (_) { /* skip */ } }
    if (d.strategy) { const s = store.get('settings', {}); s.strategy = d.strategy; store.set('settings', s); }
    if (d.automation) store.set('automation', d.automation);
    let added = 0; const have = store.get('templates', []); for (const t of d.templates) { if (have.some((x) => x.name === t.name)) continue; try { have.push(templates.clean(t)); added++; } catch (_) { /* skip */ } } store.set('templates', have.slice(0, 100));
    toast('ok', 'Settings imported (' + Object.keys(d.routes).length + ' routes, ' + added + ' templates).' + (p.notes.length ? ' ' + p.notes.join(' ') : '')); return true;
  }

  // ---------- alerts + state ----------
  function tick() {
    const a = au(); const provs = Object.keys(PROVIDERS).filter((p) => pool.count(p) > 0); const ev = alerts.check(pool, provs, a.alerts);
    for (const e of ev) { const name = (PROVIDERS[e.provider] || {}).name || e.provider; const text = e.type === 'allLimited' ? 'Every ' + name + ' account is at its limit' + (e.nextReadyAt ? '. The first one is back in ' + fmtDur(e.nextReadyAt - Date.now()) : '') : e.type === 'back' ? name + ' has a ready account again' : 'Login expired: ' + (e.label || name);
      notify(e.type === 'back' ? 'ok' : 'warn', text, true); dlog('info', 'alert: ' + text); }
  }
  function state() {
    const a = au(); const hist = store.get('history', []); const sm = a.smartRouting.enabled ? { stats: kindStats(hist, { window: a.smartRouting.window }), minSamples: a.smartRouting.minSamples } : null;
    const moves = {}; if (sm) for (const k of Object.keys(TASK_KINDS)) { const r = router.explain(k, sm); if (r.moves.length) moves[k] = r.moves; }
    const ks = kindStats(hist, { window: a.smartRouting.window }); const kt = {}; for (const k of Object.keys(ks)) kt[k] = ks[k];
    return { automation: a, templates: templates.list(store.get('templates', [])), index: Object.assign({ size: idx.size }, idxInfo), git: gitInfo, smartMoves: moves, kindStats: kt, lastVerify: lastVerify ? { ok: lastVerify.ok, at: lastVerify.at, command: lastVerify.command, ms: lastVerify.ms } : null, verifyReady: verifyReady() };
  }
  return { au, setAu, run, afterAnswer, onApplied, beforeApply, autoPick, handle, tick, state, stop, rebuildIndex, indexFile, unindexFile, refreshGit, verifyNow, index: idx, plans };
}
module.exports = { createFeatures };
