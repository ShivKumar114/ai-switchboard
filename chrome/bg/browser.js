// Browser control: lets the AI Switchboard agent (or you, from VS Code) look at and operate tabs in this browser.
// Safety here is enforced in the browser itself, whatever VS Code asks for:
//   - nothing runs until you grant site access in Chrome (the grant is Chrome's own permission prompt);
//   - only tabs Switchboard opened, or that you adopted, can be controlled (they sit in a "Switchboard" tab group);
//   - a fixed list of pages is never touched (bank, payment, sign-in, password manager, browser pages, ...);
//   - password and card fields are never typed into or read;
//   - Stop (here, in the popup, or on the page) halts everything until you resume.
const SB_HARD = {
  schemes: ['http:', 'https:'],
  hostSuffixes: [
    'accounts.google.com', 'myaccount.google.com', 'pay.google.com', 'payments.google.com', 'chromewebstore.google.com', 'chrome.google.com',
    'login.microsoftonline.com', 'login.live.com', 'account.microsoft.com', 'appleid.apple.com', 'id.apple.com',
    'paypal.com', 'stripe.com', 'razorpay.com', 'paytm.com', 'phonepe.com', 'wise.com', 'venmo.com', 'cash.app', 'coinbase.com', 'binance.com',
    'onlinesbi.sbi', 'onlinesbi.com', 'hdfcbank.com', 'icicibank.com', 'axisbank.com', 'kotak.com', 'chase.com', 'wellsfargo.com', 'citi.com', 'hsbc.com',
    '1password.com', 'bitwarden.com', 'lastpass.com', 'dashlane.com', 'keepersecurity.com',
    'chat.deepseek.com', 'claude.ai', 'chatgpt.com', 'gemini.google.com',
  ],
  hostContains: ['bank'],
  pathPatterns: ['/(checkout|payments?|pay|billing|netbanking|net-banking|internet-?banking|wallet|upi)(/|$|\\?|#)', '/(change|reset)-?password', '/account/security'],
  bridgePorts: [47821, 47830],
};
function sbHardBlock(url) {
  let u; try { u = new URL(String(url)); } catch (e) { return 'Not a web address.'; }
  if (!SB_HARD.schemes.includes(u.protocol)) return 'Browser pages and files are never controlled.';
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if ((h === '127.0.0.1' || h === 'localhost') && u.port && +u.port >= SB_HARD.bridgePorts[0] && +u.port <= SB_HARD.bridgePorts[1]) return 'This is Switchboard\u2019s own connection.';
  for (const s of SB_HARD.hostSuffixes) if (h === s || h.endsWith('.' + s)) return 'Sign-in, payment, banking, password-manager and AI-chat sites are never controlled.';
  const label = h.split('.').slice(0, -1).join('.');
  for (const c of SB_HARD.hostContains) if (label.includes(c)) return 'Banking sites are never controlled.';
  for (const p of SB_HARD.pathPatterns) if (new RegExp(p, 'i').test(u.pathname)) return 'Payment and account-security pages are never controlled.';
  return '';
}

const SBB = { killed: false, loaded: false, owned: new Set(), recent: [], note: '' };
async function sbbLoad() {
  if (SBB.loaded) return; SBB.loaded = true;
  try { const l = await chrome.storage.local.get(['browserKilled']); SBB.killed = !!l.browserKilled; } catch (e) {}
  try { const s = await chrome.storage.session.get(['browserOwned']); SBB.owned = new Set(Array.isArray(s.browserOwned) ? s.browserOwned : []); } catch (e) {}
}
const sbbSaveOwned = () => { try { chrome.storage.session.set({ browserOwned: [...SBB.owned] }); } catch (e) {} };
function sbbErr(kind, message, extra) { const e = new Error(message); e.kind = kind; if (extra) Object.assign(e, extra); return e; }

