(function () {
  const X = window.SBX, H = X.helpers, MD = window.SBMD;
  X.register('claude', {
    name: 'Claude',
    input: ['div[contenteditable="true"].ProseMirror', 'div[contenteditable="true"][role="textbox"]', 'fieldset div[contenteditable="true"]'],
    send: ['button[aria-label="Send message"]', 'button[aria-label="Send Message"]', 'button[aria-label*="Send" i]'],
    assistantNodes: () => H.qa(['[data-testid="assistant-message"]', '.font-claude-response', '[data-is-streaming]']),
    assistantText: (el) => MD.toMarkdown(el),
    userNodes: () => H.qa(['[data-testid="user-message"]']),
    generating: () => !!H.q1(['button[aria-label="Stop response"]', 'button[aria-label*="Stop" i]']) || !!document.querySelector('[data-is-streaming="true"]'),
    stableMs: 2200,
    loggedOut: () => /^\/(login|logout)/i.test(location.pathname) || (!H.q1(['div[contenteditable="true"].ProseMirror', 'div[contenteditable="true"][role="textbox"]']) && !!(H.q1(['input[type="email"]']) || H.q1(['a[href*="/login"]', 'button[data-testid="login-button"]']))),
    limit: () => {
      const t = H.bodyText().replace(/\s+/g, ' ');
      const m = t.match(/(you(?:'|’)ve (?:reached|hit) your[^.]{0,60}limit[^.]{0,160}\.?|(?:usage|message) limit reached[^.]{0,160}|your limit will reset[^.]{0,80}|limit resets? (?:at|in)[^.]{0,60})/i);
      return m ? { text: m[0].slice(0, 200), resetAt: X.parseReset(t.slice(m.index, m.index + 300)) } : null;
    },
    errorText: () => { const e = H.q1(['[role="alert"]', '[data-testid="error-message"]']); const t = e ? H.norm(e.innerText) : ''; return /something went wrong|error|try again/i.test(t) && t.length < 300 ? 'Claude: ' + t.slice(0, 160) : ''; },
  });
})();
