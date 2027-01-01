'use strict';
const { EventEmitter } = require('events');
const { uid, ProviderError, estTokens, redact, fmtDur } = require('./util');
const { PROVIDERS } = require('./providers/catalog');
const { completeApi } = require('./providers/api');
const { classify } = require('./router');
const { kindStats } = require('./insights');
const prompts = require('./prompts');
const { fitTask, fitMessages, inputBudget, describeTrim, estTokens: estT } = require('./ctxfit');
const { Protector, summarize, defaults: dlpDefaults } = require('./dlp');
const { isLoopback } = require('./net');

const DEFAULT_COOLDOWN = { api: 90e3, web: 30 * 60e3, cli: 60 * 60e3 };

class Engine extends EventEmitter {
  constructor({ store, pool, router, bridge, secrets, getSettings, fetchImpl, codex, getFetch, getDlp, audit, auditOptions }) {
    super(); Object.assign(this, { store, pool, router, bridge, secrets, codex, getSettings: getSettings || (() => ({})), fetchImpl });
    this.getFetch = getFetch || (() => this.fetchImpl || globalThis.fetch); this.getDlp = getDlp || (() => dlpDefaults()); this.audit = audit || null; this.auditOptions = auditOptions || (() => ({}));
    this.running = new Map(); this.waitQ = []; this.webLocks = new Map();
  }
  emitEv(taskId, type, data) { this.emit('event', Object.assign({ taskId, type, at: Date.now() }, data)); }

  async run(task) {
    const id = task.id || uid('task'); const ctl = new AbortController();
    const rec = { id, ctl, startedAt: Date.now() }; this.running.set(id, rec);
    if (task.signal) task.signal.addEventListener('abort', () => ctl.abort(), { once: true });
    try {
      await this._slot(id, ctl.signal);
      return await this._run(id, task, ctl.signal);
    } catch (e) {
      const kind = e.kind === 'cancelled' || ctl.signal.aborted ? 'cancelled' : (e.kind || 'other');
      this.emitEv(id, 'error', { kind, message: kind === 'cancelled' ? 'Cancelled' : redact(e.message), attempts: e.attempts || [], nextReadyAt: e.nextReadyAt || 0 });
      if (kind !== 'cancelled') this._history({ id, task, ok: false, error: redact(e.message), attempts: e.attempts || [], startedAt: rec.startedAt });
      const err = new ProviderError(kind, e.message, { attempts: e.attempts, nextReadyAt: e.nextReadyAt }); throw err;
    } finally { this.running.delete(id); this._release(); }
  }
  cancel(id) { const r = this.running.get(id); if (r) r.ctl.abort(); }
  cancelAll() { for (const r of this.running.values()) r.ctl.abort(); }

  async _slot(id, signal) {
    const max = this.getSettings().maxConcurrentTasks || 3;
    const active = () => [...this.running.values()].filter((r) => r.started).length;
    const rec = this.running.get(id);
    if (active() < max) { rec.started = true; return; }
    this.emitEv(id, 'queued', { position: this.waitQ.length + 1 });
    await new Promise((res, rej) => { const w = { res, rej }; this.waitQ.push(w); signal.addEventListener('abort', () => { this.waitQ = this.waitQ.filter((x) => x !== w); rej(new ProviderError('cancelled', 'Cancelled')); }, { once: true }); });
    rec.started = true;
  }
  _release() { const w = this.waitQ.shift(); if (w) w.res(); }

  async _lockWeb(sid, signal) {
    while (this.webLocks.get(sid)) { await this.webLocks.get(sid).catch(() => {}); if (signal.aborted) throw new ProviderError('cancelled', 'Cancelled'); }
    let release; const p = new Promise((r) => { release = r; }); this.webLocks.set(sid, p);
    return () => { this.webLocks.delete(sid); release(); };
  }

