'use strict';
const crypto = require('crypto');

const uid = (p = 'id') => p + '_' + crypto.randomBytes(6).toString('hex');
const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
});
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const estTokens = (s) => Math.ceil(String(s || '').length / 4);
const todayKey = (t = Date.now()) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function maskKey(k) {
  k = String(k || '');
  if (!k) return '';
  if (k.length <= 10) return '*'.repeat(k.length);
  return k.slice(0, 4) + '…' + k.slice(-4);
}

// Remove anything that looks like a secret before it reaches logs or the UI.
function redact(s) {
  return String(s == null ? '' : s)
    .replace(/\b(sk-[A-Za-z0-9_\-]{12,})/g, 'sk-…')
    .replace(/\b(AIza[0-9A-Za-z_\-]{20,})/g, 'AIza…')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, '$1…')
    .replace(/([?&]key=)[^&\s]+/gi, '$1…')
    .replace(/(x-api-key["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-]{8,}/gi, '$1…');
}

// "reset at 22:30", "try again at 3:15 PM", "try again at Jul 3rd", "try again in 5 hours / 2 days", "retry in 90 seconds" -> epoch ms (0 if not found)
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function parseResetTime(text, now = Date.now()) {
  const s = String(text || '');
  // calendar date, optional time: "try again at Jul 3rd", "resets on July 3, 2027 at 2:15 PM"
  let m = s.match(/(?:reset|resets|resetting|available again|try again|retry)[^0-9A-Za-z]{0,6}(?:\b(?:at|on|after|by)\b)?[^0-9A-Za-z]{0,3}(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?(?:,?\s*(?:at\s*)?(\d{1,2}):(\d{2})\s*(am|pm)?)?/i);
  if (m) {
    const d = new Date(now); let y = m[3] ? +m[3] : d.getFullYear(); let hh = 0, mm = 0;
    if (m[4]) { hh = +m[4]; mm = +m[5]; if (m[6]) { const pm = m[6].toLowerCase() === 'pm'; hh = (hh % 12) + (pm ? 12 : 0); } }
    let t = new Date(y, MONTHS[m[1].toLowerCase()], +m[2], hh, mm, 0, 0);
    if (!m[3] && t.getTime() < now - 36e5) t = new Date(y + 1, t.getMonth(), t.getDate(), hh, mm, 0, 0);
    if (!Number.isNaN(t.getTime())) return t.getTime();
  }
  m = s.match(/(?:reset|resets|resetting|available again|try again|retry)[^0-9]{0,24}(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (m) {
    let hh = +m[1]; if (m[3]) { hh = (hh % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0); }
    const d = new Date(now); d.setHours(hh, +m[2], 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  m = s.match(/\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,]*(?:and\s+)?)+)/i);
  if (m) {
    let ms = 0; const re = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi; let p;
    while ((p = re.exec(m[1]))) { const u = p[2][0].toLowerCase(); ms += parseFloat(p[1]) * (u === 'd' ? 864e5 : u === 'h' ? 3600e3 : u === 'm' ? 60e3 : 1e3); }
    if (ms > 0) return now + Math.round(ms);
  }
  return 0;
}

function fmtDur(ms) {
  ms = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(ms / 3600), m = Math.floor((ms % 3600) / 60), s = ms % 60;
  return h ? h + 'h ' + String(m).padStart(2, '0') + 'm' : m ? m + 'm ' + String(s).padStart(2, '0') + 's' : s + 's';
}

class ProviderError extends Error {
  // kind: auth | limit | refused | context | timeout | network | server | login | cancelled | other
  constructor(kind, message, extra = {}) { super(message); this.name = 'ProviderError'; this.kind = kind; Object.assign(this, extra); }
}

// A chat page can leak a code block's toolbar ("js / Copy / Download") into the copied text. Remove it, and put back an opening fence that went missing with it.
function stripToolbarNoise(text) {
  return String(text || '').replace(/^[ \t]*([\w+#.-]{1,15})[ \t]*\n+[ \t]*Copy(?: code)?[ \t]*\n+(?:[ \t]*(?:Download|Edit|Run)[ \t]*\n+)*/gim, (m, lang, off, all) => {
    const rest = all.slice(off + m.length); const fences = (rest.match(/^```/gm) || []).length;
    return fences % 2 === 1 ? '```' + lang.toLowerCase() + '\n' : '';
  });
}
module.exports = { uid, sleep, clamp, estTokens, todayKey, maskKey, redact, parseResetTime, fmtDur, ProviderError, stripToolbarNoise };
