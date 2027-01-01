// Shared chat-site driver. Each provider file registers a small definition (selectors + detectors);
// this file runs the common flow: login check -> type prompt -> send -> confirm sent -> wait until the answer is complete.
(function () {
  if (window.SBX) return;
  const defs = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const list = (sels) => [].concat(sels || []);
  function q1(sels, root) { for (const s of list(sels)) { try { const el = [...(root || document).querySelectorAll(s)].find(visible); if (el) return el; } catch (e) {} } return null; }
  function qa(sels, root) { for (const s of list(sels)) { try { const els = [...(root || document).querySelectorAll(s)]; if (els.length) return els; } catch (e) {} } return []; }
  async function waitFor(fn, ms, step) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(step || 250); } return fn(); }
  const bodyText = () => (document.body ? document.body.innerText || '' : '');
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  class SBError extends Error { constructor(kind, message, extra) { super(message); this.kind = kind; Object.assign(this, extra || {}); } }

  // "reset at 5:30 PM", "try again in 3 hours", "resets on Dec 26, 2026 at 22:30"
  function parseReset(text, now) {
    now = now || Date.now(); const t = String(text || '');
    let m = t.match(/(?:in|after|within)\s+(?:about\s+)?(\d+)\s*(hour|hr|minute|min)s?/i);
    if (m) { const n = +m[1]; return now + n * (/^h/i.test(m[2]) ? 3600000 : 60000); }
    m = t.match(/([A-Za-z]{3,9}\.? \d{1,2},? \d{4})\s*(?:at|,)?\s*(\d{1,2}:\d{2})\s*(AM|PM)?/i);
    if (m) { const d = Date.parse(m[1] + ' ' + m[2] + (m[3] ? ' ' + m[3] : '')); if (d && d > now) return d; }
    m = t.match(/(?:at|after|by)\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b/i) || t.match(/(?:at|after|by)\s+(\d{1,2}):(\d{2})\b/);
    if (m) {
      let h = +m[1]; const mi = +(m[2] || 0); const ap = m[3] && m[3].toUpperCase();
      if (ap === 'PM' && h < 12) h += 12; if (ap === 'AM' && h === 12) h = 0;
      const d = new Date(now); d.setHours(h, mi, 0, 0); if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    return 0;
  }

  const LIMIT_RE = /(usage limit|rate limit|reached (?:the |your |our )?(?:message |daily |free |usage )?(?:limit|cap)|hit (?:the |your )?(?:free plan )?limit|limit (?:reached|exceeded)|too many requests|exceeded (?:the |your )?(?:limit|quota)|quota (?:exceeded|reached)|come back (?:after|later)|try again (?:after|in|later))/i;
  const REFUSE_RE = /^(?:i(?:'| a)m sorry,? (?:but )?i (?:can(?:'|no)t|am unable|won't)|i can(?:'|no)t (?:help|assist|comply)|sorry,? (?:but )?i can(?:'|no)t|i(?:'| a)m not able to (?:help|assist)|that(?:'s| is) beyond my current scope|let(?:'|’)s talk about something else)/i;
  const CONTEXT_RE = /(message is too long|prompt is too long|too much text|input is too long|exceeds the (?:maximum )?(?:length|context)|conversation is too long)/i;

  // ---- input handling ----
  function isTextarea(el) { return el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'); }
  function currentText(el) { return isTextarea(el) ? el.value || '' : el.innerText || el.textContent || ''; }
  async function setPrompt(el, text) {
    el.focus(); await sleep(100);
    if (isTextarea(el)) {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return norm(currentText(el)).length >= norm(text).length * 0.97;
    }
    const sel = window.getSelection(); const r = document.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r);
    try { document.execCommand('delete'); } catch (e) {}
    const ok = () => norm(currentText(el)).length >= norm(text).length * 0.97;
    try {   // 1) paste event: fast for big prompts, handled by ProseMirror/Quill as plain text
      const dt = new DataTransfer(); dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) {}
    await sleep(350); if (ok()) return true;
    try { el.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, text); } catch (e) {}   // 2) insertText
    await sleep(350); if (ok()) return true;
    try { el.textContent = text; el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })); } catch (e) {}   // 3) last resort
    await sleep(350); return ok();
  }
  function click(el) {
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
  }
  const enabled = (b) => b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !/\bdisabled\b/.test(String(b.className || ''));

  // ---- self-healing fallbacks: used only when the provider-specific selectors find nothing ----
  function areaScore(el) { const r = el.getBoundingClientRect(); return r.width * Math.max(r.height, 24) * (r.top > innerHeight * 0.35 ? 1.5 : 1); }
  function fbInput() {
    const c = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')].filter(visible).filter((e) => !e.closest('[aria-hidden="true"]') && !e.readOnly && e.getAttribute('aria-readonly') !== 'true');
    c.sort((a, b) => areaScore(b) - areaScore(a)); return c[0] || null;
  }
  function fbSend(box) {
    if (!box) return null; let node = box;
    for (let i = 0; i < 7 && node; i++, node = node.parentElement) {
      const btns = [...node.querySelectorAll('button, [role="button"]')].filter((b) => visible(b) && !b.contains(box) && !/attach|upload|mic|voice|dictat|search|think|reason|tools|model|clear|close|cancel|stop|copy|new chat|menu|more/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.getAttribute('data-testid') || '')));
      if (!btns.length) continue;
      const named = btns.filter((b) => /send|submit|ask|arrow|up|go|run/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.getAttribute('data-testid') || '') + ' ' + (b.type === 'submit' ? 'submit' : '')));
      const pick = named.length ? named[named.length - 1] : btns.filter((b) => b.querySelector('svg, img')).pop();
      if (pick) return pick;
    }
    return null;
  }
  function fbAssistant(head) {
    const sel = '[class*="markdown"], [class*="prose"], [class*="response"], [class*="answer"], [class*="message"], [data-testid*="message"], [data-message-author-role], article, [role="article"]';
    let c = [...document.querySelectorAll(sel)].filter(visible).filter((el) => !el.closest('textarea, [contenteditable="true"], form, [role="textbox"]'));
    c = c.filter((el) => { const t = norm(el.innerText); return t.length > 0 && !(head && t.includes(head)); });
    return c.filter((el) => !c.some((o) => o !== el && el.contains(o)));
  }

  async function run(provider, job, emit, ctl) {
    const def = defs[provider]; if (!def) throw new SBError('other', 'No adapter for ' + provider);
    const cancelled = () => { if (ctl.cancelled) throw new SBError('cancelled', 'Cancelled'); };
    const t0 = Date.now(); const cap = Math.max(30000, (job.timeoutMs || 240000) - 8000);
    const step = (s, extra) => emit(Object.assign({ step: s }, extra || {}));

    step('Looking for the chat box');
    let usedFb = false;
    const findInput = () => q1(def.input) || (Date.now() - t0 > 6000 ? (() => { const f = fbInput(); if (f && !usedFb) { usedFb = true; step('Using generic chat-box detection (page layout changed?)'); } return f; })() : null);
    const input = await waitFor(() => { cancelled(); return findInput(); }, 40000);
    if (!input) {
      if (def.loggedOut && def.loggedOut()) throw new SBError('login', def.name + ' is not logged in on this browser');
      const lim = def.limit ? def.limit() : null; if (lim) throw new SBError('limit', lim.text, { resetAt: lim.resetAt });
      throw new SBError('other', 'Chat box not found on ' + def.name + ' (page layout may have changed). Page says: "' + norm(bodyText()).slice(-140) + '"');
    }
    if (def.loggedOut && def.loggedOut()) throw new SBError('login', def.name + ' is not logged in on this browser');
    await sleep(def.settleMs || 1200); cancelled();

    const head = norm(job.prompt).slice(0, 50);
    const nodesOf = () => { const n = def.assistantNodes(); return n.length ? n : fbAssistant(head); };
    const textOf = (el) => (window.SBMD && window.SBMD.toMarkdown ? window.SBMD.toMarkdown(el) : el.innerText);
    const before = { n: nodesOf().length, last: nodesOf().length ? textOf(nodesOf().slice(-1)[0]) : '', users: def.userNodes ? def.userNodes().length : -1 };
    const sent = () => nodesOf().length > before.n || (def.generating && def.generating()) || (def.userNodes && def.userNodes().length > before.users) || (job.prompt.length < 4000 && norm(currentText(findInput() || input)).length < 4);

    let ok = false;
    for (let n = 1; n <= 3 && !ok; n++) {
      cancelled();
      const box = findInput() || input;
      step('Typing the prompt (try ' + n + ')');
      if (!(await setPrompt(box, job.prompt))) { await sleep(500); continue; }
      await sleep(600);
      step('Sending (try ' + n + ')');
      const btn = await waitFor(() => { const b = q1(def.send) || fbSend(box); return enabled(b) ? b : null; }, 6000);
      if (btn) click(btn);
      else { try { await chrome.runtime.sendMessage({ type: 'SB_ENTER' }); } catch (e) {} }
      ok = !!(await waitFor(sent, 9000, 300));
      if (!ok && btn) { try { await chrome.runtime.sendMessage({ type: 'SB_ENTER' }); } catch (e) {} ok = !!(await waitFor(sent, 6000, 300)); }
      if (!ok) { const lim = def.limit ? def.limit() : null; if (lim) throw new SBError('limit', lim.text, { resetAt: lim.resetAt }); }
    }
    if (!ok) throw new SBError('other', 'The prompt could not be sent on ' + def.name + '. Page says: "' + norm(bodyText()).slice(-140) + '"');

    step('Waiting for the answer');
    let text = '', lastChange = Date.now(), stableSince = Date.now(), lastEmit = 0;
    const stableMs = def.stableMs || 2200;
    while (Date.now() - t0 < cap) {
      await sleep(300); cancelled();
      const nodes = nodesOf();
      const fresh = nodes.length > before.n || (nodes.length && textOf(nodes[nodes.length - 1]) !== before.last);
      const cur = fresh && nodes.length ? textOf(nodes[nodes.length - 1]) : '';
      const gen = def.generating ? !!def.generating() : false;
      if (cur !== text) { text = cur; lastChange = Date.now(); stableSince = Date.now(); }
      if (Date.now() - lastEmit > 700 && text) { lastEmit = Date.now(); emit({ step: 'Answer streaming', text }); }

      if (def.loggedOut && !text && def.loggedOut()) throw new SBError('login', def.name + ' logged out while waiting');
      if (!text) {
        const lim = def.limit ? def.limit() : null; if (lim) throw new SBError('limit', lim.text, { resetAt: lim.resetAt });
        const err = def.errorText ? def.errorText() : '';
        if (err) throw new SBError(CONTEXT_RE.test(err) ? 'context' : 'other', err);
        if (CONTEXT_RE.test(bodyText().slice(-1500))) throw new SBError('context', 'The site says the message is too long');
      }
      const genStuck = gen && Date.now() - lastChange > 25000;   // a 'generating' marker that never clears must not hang the job
      if (text && (!gen || genStuck) && Date.now() - stableSince >= stableMs) {
        const lim = def.limit ? def.limit() : null;
        if (lim && text.length < 400) throw new SBError('limit', lim.text, { resetAt: lim.resetAt });
        if (text.length < 500 && REFUSE_RE.test(norm(text))) throw new SBError('refused', norm(text).slice(0, 200));
        step('Done'); return text;
      }
      if (text && gen && !genStuck) stableSince = Date.now();   // still generating: not complete yet
      if (Date.now() - lastChange > (def.stallMs || 60000)) throw new SBError('timeout', 'No new text for ' + Math.round((def.stallMs || 60000) / 1000) + 's on ' + def.name + '. Page says: "' + norm(bodyText()).slice(-140) + '"');
    }
    if (text) throw new SBError('timeout', 'The answer did not finish in time (got ' + text.length + ' characters)', { partial: text });
    throw new SBError('timeout', 'No answer from ' + def.name + ' in time');
  }

  function probe(provider) {
    const def = defs[provider]; if (!def) return null;
    const inp = q1(def.input); const fi = inp ? null : fbInput(); const snd = q1(def.send); const fs = !snd && (inp || fi) ? fbSend(inp || fi) : null;
    const an = def.assistantNodes(); const fa = an.length ? [] : fbAssistant('');
    return { name: def.name, host: location.host, path: location.pathname, loggedOut: !!(def.loggedOut && def.loggedOut()), input: { found: !!(inp || fi), via: inp ? 'selector' : fi ? 'fallback' : 'none' }, send: { found: !!(snd || fs), via: snd ? 'selector' : fs ? 'fallback' : 'none' }, assistant: { count: an.length || fa.length, via: an.length ? 'selector' : fa.length ? 'fallback' : 'none' }, generating: !!(def.generating && def.generating()), limit: !!(def.limit && def.limit()) };
  }
  window.SBX = { probe, defs, register: (p, d) => { defs[p] = d; }, run, helpers: { q1, qa, sleep, visible, norm, bodyText, parseReset, LIMIT_RE, SBError, waitFor }, parseReset };
  window.__sbCtl = window.__sbCtl || { cancelled: false };

  // message entry point (background -> page)
  if (!window.__sbListener) {
    window.__sbListener = true;
    chrome.runtime.onMessage.addListener((msg, _s, reply) => {
      if (!msg) return;
      if (msg.type === 'SB_CANCEL') { window.__sbCtl.cancelled = true; return; }
      if (msg.type === 'SB_PROBE') { try { reply(window.SBX.probe(msg.provider)); } catch (e) { reply(null); } return; }
      if (msg.type !== 'SB_ASK') return;
      window.__sbCtl = { cancelled: false };
      const ctl = window.__sbCtl;
      const emit = (p) => { try { chrome.runtime.sendMessage({ type: 'SB_PROGRESS', jobId: msg.job.id, step: p.step || '', text: p.text || '' }); } catch (e) {} };
      reply({ started: true });
      run(msg.provider, msg.job, emit, ctl).then((text) => {
        const md = text;
        chrome.runtime.sendMessage({ type: 'SB_RESULT', jobId: msg.job.id, ok: true, text: md });
      }).catch((e) => {
        chrome.runtime.sendMessage({ type: 'SB_RESULT', jobId: msg.job.id, ok: false, error: { kind: e.kind || 'other', message: String(e.message || e).slice(0, 400), resetAt: e.resetAt || 0, partial: e.partial || '' } });
      });
      return true;
    });
  }
})();