  async _run(id, task, signal) {
    const st = this.getSettings(); const t0 = Date.now();
    const kind = !task.kind || task.kind === 'auto' ? classify(task.prompt) : task.kind;
    const au = st.automation || {}; const sm = au.smartRouting && au.smartRouting.enabled && (!task.provider || task.provider === 'auto') ? { stats: kindStats(this.store.get('history', []), { window: au.smartRouting.window }), minSamples: au.smartRouting.minSamples } : null;
    const plan = this.router.plan(kind, { provider: task.provider, fallback: task.fallback !== false, smart: sm }).filter((p) => !(task.exclude || []).includes(p));
    const attempts = []; const bridgeDown = new Set();
    this.emitEv(id, 'start', { kind, plan, promptChars: task.prompt.length, ctxFiles: task.context && task.context.files ? task.context.files.length : 0 });

    for (const prov of plan) {
      const via = task.via || 'any';
      const tried = new Set(); let n = 0, netFails = 0, hard = 0; let pending = null; const ctxOverride = new Map(), ctxTries = new Map();
      if (!PROVIDERS[prov]) continue;
      for (;;) {
        if (signal.aborted) throw new ProviderError('cancelled', 'Cancelled');
        let cands = task.accountId ? [this.pool.get(task.accountId)].filter((a) => a && a.provider === prov && !tried.has(a.id) && this.pool.status(a) === 'ready') : this.pool.candidates(prov, { via, exclude: tried });
        cands = cands.filter((a) => !(a.kind === 'web' && bridgeDown.has(prov)));
        if (!cands.length) {
          const sm = this.pool.summary(prov);
          if (!tried.size) { this.emitEv(id, 'skip', { provider: prov, reason: sm.total ? ('no ready account (' + (sm.limited ? sm.limited + ' limited' : '') + (sm.expired ? ' ' + sm.expired + ' expired' : '') + (sm.disabled ? ' ' + sm.disabled + ' off' : '') + ')').replace('( ', '(') : 'no account added', nextReadyAt: sm.nextReadyAt }); }
          if (sm.nextReadyAt) attempts.nextReadyAt = Math.min(attempts.nextReadyAt || Infinity, sm.nextReadyAt);     // also when logins were tried and just got limited: tell the user when the first one is back
          break;
        }
        const acc = pending || cands[0]; pending = null; tried.add(acc.id); n++;
        const model = acc.model || (PROVIDERS[prov].api ? PROVIDERS[prov].api.default : (PROVIDERS[prov].cli && PROVIDERS[prov].cli.default) || '');
        // 1. fit to this model's window   2. privacy filter (unless the destination is this computer)
        const cfgApi = PROVIDERS[prov].api || {}; const win = acc.kind === 'api' ? (ctxOverride.get(acc.id) || acc.ctx || cfgApi.ctx || 0) : 0;
        const prep = this._prepare(task, kind, win); const local = this._isLocal(acc, prov);
        const prot = new Protector(this.getDlp()); const pr = prot.protect(prep.built, { local }); const built = pr.built;
        const sentChars = (built.system || '').length + built.messages.reduce((x, m) => x + m.content.length, 0);
        const dlpInfo = pr.report.total ? { mode: pr.report.mode, total: pr.report.total, byId: pr.report.byId, summary: summarize(pr.report) } : null;
        const trimText = prep.trim ? describeTrim(prep.trim) : '';
        if (pr.report.blocked) {
          const msg = 'Blocked by your privacy setting: found ' + summarize(pr.report) + '. Nothing was sent to ' + PROVIDERS[prov].name + '. Remove it, or switch Privacy to Redact.';
          attempts.push({ provider: prov, label: acc.label, ok: false, kind: 'blocked', message: msg }); this.emitEv(id, 'dlp', { provider: prov, label: acc.label, mode: 'block', total: pr.report.total, summary: summarize(pr.report), blocked: true });
          this.emitEv(id, 'fail', { provider: prov, label: acc.label, kind: 'blocked', message: msg, action: 'next provider' });
          this._auditRecord(id, task, kind, prov, acc, model, { ok: false, error: 'blocked', chars: 0, dlp: dlpInfo }); break;
        }
        if (dlpInfo) this.emitEv(id, 'dlp', { provider: prov, label: acc.label, mode: pr.report.mode, total: pr.report.total, summary: dlpInfo.summary, blocked: false });
        if (trimText) this.emitEv(id, 'trim', { provider: prov, label: acc.label, text: trimText, before: prep.trim.before, after: prep.trim.after, window: win });
        this.emitEv(id, 'attempt', { provider: prov, accountId: acc.id, label: acc.label, kind: acc.kind, model, n });
        this.pool.begin(acc.id); const a0 = Date.now();
        let release = null;
        try {
          let r;
          if (acc.kind === 'api') {
            const key = await this.pool.key(acc.id);
            r = await completeApi({ providerId: prov, key, model, system: built.system, messages: built.messages, signal, timeoutMs: (st.timeoutSec || 240) * 1000, fetchImpl: this.getFetch(), baseUrl: acc.baseUrl || undefined, numCtx: acc.ctx || cfgApi.ctx || undefined, maxTokens: task.maxTokens > 0 ? Math.min(task.maxTokens, 65536) : undefined, onToken: (text) => this.emitEv(id, 'progress', { text: prot.restore(text), accountId: acc.id }) });
          } else if (acc.kind === 'cli') {
            if (!this.codex) throw new ProviderError('setup', 'Codex support is not available in this build');
            release = await this._lockWeb('cli:' + acc.id, signal);         // one run per login at a time: two runs would race on the token refresh
            const w = await this.codex.run({ accId: acc.id, prompt: prompts.flatten(built), model: acc.model || '', timeoutMs: (st.timeoutSec || 240) * 1000, signal, onProgress: (p) => this.emitEv(id, 'progress', { text: prot.restore(p.text), step: p.step, accountId: acc.id }) });
            r = { text: w.text, usage: w.usage && (w.usage.in || w.usage.out) ? w.usage : { in: estTokens(prompts.flatten(built)), out: estTokens(w.text) } };
          } else {
            release = await this._lockWeb(acc.sid, signal);
            const w = await this.bridge.ask({ provider: prov, sid: acc.sid, prompt: prompts.flatten(built), timeoutMs: (st.timeoutSec || 240) * 1000, signal, onProgress: (p) => this.emitEv(id, 'progress', { text: prot.restore(p.text), step: p.step, accountId: acc.id }) });
            r = { text: w.text, usage: { in: estTokens(prompts.flatten(built)), out: estTokens(w.text) } };
          }
          const ms = Date.now() - a0; this.pool.success(acc.id, r.usage, ms);
          if (r.warning) this.emitEv(id, 'warn', { provider: prov, label: acc.label, text: r.warning });
          const result = { id, ok: true, text: prot.restore(r.text), protected: pr.report.total && pr.report.mode === 'redact' ? { count: pr.report.total, summary: summarize(pr.report) } : null, trimmed: trimText || '', warning: r.warning || '', kind, provider: prov, accountId: acc.id, label: acc.label, via: acc.kind, model: acc.kind === 'api' ? model : acc.kind === 'cli' ? (model || 'codex') : 'web', usage: r.usage, ms: Date.now() - t0, attempts };
          attempts.push({ provider: prov, label: acc.label, ok: true, ms });
          this._auditRecord(id, task, kind, prov, acc, result.model, { ok: true, chars: sentChars, tokens: r.usage, dlp: dlpInfo, trim: trimText || undefined, ms });
          this.emitEv(id, 'done', { result }); this._history({ id, task, ok: true, result, startedAt: t0 });
          return result;
        } catch (e) {
          if (e.kind === 'cancelled' || signal.aborted) throw new ProviderError('cancelled', 'Cancelled');
          const k = e.kind || 'other'; const msg = redact(e.message);
          attempts.push({ provider: prov, label: acc.label, ok: false, kind: k, message: msg });
          this._auditRecord(id, task, kind, prov, acc, model, { ok: false, error: k, chars: sentChars, dlp: dlpInfo, trim: trimText || undefined, ms: Date.now() - a0 });
          let action = 'next account';
          // Too long for this model: try the same account again with less, before giving up on the provider
          if (k === 'context' && acc.kind === 'api' && (ctxTries.get(acc.id) || 0) < 2) {
            ctxTries.set(acc.id, (ctxTries.get(acc.id) || 0) + 1); const sentTok = estT((built.system || '') + built.messages.map((m) => m.content).join(''));
            ctxOverride.set(acc.id, Math.max(512, Math.floor(Math.min(win || sentTok, sentTok) * 0.6))); pending = acc; tried.delete(acc.id); n--;
            this.emitEv(id, 'fail', { provider: prov, label: acc.label, kind: k, message: msg, action: 'retrying with less context' }); continue;
          }
          if (k === 'limit') { const until = e.resetAt && e.resetAt > Date.now() ? e.resetAt : Date.now() + DEFAULT_COOLDOWN[acc.kind]; this.pool.limit(acc.id, until, msg); action = 'limit until ' + new Date(until).toLocaleTimeString(); }
          else if (k === 'auth' || k === 'login') { this.pool.expire(acc.id, msg); action = 'marked expired'; }
          else if (k === 'setup') { this.pool.failure(acc.id, msg); this.emitEv(id, 'fail', { provider: prov, label: acc.label, kind: k, message: msg, action: 'next provider' }); break; }
          else if (k === 'bridge') { bridgeDown.add(prov); this.pool.failure(acc.id, msg); action = 'browser bridge offline'; }
          else if (k === 'refused' || k === 'context') { action = 'next provider'; this.emitEv(id, 'fail', { provider: prov, label: acc.label, kind: k, message: msg, action }); break; }
          else { this.pool.failure(acc.id, msg); if (k === 'network') netFails++; if (n >= 2) { this.pool.limit(acc.id, Date.now() + 30e3, msg); action = 'cooling 30s'; } }
          this.emitEv(id, 'fail', { provider: prov, label: acc.label, kind: k, message: msg, action });
          if (k !== 'limit' && k !== 'login' && k !== 'auth') hard++;
          // never grind through 100 keys of one provider for one task. Codex logins may all be limited at once, so it may walk further (limits are skipped quickly), but real failures still stop early.
          if (acc.kind === 'cli' ? (n >= 30 || hard >= 4) : n >= 6) break;
          if (netFails >= 2) { this.emitEv(id, 'skip', { provider: prov, reason: 'network looks down, trying the next provider' }); break; }
        } finally { if (release) release(); }
      }
    }
    const err = new ProviderError('exhausted', 'No provider could answer. ' + (attempts.nextReadyAt ? 'Next account ready in ' + fmtDur(attempts.nextReadyAt - Date.now()) + '.' : 'Add or fix an account in the Accounts tab.'), { attempts: attempts.slice(), nextReadyAt: attempts.nextReadyAt || 0 });
    throw err;
  }

