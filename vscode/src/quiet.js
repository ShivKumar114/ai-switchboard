'use strict';
// Quiet hours: windows during which some accounts must not be used. Local time of this computer.
const toMin = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };

// -> epoch ms when the quiet window that is active now ends, or 0 when no window applies to this account right now
function quietUntil(acc, cfg, now = Date.now()) {
  if (!cfg || !cfg.enabled || !cfg.windows || !cfg.windows.length) return 0;
  const d = new Date(now); const cur = d.getHours() * 60 + d.getMinutes(); const dow = d.getDay(); let best = 0;
  for (const w of cfg.windows) {
    if (w.providers && w.providers.length && !w.providers.includes(acc.provider)) continue;
    if (w.kinds && w.kinds.length && !w.kinds.includes(acc.kind)) continue;
    const f = toMin(w.from), t = toMin(w.to); if (f === t) continue;
    let end = 0;
    if (f < t) { if (w.days.includes(dow) && cur >= f && cur < t) end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, t).getTime(); }
    else {                                                       // crosses midnight: the window belongs to the day it starts on
      if (w.days.includes(dow) && cur >= f) end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, t).getTime();
      else if (w.days.includes((dow + 6) % 7) && cur < t) end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, t).getTime();
    }
    if (end > best) best = end;
  }
  return best;
}
const describe = (w) => (w.label ? w.label + ': ' : '') + w.from + '-' + w.to + ' ' + (w.days.length === 7 ? 'every day' : w.days.map((x) => 'SMTWTFS'[x] + (x === 2 || x === 4 ? '' : '')).join('')) + (w.providers.length ? ' (' + w.providers.join(', ') + ')' : '') + (w.kinds.length ? ' [' + w.kinds.join('/') + ']' : '');
module.exports = { quietUntil, describe };
