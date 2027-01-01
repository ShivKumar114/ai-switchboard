'use strict';
// OpenAI Codex CLI as a pool member.
//
// One Codex login per account, each in its own CODEX_HOME folder, so up to 100 ChatGPT logins can coexist.
// Facts this relies on (from the Codex docs):
//   - `codex login` (browser, listens on localhost:1455) or `codex login --device-auth`; credentials are cached in
//     $CODEX_HOME/auth.json. With the default "auto" store Codex would use the OS keyring, which is shared by every
//     folder, so we force `cli_auth_credentials_store = "file"` in each account's config.toml.
//   - `codex exec --json --skip-git-repo-check --ephemeral --sandbox read-only -` reads the prompt from stdin and prints
//     JSON Lines: thread.started, turn.started, item.completed (agent_message with .text), turn.completed (usage),
//     turn.failed, error.
// What is NOT known: the exact wording of every error, so classification is text based and tested against the
// known limit sentence ("You've hit your usage limit. ... try again at Jul 3rd.").
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { ProviderError, parseResetTime, redact } = require('./util');

const ID_RE = /^acc_[0-9a-f]{12}$/;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const MODEL_RE = /^[A-Za-z0-9._:\-\/]{1,80}$/;

// ---- error classification ------------------------------------------------------------------------------------
function classifyCodexError(text, now = Date.now()) {
  const t = String(text || '').replace(ANSI, '');
  const msg = t.trim().slice(0, 400) || 'Codex failed without a message';
  if (/context (?:length|window)|maximum context|prompt is too long|input is too long|exceeds? the (?:model'?s )?(?:context|token)/i.test(t)) return { kind: 'context', message: msg };
  if (/usage limit|hit your (?:usage |rate )?limit|rate[- ]?limit|too many requests|\b429\b|quota (?:exceeded|exhausted)|exceeded your current quota|limit (?:reached|exceeded)/i.test(t)) return { kind: 'limit', message: msg, resetAt: parseResetTime(t, now) };
  if (/not logged in|log ?in again|sign ?in again|please (?:log|sign) ?in|\b401\b|unauthori[sz]ed|invalid (?:or expired )?(?:token|credentials)|refresh token|token (?:has )?(?:expired|been (?:revoked|invalidated))|authentication (?:failed|required|error)|no (?:auth|credentials)/i.test(t)) return { kind: 'login', message: msg };
  if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network (?:error|is unreachable)|fetch failed|stream disconnected|connection (?:reset|closed|refused)|error sending request|dns/i.test(t)) return { kind: 'network', message: msg };
  return { kind: 'other', message: msg };
}

// ---- helpers -------------------------------------------------------------------------------------------------
function b64urlJson(part) { try { return JSON.parse(Buffer.from(String(part).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (_) { return null; } }

// Reads only the identity (email, plan) out of auth.json. Tokens never leave this function.
function readAuthFile(file) {
  let raw; try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return { hasAuth: false }; }
  let j; try { j = JSON.parse(raw); } catch (_) { return { hasAuth: false, broken: true }; }
  const tok = j && j.tokens;
  if (tok && (tok.access_token || tok.id_token || tok.refresh_token)) {
    const claims = b64urlJson(String(tok.id_token || '').split('.')[1]) || {};
    const auth = claims['https://api.openai.com/auth'] || {};
    return { hasAuth: true, mode: 'chatgpt', email: String(claims.email || '').toLowerCase(), plan: String(auth.chatgpt_plan_type || ''), accountId: String(tok.account_id || auth.chatgpt_account_id || ''), lastRefresh: j.last_refresh || '' };
  }
  if (j && j.OPENAI_API_KEY) return { hasAuth: true, mode: 'apikey', email: '', plan: 'API key', accountId: '' };
  return { hasAuth: false };
}

function killTree(child, platform = process.platform) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else { try { process.kill(-child.pid, 'SIGTERM'); } catch (_) { child.kill('SIGTERM'); } const t = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (__) { /* gone */ } } }, 2500); if (t.unref) t.unref(); }
  } catch (_) { /* already gone */ }
}

