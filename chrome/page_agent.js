// Page side of browser control. Injected on demand into one tab (isolated world, so the page cannot call it).
// It lists what a person could click or type into, and performs one action at a time. It never reads password
// values or card fields, and it refuses to type into them.
(() => {
  if (window.__sbAgent) return;
  const MAX_ELEMENTS = 160, MAX_TEXT = 6000, MAX_NAME = 90;
  let refs = new Map(), nextRef = 1, bannerEl = null, bannerTimer = 0;

  const RISKY = /\b(buy|pay|purchase|place order|order now|checkout|check out|delete|remove|erase|send|submit|post|publish|confirm|transfer|withdraw|subscribe|unsubscribe|sign ?out|log ?out|deactivate|close account|cancel (my )?(account|subscription|order)|authori[sz]e|approve|donate|book now|apply now)\b/i;
  const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || MAX_NAME);
  const isCard = (el) => /^cc-/.test(el.getAttribute && (el.getAttribute('autocomplete') || '')) || /(card.?number|cardnumber|cvv|cvc|security.?code)/i.test((el.name || '') + ' ' + (el.id || ''));
  const isSecret = (el) => el.tagName === 'INPUT' && (el.type === 'password' || isCard(el));

  function visible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return false;
    return true;
  }
  function nameOf(el) {
    const a = el.getAttribute('aria-label'); if (a) return clean(a);
    const lb = el.getAttribute('aria-labelledby'); if (lb) { const t = lb.split(/\s+/).map((i) => { const x = document.getElementById(i); return x ? x.textContent : ''; }).join(' '); if (clean(t)) return clean(t); }
    if (el.labels && el.labels.length) { const t = clean([...el.labels].map((l) => l.textContent).join(' ')); if (t) return t; }
    if (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type)) return clean(el.value || el.type);
    const t = clean(el.innerText || el.textContent); if (t) return t;
    return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || (el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').alt) || el.getAttribute('name') || '');
  }
  function roleOf(el) {
    const r = el.getAttribute('role'); if (r) return r;
    const t = el.tagName.toLowerCase();
    if (t === 'a') return 'link'; if (t === 'button') return 'button'; if (t === 'select') return 'select'; if (t === 'textarea') return 'textbox';
    if (t === 'summary') return 'button';
    if (t === 'input') { const ty = (el.type || 'text').toLowerCase(); return ty === 'checkbox' ? 'checkbox' : ty === 'radio' ? 'radio' : ['button', 'submit', 'reset', 'image'].includes(ty) ? 'button' : ty === 'file' ? 'file' : 'textbox'; }
    if (el.isContentEditable) return 'textbox';
    return 'clickable';
  }
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';

  function collect() {
    const all = [...document.querySelectorAll(SEL)].filter(visible);
    const seen = new Set(); const vh = innerHeight; const list = [];
    for (const el of all) { if (seen.has(el)) continue; seen.add(el); list.push(el); }
    // what is on screen first, then the rest in page order
    list.sort((a, b) => { const ia = a.getBoundingClientRect().top < vh && a.getBoundingClientRect().bottom > 0 ? 0 : 1; const ib = b.getBoundingClientRect().top < vh && b.getBoundingClientRect().bottom > 0 ? 0 : 1; return ia - ib; });
    return list.slice(0, MAX_ELEMENTS);
  }

  function snapshot() {
    refs = new Map(); nextRef = 1;
    const secretField = [...document.querySelectorAll('input')].some((i) => isCard(i) && visible(i));
    const hasPassword = [...document.querySelectorAll('input[type=password]')].some(visible);
    const els = collect().map((el) => {
      const ref = nextRef++; refs.set(ref, el);
      const role = roleOf(el); const name = nameOf(el); const o = { ref, role, name };
      const r = el.getBoundingClientRect(); o.inView = r.top < innerHeight && r.bottom > 0;
      if (el.tagName === 'A' && el.href) o.href = el.href.slice(0, 200);
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
        o.type = (el.type || '').toLowerCase();
        if (isSecret(el)) { o.secret = true; } else if (el.tagName === 'SELECT') { o.value = clean(el.options[el.selectedIndex] && el.options[el.selectedIndex].text); o.options = [...el.options].slice(0, 25).map((x) => clean(x.text, 50)); }
        else if (role === 'checkbox' || role === 'radio') o.checked = !!el.checked;
        else if (el.value) o.value = clean(el.value, 80);
      }
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') o.disabled = true;
      if (role === 'checkbox' || role === 'switch') { const c = el.getAttribute('aria-checked'); if (c) o.checked = c === 'true'; }
      const form = el.closest && el.closest('form'); const inPasswordForm = !!(form && form.querySelector('input[type=password]'));
      const risky = RISKY.test(name) || (o.type === 'submit' && inPasswordForm);
      if (risky) { o.risky = true; }
      return o;
    });
    const text = clean(document.body ? document.body.innerText : '', MAX_TEXT * 2).slice(0, MAX_TEXT);
    return { url: location.href, title: clean(document.title, 120), elements: els, text, hasPassword, paymentFields: secretField, scrollY: Math.round(scrollY), scrollMax: Math.max(0, Math.round(document.documentElement.scrollHeight - innerHeight)), truncated: collect().length >= MAX_ELEMENTS };
  }

  function need(ref) {
    const el = refs.get(+ref); if (!el) throw new Error('That element is not in the latest snapshot. Take a new snapshot first.');
    if (!el.isConnected) throw new Error('The page changed and that element is gone. Take a new snapshot.');
    return el;
  }
  const mouse = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));

  function click({ ref }) {
    const el = need(ref); if (document.querySelector('input[autocomplete^="cc-"]')) { const p = [...document.querySelectorAll('input[autocomplete^="cc-"]')].some(visible); if (p) throw new Error('This looks like a payment page. Browser control does not act on payment pages.'); }
    if (el.disabled) throw new Error('That element is disabled.');
    el.scrollIntoView({ block: 'center', inline: 'center' });
    try { el.focus({ preventScroll: true }); } catch (e) {}
    mouse(el, 'mouseover'); mouse(el, 'mousedown'); mouse(el, 'mouseup'); el.click();
    return { message: 'Clicked ' + roleOf(el) + ' "' + nameOf(el) + '"' };
  }
  function typeInto({ ref, text, clear = true, submit = false }) {
    const el = need(ref); if (isSecret(el)) throw new Error('Browser control never types into password or card fields.');
    el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true });
    text = String(text == null ? '' : text).slice(0, 5000);
    if (el.isContentEditable) {
      if (clear) { document.execCommand('selectAll', false); document.execCommand('delete', false); }
      document.execCommand('insertText', false, text);
    } else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype; const set = Object.getOwnPropertyDescriptor(proto, 'value').set;
      set.call(el, clear ? text : (el.value || '') + text);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    } else throw new Error('That element cannot take text.');
    if (submit) { for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); const f = el.form; if (f && f.requestSubmit) { try { f.requestSubmit(); } catch (e) {} } }
    return { message: 'Typed ' + text.length + ' characters into "' + nameOf(el) + '"' + (submit ? ' and pressed Enter' : '') };
  }
  function select({ ref, value }) {
    const el = need(ref); if (el.tagName !== 'SELECT') throw new Error('That element is not a drop-down.');
    const v = String(value || '').toLowerCase(); const o = [...el.options].find((x) => x.text.trim().toLowerCase() === v || x.value.toLowerCase() === v) || [...el.options].find((x) => x.text.toLowerCase().includes(v));
    if (!o) throw new Error('No option matches "' + clean(value, 40) + '". Options: ' + [...el.options].slice(0, 12).map((x) => clean(x.text, 30)).join(', '));
    el.value = o.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    return { message: 'Chose "' + clean(o.text, 50) + '"' };
  }
  function scroll({ direction = 'down', amount }) {
    const px = amount ? Math.max(50, Math.min(5000, +amount)) : Math.round(innerHeight * 0.8); const before = scrollY;
    if (direction === 'top') scrollTo(0, 0); else if (direction === 'bottom') scrollTo(0, document.documentElement.scrollHeight); else scrollBy(0, direction === 'up' ? -px : px);
    return { message: 'Scrolled ' + direction + ' (' + Math.round(scrollY - before) + ' px)', scrollY: Math.round(scrollY) };
  }
  const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Backspace: 8, Space: 32, PageDown: 34, PageUp: 33, Home: 36, End: 35 };
  function key({ key }) {
    if (!KEYS[key]) throw new Error('Unsupported key. Use one of: ' + Object.keys(KEYS).join(', '));
    const el = document.activeElement || document.body; if (el && isSecret(el)) throw new Error('Browser control does not press keys inside password or card fields.');
    for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: key === 'Space' ? ' ' : key, code: key, keyCode: KEYS[key], which: KEYS[key], bubbles: true, cancelable: true }));
    if (key === 'Enter' && el.form && el.form.requestSubmit) { try { el.form.requestSubmit(); } catch (e) {} }
    return { message: 'Pressed ' + key };
  }
  async function waitFor({ text, ms = 1500 }) {
    ms = Math.max(100, Math.min(10000, +ms || 1500)); const end = Date.now() + ms;
    if (text) { const t = String(text).toLowerCase(); while (Date.now() < end) { if ((document.body.innerText || '').toLowerCase().includes(t)) return { message: 'Text appeared' }; await new Promise((r) => setTimeout(r, 200)); } return { message: 'Text did not appear within ' + Math.round(ms / 100) / 10 + 's' }; }
    await new Promise((r) => setTimeout(r, ms)); return { message: 'Waited ' + Math.round(ms / 100) / 10 + 's' };
  }
  function find({ query }) {
    const q = String(query || '').toLowerCase().trim(); if (!q) throw new Error('Nothing to look for.');
    const t = (document.body.innerText || ''); const i = t.toLowerCase().indexOf(q); if (i < 0) return { message: 'Not found on this page', found: false };
    return { message: 'Found', found: true, context: clean(t.slice(Math.max(0, i - 160), i + 240), 400) };
  }

  function banner(on, text) {
    clearTimeout(bannerTimer);
    if (!on) { if (bannerEl) { bannerEl.remove(); bannerEl = null; } return { ok: true }; }
    if (!bannerEl) {
      bannerEl = document.createElement('div'); bannerEl.setAttribute('data-switchboard', 'banner');
      bannerEl.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:0;right:0;top:0;height:0;pointer-events:none;box-shadow:inset 0 0 0 3px #3b82f6;';
      const bar = document.createElement('div'); bar.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:8px;left:50%;transform:translateX(-50%);display:flex;gap:10px;align-items:center;background:#1d4ed8;color:#fff;font:13px/1.2 system-ui,sans-serif;padding:6px 8px 6px 12px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.4);pointer-events:auto;';
      const label = document.createElement('span'); label.setAttribute('data-sb-label', '1'); label.style.cssText = 'all:initial;color:#fff;font:13px system-ui,sans-serif;'; bar.appendChild(label);
      const stop = document.createElement('button'); stop.textContent = 'Stop'; stop.style.cssText = 'all:initial;cursor:pointer;background:#fff;color:#b91c1c;font:600 12px system-ui,sans-serif;padding:4px 10px;border-radius:999px;';
      stop.addEventListener('click', (e) => { e.stopPropagation(); chrome.runtime.sendMessage({ type: 'SB_BROWSER_STOP' }); }); bar.appendChild(stop);
      bannerEl.appendChild(bar); (document.documentElement || document.body).appendChild(bannerEl);
    }
    const l = bannerEl.querySelector('[data-sb-label]'); if (l) l.textContent = clean(text || 'AI Switchboard is controlling this tab', 70);
    bannerTimer = setTimeout(() => banner(false), 8000);
    return { ok: true };
  }

  window.__sbAgent = { snapshot, click, type: typeInto, select, scroll, key, wait: waitFor, find, banner };
})();
