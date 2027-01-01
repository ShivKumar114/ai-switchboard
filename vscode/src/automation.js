'use strict';
// Settings for the 0.4 features. One validated object, stored under one key, so the panel, the host and the tests agree.
const clamp = (n, lo, hi, d) => { n = Number(n); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const KINDS = ['api', 'web', 'cli'];

function defaults() {
  return {
    apply: { mode: 'ask', maxFiles: 3, maxChangedLines: 40, allowNewFiles: false },
    verify: { enabled: false, command: '', timeoutSec: 120, maxRounds: 2, confirmed: '' },
    smartRouting: { enabled: false, minSamples: 5, window: 60 },
    quiet: { enabled: false, windows: [] },
    alerts: { enabled: true, allLimited: true, back: true, expired: true, done: false, verify: true },
    git: { branchPerTask: false, branchPrefix: 'switchboard/', draftCommit: true },
    index: { enabled: true, maxFiles: 6000, autoPick: true, autoPickMax: 6 },
    mode: 'single',
  };
}

function cleanWindow(w, i) {
  w = w || {};
  const days = [...new Set((Array.isArray(w.days) ? w.days : [0, 1, 2, 3, 4, 5, 6]).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  const from = HHMM.test(String(w.from)) ? String(w.from) : '22:00', to = HHMM.test(String(w.to)) ? String(w.to) : '07:00';
  return {
    id: String(w.id || 'w' + (i + 1)).slice(0, 24), label: String(w.label || '').slice(0, 40), days: days.length ? days : [0, 1, 2, 3, 4, 5, 6],
    from: from.padStart(5, '0'), to: to.padStart(5, '0'),
    providers: (Array.isArray(w.providers) ? w.providers : []).map(String).slice(0, 30), kinds: (Array.isArray(w.kinds) ? w.kinds : []).filter((k) => KINDS.includes(k)),
  };
}

// merge a (possibly partial, possibly hostile) patch over a base and return a clean copy
function sanitize(patch, base) {
  const b = Object.assign(defaults(), JSON.parse(JSON.stringify(base || {}))); const p = patch || {}; const o = defaults();
  const ap = Object.assign({}, b.apply, p.apply), vf = Object.assign({}, b.verify, p.verify), sr = Object.assign({}, b.smartRouting, p.smartRouting), al = Object.assign({}, b.alerts, p.alerts), gt = Object.assign({}, b.git, p.git), ix = Object.assign({}, b.index, p.index);
  o.apply = { mode: oneOf(ap.mode, ['ask', 'small', 'all'], 'ask'), maxFiles: clamp(ap.maxFiles, 1, 20, 3), maxChangedLines: clamp(ap.maxChangedLines, 1, 2000, 40), allowNewFiles: bool(ap.allowNewFiles, false) };
  const cmd = String(vf.command == null ? '' : vf.command).replace(/[\r\n\0]+/g, ' ').trim().slice(0, 400);
  o.verify = { enabled: bool(vf.enabled, false), command: cmd, timeoutSec: clamp(vf.timeoutSec, 5, 1800, 120), maxRounds: clamp(vf.maxRounds, 0, 5, 2), confirmed: cmd && String(vf.confirmed || '') === cmd ? cmd : '' };
  if (p.verify && 'command' in p.verify && cmd !== String((b.verify || {}).command || '').trim() && String(p.verify.confirmed || '') !== cmd) o.verify.confirmed = '';      // a changed command must be confirmed again, unless this same patch confirms it
  o.smartRouting = { enabled: bool(sr.enabled, false), minSamples: clamp(sr.minSamples, 3, 50, 5), window: clamp(sr.window, 10, 500, 60) };
  const wins = Array.isArray(p.quiet && p.quiet.windows) ? p.quiet.windows : (b.quiet && b.quiet.windows) || [];
  o.quiet = { enabled: bool(p.quiet && 'enabled' in p.quiet ? p.quiet.enabled : b.quiet && b.quiet.enabled, false), windows: wins.slice(0, 20).map(cleanWindow) };
  o.alerts = { enabled: bool(al.enabled, true), allLimited: bool(al.allLimited, true), back: bool(al.back, true), expired: bool(al.expired, true), done: bool(al.done, false), verify: bool(al.verify, true) };
  const pre = String(gt.branchPrefix == null ? 'switchboard/' : gt.branchPrefix).replace(/[^A-Za-z0-9._\/-]/g, '').replace(/\.\.+/g, '.').slice(0, 30);
  o.git = { branchPerTask: bool(gt.branchPerTask, false), branchPrefix: pre || 'switchboard/', draftCommit: bool(gt.draftCommit, true) };
  o.index = { enabled: bool(ix.enabled, true), maxFiles: clamp(ix.maxFiles, 100, 50000, 6000), autoPick: bool(ix.autoPick, true), autoPickMax: clamp(ix.autoPickMax, 1, 20, 6) };
  o.mode = oneOf(p.mode !== undefined ? p.mode : b.mode, ['single', 'review', 'compare', 'steps'], 'single');
  return o;
}

module.exports = { defaults, sanitize, cleanWindow, HHMM };