function installGuide(platform = process.platform) {
  const docs = 'https://developers.openai.com/codex/cli';
  const verify = { title: 'Check it', cmd: 'codex --version', note: 'It should print a version number.' };
  const restart = { title: 'Restart VS Code', note: 'Close every VS Code window and open it again, so it sees the new PATH. Then press Re-check here.' };
  if (platform === 'win32') return { platform: 'windows', docs, steps: [
    { title: 'Install Node.js (LTS)', note: 'From nodejs.org. Skip this if "node --version" already works in PowerShell.' },
    { title: 'Install Codex', cmd: 'npm install -g @openai/codex', note: 'Run in PowerShell. The official page also has a Windows tab and a WSL option; follow it if npm gives errors.' },
    verify, restart ] };
  if (platform === 'darwin') return { platform: 'macOS', docs, steps: [
    { title: 'Install Codex', cmd: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', note: 'The installer shown on the official Codex CLI page. Or, with Node.js: npm install -g @openai/codex' },
    verify, restart ] };
  return { platform: 'Linux', docs, steps: [
    { title: 'Install Codex', cmd: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', note: 'The installer shown on the official Codex CLI page. Or, with Node.js: npm install -g @openai/codex' },
    verify, restart ] };
}

// ---- manager -------------------------------------------------------------------------------------------------
class CodexManager extends EventEmitter {
  constructor({ baseDir, getBin, platform = process.platform, spawnImpl = spawn, env = process.env, log = () => {} }) {
    super();
    Object.assign(this, { baseDir, getBin: getBin || (() => ''), platform, spawnImpl, env, log });
    this.info = null; this.infoAt = 0; this._loginChain = Promise.resolve();
    this.login = { active: false, accId: '', step: '', url: '', code: '', startedAt: 0, error: '', output: '' };
  }

  // ---- paths ----
  _okId(id) { if (!ID_RE.test(String(id))) throw new Error('Bad account id'); return String(id); }
  homeFor(id) { return path.join(this.baseDir, 'codex-homes', this._okId(id)); }
  workDir() { const d = path.join(this.baseDir, 'codex-work'); fs.mkdirSync(d, { recursive: true }); return d; }
  ensureHome(id) {
    const h = this.homeFor(id); fs.mkdirSync(h, { recursive: true, mode: 0o700 });
    const cfg = path.join(h, 'config.toml');
    if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, '# Written by AI Switchboard: keeps this account\'s login inside this folder (the OS keyring is shared by all folders).\ncli_auth_credentials_store = "file"\n', { mode: 0o600 });
    return h;
  }
  readAuth(id) { return readAuthFile(path.join(this.homeFor(id), 'auth.json')); }
  hasAuth(id) { try { return this.readAuth(id).hasAuth; } catch (_) { return false; } }
  removeHome(id) {
    const h = this.homeFor(id); const root = path.resolve(path.join(this.baseDir, 'codex-homes')) + path.sep;
    if (!path.resolve(h).startsWith(root)) throw new Error('Refusing to delete outside the Codex folder');
    fs.rmSync(h, { recursive: true, force: true });
  }

  // ---- process plumbing ----
  _env(id, extra) {
    const e = Object.assign({}, this.env);
    for (const k of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_API_BASE', 'CODEX_ACCESS_TOKEN']) delete e[k];     // an inherited key would silently bypass the per-account login
    e.CODEX_HOME = this.homeFor(id); e.NO_COLOR = '1'; e.TERM = 'dumb';
    return Object.assign(e, extra || {});
  }
  _bins() { const c = String(this.getBin() || '').trim(); return c ? [c] : ['codex']; }
  _spawn(bin, args, { id, cwd, extraEnv }) {
    const win = this.platform === 'win32';
    return this.spawnImpl(bin, args, { cwd: cwd || this.workDir(), env: id ? this._env(id, extraEnv) : Object.assign({}, this.env), stdio: ['pipe', 'pipe', 'pipe'], shell: win, windowsHide: true, detached: !win });
  }

  // Is Codex installed? Cached for 20 s; force to re-check.
  async detect(force = false) {
    if (!force && this.info && Date.now() - this.infoAt < 20000) return this.info;
    let last = '';
    for (const bin of this._bins()) {
      const r = await new Promise((res) => {
        let out = '', done = false; const fin = (v) => { if (!done) { done = true; clearTimeout(tm); res(v); } };
        let c; try { c = this._spawn(bin, ['--version'], { id: null, cwd: this.baseDir }); } catch (e) { return res({ ok: false, why: e.code === 'ENOENT' ? 'not found' : e.message }); }
        const tm = setTimeout(() => { killTree(c, this.platform); fin({ ok: false, why: 'timed out' }); }, 10000);
        c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
        c.on('error', (e) => fin({ ok: false, why: e.code === 'ENOENT' ? 'not found' : e.message }));
        c.on('close', (code) => fin(code === 0 || /\d+\.\d+/.test(out) ? { ok: true, out } : { ok: false, why: 'exit ' + code + ' ' + out.slice(0, 120) }));
      });
      if (r.ok) { const v = (String(r.out).match(/(\d+\.\d+\.\d+[\w.\-+]*)/) || [])[1] || String(r.out).trim().slice(0, 40); this.info = { installed: true, bin, version: v, error: '' }; this.infoAt = Date.now(); return this.info; }
      last = r.why;
    }
    this.info = { installed: false, bin: '', version: '', error: last === 'not found' ? 'Codex was not found on this computer.' : 'Codex did not start: ' + last }; this.infoAt = Date.now(); return this.info;
  }
  guide() { return installGuide(this.platform); }

  // ---- login (one at a time: the browser callback uses a fixed local port) ----
  loginState() { return Object.assign({}, this.login, { output: undefined }); }
  _setLogin(patch) { Object.assign(this.login, patch); this.emit('login', this.loginState()); }
  startLogin(id, { device = false, signal, timeoutMs = 5 * 60e3 } = {}) {
    const run = () => this._login(id, { device, signal, timeoutMs });
    const p = this._loginChain.then(run, run); this._loginChain = p.catch(() => {}); return p;
  }
  async _login(id, { device, signal, timeoutMs }) {
    this._okId(id); this.ensureHome(id);
    const info = await this.detect(true); if (!info.installed) throw new ProviderError('setup', 'Codex is not installed. ' + info.error);
    if (signal && signal.aborted) throw new ProviderError('cancelled', 'Cancelled');
    this._setLogin({ active: true, accId: id, step: device ? 'Starting device login…' : 'Opening your browser…', url: '', code: '', startedAt: Date.now(), error: '', output: '' });
    const before = this.readAuth(id); const beforeStamp = before.hasAuth ? (fs.statSync(path.join(this.homeFor(id), 'auth.json')).mtimeMs) : 0;
    return new Promise((resolve, reject) => {
      let child, settled = false, tail = '';
      const fin = (err, val) => {
        if (settled) return; settled = true; clearTimeout(tm); clearInterval(poll); if (signal) signal.removeEventListener('abort', onAbort);
        killTree(child, this.platform);
        this._setLogin({ active: false, step: err ? '' : 'Signed in', error: err ? err.message : '' });
        err ? reject(err) : resolve(val);
      };
      const check = () => {
        let st = 0; try { st = fs.statSync(path.join(this.homeFor(id), 'auth.json')).mtimeMs; } catch (_) { return null; }
        const a = this.readAuth(id); return a.hasAuth && st > beforeStamp ? a : null;
      };
      const onAbort = () => fin(new ProviderError('cancelled', 'Login cancelled'));
      const tm = setTimeout(() => fin(new ProviderError('timeout', 'Login was not completed within ' + Math.round(timeoutMs / 60000) + ' minutes.')), timeoutMs);
      const poll = setInterval(() => { const a = check(); if (a) setTimeout(() => fin(null, a), 1500); }, 1000);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try { child = this._spawn(info.bin, device ? ['login', '--device-auth'] : ['login'], { id }); } catch (e) { return fin(new ProviderError('setup', 'Could not start Codex: ' + e.message)); }
      const eat = (d) => {
        const txt = String(d).replace(ANSI, ''); tail = (tail + txt).slice(-4000); this.login.output = tail;
        const url = (tail.match(/https?:\/\/[^\s"'<>)]+/) || [])[0]; const code = (tail.match(/\b([A-Z0-9]{4,5}-[A-Z0-9]{4,6})\b/) || [])[1];
        const patch = {}; if (url && url !== this.login.url) patch.url = url.replace(/[.,;]+$/, ''); if (code && code !== this.login.code) patch.code = code;
        if (patch.url || patch.code) { patch.step = device ? 'Open the link, sign in and type the code.' : 'Finish signing in in the browser window.'; this._setLogin(patch); }
      };
      child.stdout.on('data', eat); child.stderr.on('data', eat);
      child.on('error', (e) => fin(e.code === 'ENOENT' ? new ProviderError('setup', 'Codex is not installed.') : new ProviderError('other', 'Could not start Codex: ' + e.message)));
      child.on('close', (code) => {
        if (settled) return;
        const a = check() || (code === 0 ? this.readAuth(id) : null);
        if (a && a.hasAuth) return fin(null, a);
        const hint = /1455|address already in use|EADDRINUSE/i.test(tail) ? ' Another Codex login is still open (port 1455). Close it and retry, or use the device code option.' : '';
        fin(new ProviderError('other', 'Login did not finish (exit ' + code + ').' + hint + ' ' + redact(tail.trim().split('\n').slice(-3).join(' ')).slice(0, 220)));
      });
    });
  }
  cancelLogin() { this.emit('cancel'); }

  // ---- ask Codex one question ----
  async run({ accId, prompt, model, timeoutMs = 240000, signal, onProgress }) {
    this._okId(accId);
    if (!this.hasAuth(accId)) throw new ProviderError('login', 'This Codex account has no saved login. Sign in again.');
    const info = await this.detect(); if (!info.installed) throw new ProviderError('setup', 'Codex is not installed or not on PATH. ' + info.error);
    this.ensureHome(accId);
    const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only']; if (model && MODEL_RE.test(model)) args.push('-m', model); args.push('-');
    const full = 'You are the model behind a code editor assistant. Answer with text only. Do not run commands and do not change any files.\n\n' + prompt;
    return new Promise((resolve, reject) => {
      let child, settled = false, buf = '', errTail = '', failure = '', usage = null; const texts = [];
      const fin = (err, val) => { if (settled) return; settled = true; clearTimeout(tm); if (signal) signal.removeEventListener('abort', onAbort); killTree(child, this.platform); err ? reject(err) : resolve(val); };
      const onAbort = () => fin(new ProviderError('cancelled', 'Cancelled'));
      const tm = setTimeout(() => fin(new ProviderError('timeout', 'Codex did not answer within ' + Math.round(timeoutMs / 1000) + ' s')), timeoutMs);
      if (signal) { if (signal.aborted) return reject(new ProviderError('cancelled', 'Cancelled')); signal.addEventListener('abort', onAbort, { once: true }); }
      try { child = this._spawn(info.bin, args, { id: accId }); } catch (e) { return fin(new ProviderError('setup', 'Could not start Codex: ' + e.message)); }
      child.on('error', (e) => fin(e.code === 'ENOENT' ? new ProviderError('setup', 'Codex is not installed or not on PATH.') : new ProviderError('other', 'Could not start Codex: ' + e.message)));
      child.stdin.on('error', () => {}); child.stdin.end(full);
      const line = (l) => {
        l = l.trim(); if (!l) return;
        let ev; try { ev = JSON.parse(l); } catch (_) { errTail = (errTail + '\n' + l).slice(-1500); return; }
        if (!ev || typeof ev !== 'object') return;
        if (ev.type === 'item.completed' && ev.item && ev.item.type === 'agent_message' && typeof ev.item.text === 'string') { texts.push(ev.item.text); if (onProgress) onProgress({ text: texts.join('\n\n'), step: 'Codex answered' }); }
        else if (ev.type === 'item.started' && onProgress) onProgress({ text: texts.join('\n\n'), step: 'Codex is working…' });
        else if (ev.type === 'turn.completed' && ev.usage) usage = { in: +ev.usage.input_tokens || 0, out: +ev.usage.output_tokens || 0 };
        else if (ev.type === 'turn.failed') failure = (ev.error && ev.error.message) || ev.message || failure || 'Codex turn failed';
        else if (ev.type === 'error') failure = ev.message || (ev.error && ev.error.message) || failure || 'Codex error';
      };
      child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); } });
      child.stderr.on('data', (d) => { errTail = (errTail + '\n' + String(d).replace(ANSI, '')).slice(-1500); });
      child.on('close', (code) => {
        if (settled) return; if (buf.trim()) line(buf);
        const text = texts.join('\n\n').trim();
        if (text && !failure) return fin(null, { text, usage });
        const c = classifyCodexError(failure || errTail || (code ? 'Codex exited with code ' + code : 'Codex returned no answer'));
        fin(new ProviderError(c.kind, redact(c.message), c.resetAt ? { resetAt: c.resetAt } : undefined));
      });
    });
  }
}

module.exports = { CodexManager, classifyCodexError, installGuide, readAuthFile, killTree, ID_RE };
