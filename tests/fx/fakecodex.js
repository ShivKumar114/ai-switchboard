#!/usr/bin/env node
// Stand-in for the Codex CLI, driven by FAKE_CODEX_DIR/plan.json. Records every call in calls.jsonl.
// plan.json: { accounts: { "<email>": { mode, text, msg } }, logins: ["a@x.com", ...] (queue), version }
const fs = require('fs'), path = require('path');
const dir = process.env.FAKE_CODEX_DIR; const args = process.argv.slice(2); const home = process.env.CODEX_HOME || '';
const plan = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')); } catch (_) { return {}; } };
const rec = (o) => fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(Object.assign({ args, home, hasApiKeyEnv: !!(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY), cfg: home && fs.existsSync(path.join(home, 'config.toml')) ? fs.readFileSync(path.join(home, 'config.toml'), 'utf8') : '' }, o)) + '\n');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (email, plan, acct) => b64({ alg: 'none' }) + '.' + b64({ email, 'https://api.openai.com/auth': { chatgpt_plan_type: plan, chatgpt_account_id: acct } }) + '.sig';
const emailOf = () => { try { const a = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')); return JSON.parse(Buffer.from(a.tokens.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()).email; } catch (_) { return ''; } };
if (args[0] === '--version') { console.log('codex-cli ' + (plan().version || '0.99.1')); process.exit(0); }
if (args[0] === 'login') {
  rec({ kind: 'login' }); const p = plan(); const q = p.logins || []; const email = q.shift(); fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(Object.assign(p, { logins: q })));
  if (!email) { console.error('Error: address already in use 127.0.0.1:1455'); process.exit(1); }
  if (email === '__hang__') { console.log('Open https://auth.openai.com/oauth/authorize?state=zz'); setInterval(() => {}, 1000); return; }
  if (args[1] === '--device-auth') console.log('Open https://auth.openai.com/codex/device and enter code ABCD-12345');
  else console.log('If your browser did not open, visit https://auth.openai.com/oauth/authorize?client_id=x&state=y');
  setTimeout(() => {
    const [em, planName = 'plus', acct = 'acct-' + em] = email.split('|');
    fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt(em, planName, acct), access_token: 'SECRET-ACCESS', refresh_token: 'SECRET-REFRESH', account_id: acct }, last_refresh: new Date().toISOString() }));
    console.log('Successfully logged in'); process.exit(0);
  }, 300); return;
}
if (args[0] === 'exec') {
  let input = ''; process.stdin.on('data', (d) => { input += d; }); process.stdin.on('end', () => {
    const email = emailOf(); const a = (plan().accounts || {})[email] || (plan().accounts || {})['*'] || { mode: 'ok' };
    rec({ kind: 'exec', email, input }); const out = (o) => console.log(JSON.stringify(o));
    if (!email) { console.error('Not logged in. Please log in again.'); process.exit(1); }
    if (a.mode === 'slow') { out({ type: 'thread.started', thread_id: 't' }); setInterval(() => {}, 1000); return; }
    if (a.mode === 'crash') { console.error('panic: boom'); process.exit(101); }
    out({ type: 'thread.started', thread_id: 't' }); out({ type: 'turn.started' });
    if (a.mode === 'limit') { out({ type: 'error', message: a.msg || "You've hit your usage limit. Upgrade to Plus to continue using Codex or try again at Jul 3rd." }); out({ type: 'turn.failed', error: { message: a.msg || "You've hit your usage limit. Upgrade to Plus to continue using Codex or try again at Jul 3rd." } }); process.exit(1); }
    if (a.mode === 'expired') { out({ type: 'error', message: 'unexpected status 401 Unauthorized: token_expired' }); out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }); process.exit(1); }
    if (a.mode === 'garbage') { console.log('not json at all'); process.exit(0); }
    out({ type: 'item.started', item: { type: 'command_execution' } });
    out({ type: 'item.completed', item: { type: 'agent_message', text: a.text || ('answer from ' + email + ' | ' + input.split('\n').slice(-1)[0].slice(0, 40)) } });
    out({ type: 'turn.completed', usage: { input_tokens: 11, output_tokens: 7 } }); process.exit(0);
  }); return;
}
console.error('unknown command ' + args.join(' ')); process.exit(2);
