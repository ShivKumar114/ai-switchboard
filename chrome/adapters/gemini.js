(function () {
  const X = window.SBX, H = X.helpers, MD = window.SBMD;
  X.register('gemini', {
    name: 'Gemini',
    input: ['rich-textarea div.ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]'],
    send: ['button.send-button', 'button[aria-label="Send message"]', 'button[aria-label*="Send" i]'],
    assistantNodes: () => H.qa(['model-response .markdown', 'message-content .markdown', 'message-content', '.model-response-text']),
    assistantText: (el) => MD.toMarkdown(el),
    userNodes: () => H.qa(['user-query', '.user-query-bubble-with-background', '[class*="query-text"]']),
    generating: () => !!H.q1(['button[aria-label="Stop response"]', 'button.stop', '.send-button.stop', 'button[aria-label*="Stop" i]']) || !!document.querySelector('model-response [class*="loading"], .response-container [aria-busy="true"]'),
    stableMs: 2400,
    loggedOut: () => /accounts\.google\.com/.test(location.host) || (!H.q1(['div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]']) && !!H.q1(['a[href*="accounts.google.com/ServiceLogin"]', 'a[href*="accounts.google.com/v3/signin"]', 'a[aria-label*="Sign in" i]'])),
    limit: () => {
      const t = H.bodyText().replace(/\s+/g, ' ');
      const m = t.match(/(you(?:'|’)ve reached (?:your|the)[^.]{0,80}limit[^.]{0,140}\.?|(?:daily|usage) limit[^.]{0,120}|reached the limit[^.]{0,100}|come back (?:later|after)[^.]{0,80})/i);
      return m ? { text: m[0].slice(0, 200), resetAt: X.parseReset(t.slice(m.index, m.index + 300)) } : null;
    },
    errorText: () => { const e = H.q1(['[role="alert"]', 'error-message', '.error-message']); const t = e ? H.norm(e.innerText) : ''; return /something went wrong|try again|can(?:'|’)t (?:help|process)/i.test(t) && t.length < 300 ? 'Gemini: ' + t.slice(0, 160) : ''; },
  });
})();
