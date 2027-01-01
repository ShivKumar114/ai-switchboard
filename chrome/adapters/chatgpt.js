(function () {
  const X = window.SBX, H = X.helpers, MD = window.SBMD;
  X.register('chatgpt', {
    name: 'ChatGPT',
    input: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'textarea[placeholder*="essage" i]'],
    send: ['button[data-testid="send-button"]', 'button[aria-label="Send prompt"]', 'button[aria-label*="Send" i]'],
    assistantNodes: () => H.qa(['[data-message-author-role="assistant"] .markdown', '[data-message-author-role="assistant"]']),
    assistantText: (el) => MD.toMarkdown(el),
    userNodes: () => H.qa(['[data-message-author-role="user"]']),
    generating: () => !!H.q1(['button[data-testid="stop-button"]', 'button[aria-label="Stop streaming"]', 'button[aria-label*="Stop" i]']) || !!document.querySelector('.result-streaming'),
    stableMs: 2000,
    loggedOut: () => /\/auth\/|\/login/i.test(location.pathname) || (!H.q1(['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]']) && !!H.q1(['[data-testid="login-button"]', 'a[href*="/auth/login"]'])),
    limit: () => {
      const t = H.bodyText().replace(/\s+/g, ' ');
      const m = t.match(/(you(?:'|’)ve (?:reached|hit) (?:our|the|your)[^.]{0,80}(?:limit|cap)[^.]{0,120}\.?|usage cap[^.]{0,80}|too many requests[^.]{0,60}|come back (?:after|later)[^.]{0,60})/i);
      return m ? { text: m[0].slice(0, 200), resetAt: X.parseReset(t.slice(m.index, m.index + 300)) } : null;
    },
    errorText: () => { const e = H.q1(['[role="alert"]']); const t = e ? H.norm(e.innerText) : ''; return /something went wrong|network error|error in message stream/i.test(t) ? 'ChatGPT: ' + t.slice(0, 160) : ''; },
  });
})();