  // Is the destination this computer? (then nothing leaves it, and the privacy filter does not apply)
  _isLocal(acc, prov) {
    if (acc.kind !== 'api') return false; const cfg = PROVIDERS[prov] && PROVIDERS[prov].api; if (!cfg) return false;
    try { return isLoopback(new URL(acc.baseUrl || cfg.baseUrl).hostname); } catch (e) { return false; }
  }
  _hostOf(acc, prov) { if (acc.kind === 'cli') return 'codex'; if (acc.kind === 'web') return (PROVIDERS[prov].web && PROVIDERS[prov].web.origin ? String(PROVIDERS[prov].web.origin).replace(/^https?:\/\//, '') : 'website'); try { return new URL(acc.baseUrl || PROVIDERS[prov].api.baseUrl).host; } catch (e) { return ''; } }
  // Builds what will actually be sent to ONE account: fitted to that model's window, then privacy-filtered.
  _prepare(task, kind, win) {
    const budget = win ? inputBudget(win) : 0; let built; let trim = null;
    if (task.raw) {
      const r = fitMessages({ system: task.raw.system || '', messages: task.raw.messages, budget }); built = { system: task.raw.system || '', messages: r.messages }; if (r.trimmed) trim = r.trim;
    } else {
      const sys = prompts.build({ prompt: '', kind, context: null, history: [], extraSystem: task.system }).system;
      const f = fitTask({ fixed: sys, prompt: task.prompt, context: task.context, history: task.history, budget });
      built = prompts.build({ prompt: f.prompt, kind, context: f.context, history: f.history, extraSystem: task.system }); if (f.trimmed) trim = f.trim;
    }
    return { built, trim };
  }
  _auditRecord(id, task, kind, prov, acc, model, extra) {
    if (!this.audit) return; const o = this.auditOptions() || {}; if (o.enabled === false) return;
    const files = task.context && task.context.files ? task.context.files.map((f) => f.path) : [];
    this.audit.record(Object.assign({ task: String(id).slice(0, 12), kind, provider: prov, account: acc.label, via: acc.kind, model, host: this._hostOf(acc, prov), files }, extra), { includePaths: o.includePaths !== false });
  }

  _history(h) {
    const st = this.getSettings(); if (st.historyEnabled === false) return;
    const list = this.store.get('history', []);
    list.unshift({ id: h.id, at: h.startedAt, ok: h.ok, prompt: String(h.task.prompt).slice(0, 4000), kind: h.result ? h.result.kind : h.task.kind, provider: h.result && h.result.provider, label: h.result && h.result.label, via: h.result && h.result.via, model: h.result && h.result.model, ms: h.result && h.result.ms, usage: h.result && h.result.usage, text: h.result ? h.result.text : '', error: h.error || '', attempts: (h.attempts || h.result && h.result.attempts || []).slice(0, 12), files: h.task.context && h.task.context.files ? h.task.context.files.map((f) => f.path) : [] });
    list.length = Math.min(list.length, st.historyMax || 200); this.store.set('history', list);
  }
}
module.exports = { Engine };
