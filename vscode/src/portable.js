'use strict';
// Export and import of settings. Never contains API keys, browser logins, Codex sign-ins or the bridge token.
const automation = require('./automation'); const templates = require('./templates'); const { TASK_KINDS, PROVIDERS } = require('./providers/catalog');

function buildBundle({ version, routes, automationCfg, strategy, tmpl, accounts }) {
  const au = JSON.parse(JSON.stringify(automationCfg || {})); if (au.verify) au.verify.confirmed = '';       // a command from a file must be confirmed again
  return { app: 'ai-switchboard', schema: 2, version, exportedAt: new Date().toISOString(), note: 'API keys, browser logins and Codex sign-ins are never exported.', routes, strategy: strategy || 'sticky', automation: au, templates: (tmpl || []).map((t) => ({ name: t.name, prompt: t.prompt, kind: t.kind })), accounts: accounts || [] };
}
// returns what is safe to apply plus human-readable notes
function parseBundle(text, base) {
  let j; try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new Error('This is not a JSON file'); }
  if (!j || j.app !== 'ai-switchboard') throw new Error('Not a Switchboard settings file');
  const notes = []; const out = { routes: {}, strategy: null, automation: null, templates: [], accountsListed: 0 };
  for (const k of Object.keys(j.routes || {})) { if (!TASK_KINDS[k] || !Array.isArray(j.routes[k])) continue; out.routes[k] = j.routes[k].filter((p) => PROVIDERS[p]); }
  if (['sticky', 'round', 'least', 'health'].includes(j.strategy)) out.strategy = j.strategy;
  if (j.automation && typeof j.automation === 'object') { const aj = JSON.parse(JSON.stringify(j.automation)); if (aj.verify) aj.verify.confirmed = ''; out.automation = automation.sanitize(aj, base); if (out.automation.verify.command) notes.push('The check command "' + out.automation.verify.command + '" must be confirmed again before it runs.'); }
  for (const t of Array.isArray(j.templates) ? j.templates.slice(0, 100) : []) { try { const c = templates.clean(Object.assign({}, t, { id: '' })); out.templates.push({ name: c.name, prompt: c.prompt, kind: c.kind }); } catch (_) { /* skip a broken one */ } }
  out.accountsListed = Array.isArray(j.accounts) ? j.accounts.length : 0; if (out.accountsListed) notes.push(out.accountsListed + ' account(s) were listed in the file. Accounts are not imported because keys and logins are never exported; add them again.');
  return { data: out, notes };
}
module.exports = { buildBundle, parseBundle };