async function sbbSetKilled(v, why) {
  await sbbLoad(); SBB.killed = !!v; SBB.note = v ? (why || 'Stopped') : '';
  try { await chrome.storage.local.set({ browserKilled: SBB.killed }); } catch (e) {}
  sbLog(v ? 'warn' : 'info', 'browser control ' + (v ? 'STOPPED: ' + (why || '') : 'resumed'));
  if (v) for (const id of SBB.owned) { try { chrome.tabs.sendMessage(id, { type: 'SB_BROWSER_BANNER_OFF' }).catch(() => {}); chrome.scripting.executeScript({ target: { tabId: id }, func: () => window.__sbAgent && window.__sbAgent.banner(false) }).catch(() => {}); } catch (e) {} }
}
async function sbbRate() {
  const now = Date.now(); SBB.recent = SBB.recent.filter((t) => now - t < 60000);
  if (SBB.recent.length >= 120) throw sbbErr('other', 'Too many browser actions in one minute. Stopped to be safe.'); SBB.recent.push(now);
}
async function sbbAccess(url) {
  const o = new URL(url).origin + '/*';
  const ok = await chrome.permissions.contains({ origins: [o] }).catch(() => false);
  if (!ok) throw sbbErr('other', 'Chrome has not been given access to ' + new URL(url).host + '. Open the Switchboard control center, then Browser control, and allow it.', { needsPermission: new URL(url).origin });
}
async function sbbGuard(tabId, { needOwned = true } = {}) {
  await sbbLoad();
  if (SBB.killed) throw sbbErr('stopped', 'Browser control is stopped. Press Resume to use it again.');
  await sbbRate();
  let tab; try { tab = await chrome.tabs.get(tabId); } catch (e) { throw sbbErr('other', 'That tab is closed.'); }
  const url = tab.url || tab.pendingUrl || '';
  const why = sbHardBlock(url); if (why) { SBB.owned.delete(tabId); sbbSaveOwned(); throw sbbErr('refused', why + ' (' + (url.slice(0, 60) || 'blank tab') + ')'); }
  if (needOwned && !SBB.owned.has(tabId)) throw sbbErr('other', 'That tab is not under Switchboard\u2019s control. Open it from Switchboard, or press Adopt on it first.');
  await sbbAccess(url);
  return tab;
}
async function sbbInject(tabId) { await chrome.scripting.executeScript({ target: { tabId }, files: ['page_agent.js'] }); }
async function sbbCall(tabId, fn, args) {
  await sbbInject(tabId);
  const r = await chrome.scripting.executeScript({ target: { tabId }, func: async (f, a) => { try { return { ok: true, v: await window.__sbAgent[f](a) }; } catch (e) { return { ok: false, m: String(e && e.message || e) }; } }, args: [fn, args || {}] });
  const x = r && r[0] && r[0].result; if (!x) throw sbbErr('other', 'The page did not answer.'); if (!x.ok) throw sbbErr('other', x.m); return x.v;
}
async function sbbSettle(tabId, ms = 8000) {
  const end = Date.now() + ms; await sbSleep(250);
  while (Date.now() < end) { let t; try { t = await chrome.tabs.get(tabId); } catch (e) { return; } if (t.status === 'complete') break; await sbSleep(150); }
  await sbSleep(200);
}
async function sbbRecheck(tabId) {   // after anything that can navigate, make sure we did not land on a forbidden page
  try { const t = await chrome.tabs.get(tabId); const why = sbHardBlock(t.url || ''); if (why) { SBB.owned.delete(tabId); sbbSaveOwned(); return { blocked: why }; } } catch (e) {}
  return null;
}
async function sbbOwn(tabId) {
  SBB.owned.add(tabId); sbbSaveOwned();
  try { const gid = await chrome.tabs.group({ tabIds: [tabId], groupId: SBB.groupId > 0 ? SBB.groupId : undefined }).catch(async () => chrome.tabs.group({ tabIds: [tabId] })); SBB.groupId = gid; await chrome.tabGroups.update(gid, { title: 'Switchboard', color: 'blue' }); } catch (e) {}
}
const sbbTabInfo = (t) => ({ id: t.id, windowId: t.windowId, title: String(t.title || '').slice(0, 100), url: String(t.url || t.pendingUrl || '').slice(0, 300), active: !!t.active, owned: SBB.owned.has(t.id), blocked: sbHardBlock(t.url || t.pendingUrl || '') || '' });

