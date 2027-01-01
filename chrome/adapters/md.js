// DOM -> Markdown for chat answers. Code blocks must survive exactly (the VS Code side applies edits from fenced blocks).
(function () {
  if (window.SBMD) return;
  const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'PRE', 'TABLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR']);
  const SKIP = new Set(['SCRIPT', 'STYLE', 'BUTTON', 'SVG', 'NOSCRIPT', 'TEMPLATE', 'MAT-ICON']);

  function fence(code, lang) {
    let n = 3; const runs = code.match(/`+/g) || [];
    for (const r of runs) n = Math.max(n, r.length + 1);
    const f = '`'.repeat(n);
    return '\n\n' + f + (lang || '') + '\n' + code.replace(/\n+$/, '') + '\n' + f + '\n\n';
  }
  function langOf(pre, code) {
    const cands = [code, pre].filter(Boolean);
    for (const el of cands) {
      const m = String(el.className || '').match(/(?:language|lang)-([\w+#.-]+)/i);
      if (m) return m[1];
      const d = el.getAttribute && (el.getAttribute('data-language') || el.getAttribute('data-lang'));
      if (d) return d;
    }
    // a small header label ("python", "ts") just before the code, as ChatGPT/Claude/Gemini render it
    const head = pre.querySelector('[class*="lang"], [class*="header"] span, .code-block-decoration span, [data-testid="code-language"]');
    const t = head && (head.textContent || '').trim();
    if (t && /^[\w+#.-]{1,20}$/.test(t)) return t.toLowerCase();
    return '';
  }
  function codeText(pre) {
    const code = pre.querySelector('code');
    const src = code || pre;
    // innerText respects line breaks of highlighted spans; textContent is exact for <pre>
    let t = src.textContent || '';
    if (!code) {   // no <code>: drop obvious header/toolbars
      const clone = pre.cloneNode(true);
      clone.querySelectorAll('button, [class*="header"], [class*="toolbar"], .code-block-decoration, [class*="copy"]').forEach((n) => n.remove());
      t = clone.textContent || '';
    }
    return { text: t.replace(/\r/g, ''), lang: langOf(pre, code) };
  }

  // A code block drawn as <div>[banner: language + Copy + Download]<pre>code</pre></div> (DeepSeek and others): the banner must not leak into the answer.
  function codeWrapper(n) {
    if (n.tagName === 'PRE' || n.tagName === 'CODE' || !n.querySelector) return null;
    const pres = n.querySelectorAll('pre'); if (pres.length !== 1) return null;
    const pre = pres[0]; const all = (n.textContent || '').replace(/\s+/g, ' ').trim(); const inner = (pre.textContent || '').replace(/\s+/g, ' ').trim();
    const extra = all.replace(inner, '').trim();
    if (extra.length > 60 || !/code|block|snippet|highlight/i.test(String(n.className || ''))) return null;
    const c = codeText(pre); let lang = c.lang;
    if (!lang) { const m = extra.match(/^([\w+#.-]{1,20})\b/); if (m && !/^(copy|download|edit|run)$/i.test(m[1])) lang = m[1].toLowerCase(); }
    return { text: c.text, lang };
  }
  function inline(node, ctx) {
    let out = '';
    for (const c of node.childNodes) out += walk(c, ctx);
    return out;
  }
  function listItems(list, ctx) {
    const ordered = list.tagName === 'OL';
    let i = parseInt(list.getAttribute('start') || '1', 10) || 1;
    const lines = [];
    for (const li of list.children) {
      if (li.tagName !== 'LI') continue;
      const body = walkChildrenBlock(li, Object.assign({}, ctx, { depth: (ctx.depth || 0) + 1 })).trim();
      const bullet = ordered ? (i++) + '. ' : '- ';
      const pad = ' '.repeat(bullet.length);
      lines.push(bullet + body.split('\n').map((l, k) => (k ? pad + l : l)).join('\n'));
    }
    return '\n\n' + lines.join('\n') + '\n\n';
  }
  function table(t, ctx) {
    const rows = [...t.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => inline(c, ctx).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()));
    if (!rows.length) return '';
    const w = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => r.concat(Array(w - r.length).fill('')));
    const line = (r) => '| ' + r.join(' | ') + ' |';
    return '\n\n' + [line(norm[0]), '| ' + Array(w).fill('---').join(' | ') + ' |'].concat(norm.slice(1).map(line)).join('\n') + '\n\n';
  }
  function walkChildrenBlock(el, ctx) {
    let out = '';
    for (const c of el.childNodes) out += walk(c, ctx);
    return out;
  }
  function walk(n, ctx) {
    if (n.nodeType === 3) return (n.nodeValue || '').replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const tag = n.tagName;
    if (SKIP.has(tag.toUpperCase()) || n.getAttribute('aria-hidden') === 'true' && !n.textContent.trim()) return '';
    if (n.getAttribute('role') === 'button') return '';
    const wrapped = codeWrapper(n); if (wrapped) return fence(wrapped.text, wrapped.lang);
    if (tag === 'PRE') { const c = codeText(n); return fence(c.text, c.lang); }
    if (tag === 'CODE') { const t = n.textContent || ''; if (!t) return ''; const f = '`'.repeat(((t.match(/`+/g) || []).reduce((m, r) => Math.max(m, r.length), 0)) + 1); return f + (t.startsWith('`') || t.endsWith('`') ? ' ' + t + ' ' : t) + f; }
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n\n---\n\n';
    if (/^H[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(+tag[1]) + ' ' + inline(n, ctx).trim() + '\n\n';
    if (tag === 'UL' || tag === 'OL') return listItems(n, ctx);
    if (tag === 'TABLE') return table(n, ctx);
    if (tag === 'STRONG' || tag === 'B') { const t = inline(n, ctx); return t.trim() ? '**' + t.trim() + '**' : ''; }
    if (tag === 'EM' || tag === 'I') { const t = inline(n, ctx); return t.trim() ? '*' + t.trim() + '*' : ''; }
    if (tag === 'A') { const t = inline(n, ctx).trim(); const h = n.getAttribute('href') || ''; return h && t && /^https?:/.test(h) ? '[' + t + '](' + h + ')' : t; }
    if (tag === 'BLOCKQUOTE') return '\n\n' + inline(n, ctx).trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
    if (tag === 'IMG') return '';
    const inner = inline(n, ctx);
    return BLOCK.has(tag) ? '\n\n' + inner.trim() + '\n\n' : inner;
  }
  function toMarkdown(el) {
    if (!el) return '';
    let s = walk(el, {});
    s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return s;
  }
  window.SBMD = { toMarkdown };
})();
