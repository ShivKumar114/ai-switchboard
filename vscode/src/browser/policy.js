'use strict';
// Rules for what the browser agent may do. Pure functions, no VS Code or network.
// The Chrome companion enforces the same hard floor again on its side (chrome/bg/browser.js); a test keeps the two lists equal.
const HARD = {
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

const MODES = {
  step: { label: 'Ask before every action', short: 'Every action needs your OK.' },
  sites: { label: 'Allowed sites only', short: 'Works freely on sites you allow, and asks before anything that sends, buys or deletes.' },
  free: { label: 'Free (time limited)', short: 'Works on any site except the always-blocked ones, without asking. Turns itself off.' },
};
const READ_ONLY = new Set(['snapshot', 'scroll', 'wait', 'find', 'back_read']);
const FREE_MINUTES = [15, 30, 60, 120];

function hardBlock(url) {
  let u; try { u = new URL(String(url)); } catch (e) { return 'Not a web address.'; }
  if (!HARD.schemes.includes(u.protocol)) return 'Browser pages and files are never controlled.';
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if ((h === '127.0.0.1' || h === 'localhost') && u.port && +u.port >= HARD.bridgePorts[0] && +u.port <= HARD.bridgePorts[1]) return 'This is Switchboard\u2019s own connection.';
  for (const s of HARD.hostSuffixes) if (h === s || h.endsWith('.' + s)) return 'Sign-in, payment, banking, password-manager and AI-chat sites are never controlled.';
  const label = h.split('.').slice(0, -1).join('.');
  for (const c of HARD.hostContains) if (label.includes(c)) return 'Banking sites are never controlled.';
  for (const p of HARD.pathPatterns) if (new RegExp(p, 'i').test(u.pathname)) return 'Payment and account-security pages are never controlled.';
  return '';
}

// "https://www.Example.com/path" -> "example.com"; returns '' when it is not a plausible site.
function normHost(v) {
  v = String(v || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[\/?#]/)[0].replace(/^\*\./, '').replace(/^www\./, '').replace(/:\d+$/, '').replace(/\.$/, '');
  return /^([a-z0-9-]+\.)+[a-z]{2,}$|^localhost$|^127\.0\.0\.1$/.test(v) ? v : '';
}
function hostOf(url) { try { return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } }
function hostMatches(url, list) {
  const h = hostOf(url); if (!h) return false;
  return (list || []).some((p) => { const n = normHost(p); return n && (h === n || h.endsWith('.' + n)); });
}
const freeActive = (freeUntil, now) => !!freeUntil && freeUntil > now;

// Decide what to do with one action the AI asked for.
//   in: { mode, action, url (page the action happens on), targetUrl (for open/navigate), element ({name, risky}), allowed[], blocked[], freeUntil, now }
//   out: { verdict: 'allow' | 'confirm' | 'block', reason, offerAllow?: host }
function decide(a) {
  const now = a.now || Date.now(); const url = a.targetUrl || a.url || '';
  const nav = a.action === 'open' || a.action === 'navigate';
  if (nav || url) { const why = hardBlock(url); if (why) return { verdict: 'block', reason: why }; }
  if (url && hostMatches(url, a.blocked)) return { verdict: 'block', reason: 'You blocked this site.' };
  const readOnly = READ_ONLY.has(a.action);
  if (a.mode === 'free') {
    if (!freeActive(a.freeUntil, now)) return { verdict: 'block', reason: 'Free mode is off. Turn it on again to continue.' };
    return { verdict: 'allow', reason: '' };
  }
  if (a.mode === 'step') {
    if (readOnly) return { verdict: 'allow', reason: '' };
    return { verdict: 'confirm', reason: 'You asked to approve every action.' };
  }
  // sites (default)
  if (url && !hostMatches(url, a.allowed)) {
    const h = hostOf(url);
    if (nav) return { verdict: 'confirm', reason: 'This site is not on your allowed list.', offerAllow: h };
    if (readOnly) return { verdict: 'block', reason: 'This site is not on your allowed list.' };
    return { verdict: 'block', reason: 'This site is not on your allowed list.' };
  }
  if (a.action === 'close_tab') return { verdict: 'confirm', reason: 'Closing a tab.' };
  if (a.action === 'click' && a.element && a.element.risky) return { verdict: 'confirm', reason: 'This could send, buy, post or delete something.' };
  if (a.action === 'type' && a.submit && a.element && a.element.risky) return { verdict: 'confirm', reason: 'This could send or submit something.' };
  return { verdict: 'allow', reason: '' };
}

module.exports = { HARD, MODES, READ_ONLY, FREE_MINUTES, hardBlock, normHost, hostOf, hostMatches, freeActive, decide };