SB_CMDS.browser_state = async () => {
  await sbbLoad();
  const all = await chrome.permissions.contains({ origins: ['<all_urls>'] }).catch(() => false);
  const perms = await chrome.permissions.getAll().catch(() => ({ origins: [] }));
  const origins = (perms.origins || []).filter((o) => !/deepseek|claude\.ai|chatgpt|openai|gemini|127\.0\.0\.1|localhost/.test(o) || o === '<all_urls>');
  return { killed: SBB.killed, note: SBB.note, allSites: all, origins, owned: SBB.owned.size, version: SB_VERSION };
};
SB_CMDS.browser_tabs = async ({ all = false } = {}) => {
  await sbbLoad(); const tabs = await chrome.tabs.query({}); const keep = tabs.filter((t) => all || SBB.owned.has(t.id)).slice(0, 60);
  return { tabs: keep.map(sbbTabInfo), killed: SBB.killed };
};
SB_CMDS.browser_open = async ({ url, background = false }) => {
  await sbbLoad(); if (SBB.killed) throw sbbErr('stopped', 'Browser control is stopped. Press Resume to use it again.');
  await sbbRate(); url = String(url || '').trim(); if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const why = sbHardBlock(url); if (why) throw sbbErr('refused', why); await sbbAccess(url);
  const tab = await chrome.tabs.create({ url, active: !background }); await sbbOwn(tab.id); await sbbSettle(tab.id);
  const after = await sbbRecheck(tab.id); const t = await chrome.tabs.get(tab.id);
  return { tab: sbbTabInfo(t), blocked: after && after.blocked };
};
SB_CMDS.browser_adopt = async ({ tabId }) => {
  await sbbLoad(); if (SBB.killed) throw sbbErr('stopped', 'Browser control is stopped.');
  const t = await chrome.tabs.get(+tabId).catch(() => null); if (!t) throw sbbErr('other', 'That tab is closed.');
  const why = sbHardBlock(t.url || ''); if (why) throw sbbErr('refused', why); await sbbAccess(t.url); await sbbOwn(t.id); return { tab: sbbTabInfo(await chrome.tabs.get(t.id)) };
};
SB_CMDS.browser_release = async ({ tabId }) => {
  await sbbLoad(); SBB.owned.delete(+tabId); sbbSaveOwned(); try { await chrome.tabs.ungroup([+tabId]); } catch (e) {}
  try { await chrome.scripting.executeScript({ target: { tabId: +tabId }, func: () => window.__sbAgent && window.__sbAgent.banner(false) }); } catch (e) {}
  return { message: 'Released' };
};
SB_CMDS.browser_close = async ({ tabId }) => { await sbbGuard(+tabId); await chrome.tabs.remove(+tabId); SBB.owned.delete(+tabId); sbbSaveOwned(); return { message: 'Closed' }; };
SB_CMDS.browser_activate = async ({ tabId }) => { const t = await sbbGuard(+tabId); await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }).catch(() => {}); return { tab: sbbTabInfo(await chrome.tabs.get(t.id)) }; };
SB_CMDS.browser_nav = async ({ tabId, url, action }) => {
  const t = await sbbGuard(+tabId);
  if (url) { url = String(url).trim(); if (!/^https?:\/\//i.test(url)) url = 'https://' + url; const why = sbHardBlock(url); if (why) throw sbbErr('refused', why); await sbbAccess(url); await chrome.tabs.update(t.id, { url }); }
  else if (action === 'back') await chrome.tabs.goBack(t.id); else if (action === 'forward') await chrome.tabs.goForward(t.id); else if (action === 'reload') await chrome.tabs.reload(t.id); else throw sbbErr('other', 'Nothing to do.');
  await sbbSettle(t.id); const after = await sbbRecheck(t.id); const n = await chrome.tabs.get(t.id);
  return { tab: sbbTabInfo(n), blocked: after && after.blocked };
};
SB_CMDS.browser_snapshot = async ({ tabId }) => {
  const t = await sbbGuard(+tabId); await sbbCall(t.id, 'banner', { on: true });
  const s = await sbbCall(t.id, 'snapshot', {}); const why = sbHardBlock(s.url); if (why) throw sbbErr('refused', why);
  if (s.paymentFields) { s.elements = []; s.text = ''; s.note = 'This looks like a payment page. Nothing on it is shown or controlled.'; }
  return s;
};
SB_CMDS.browser_act = async ({ tabId, action, args }) => {
  const t = await sbbGuard(+tabId);
  const map = { click: 'click', type: 'type', select: 'select', scroll: 'scroll', key: 'key', wait: 'wait', find: 'find' };
  if (!map[action]) throw sbbErr('other', 'Unknown action ' + String(action).slice(0, 20));
  await sbbCall(t.id, 'banner', { on: true, text: 'AI Switchboard is controlling this tab' });
  const r = await sbbCall(t.id, map[action], args || {});
  if (['click', 'type', 'key'].includes(action)) await sbbSettle(t.id, 6000);
  const after = await sbbRecheck(t.id); const n = await chrome.tabs.get(t.id);
  return Object.assign({}, r, { url: String(n.url || '').slice(0, 300), title: String(n.title || '').slice(0, 100), blocked: after && after.blocked });
};
SB_CMDS.browser_screenshot = async ({ tabId }) => {
  const t = await sbbGuard(+tabId); await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }).catch(() => {}); await sbSleep(250);
  const s = await sbbCall(t.id, 'snapshot', {}); if (s.paymentFields || s.hasPassword) throw sbbErr('refused', 'Screenshots are not taken of pages with password or payment fields.');
  return { image: await chrome.tabs.captureVisibleTab(t.windowId, { format: 'jpeg', quality: 55 }) };
};
SB_CMDS.browser_kill = async ({ why } = {}) => { await sbbSetKilled(true, why || 'Stopped'); return { message: 'Browser control stopped', killed: true }; };
SB_CMDS.browser_resume = async () => { await sbbSetKilled(false); return { message: 'Browser control resumed', killed: false }; };
SB_CMDS.browser_open_options = async () => { chrome.runtime.openOptionsPage(); return { message: 'Opened' }; };

// A page that Switchboard controls may open new tabs or navigate. New tabs it opens join the group; forbidden pages leave it.
chrome.tabs.onCreated.addListener(async (t) => { await sbbLoad(); if (t.openerTabId && SBB.owned.has(t.openerTabId) && !SBB.killed) { const why = sbHardBlock(t.pendingUrl || t.url || 'about:blank'); if (!why || /^about:blank$|^$/.test(t.pendingUrl || t.url || '')) await sbbOwn(t.id); } });
chrome.tabs.onUpdated.addListener(async (id, info) => { if (!info.url) return; await sbbLoad(); if (SBB.owned.has(id) && sbHardBlock(info.url)) { SBB.owned.delete(id); sbbSaveOwned(); sbLog('warn', 'tab left Switchboard control: page is not allowed'); } });
chrome.tabs.onRemoved.addListener(async (id) => { await sbbLoad(); if (SBB.owned.delete(id)) sbbSaveOwned(); });
