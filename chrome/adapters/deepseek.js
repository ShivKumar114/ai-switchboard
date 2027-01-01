(function () {
  const X = window.SBX, H = X.helpers, MD = window.SBMD;
  function limit() {
    const t = H.bodyText().replace(/\s+/g, ' ');
    const m = t.match(/usage limit (?:reached|will reset)|server is busy\. usage limit|too many requests|rate limit|exceeded the limit|reached (?:your|the|our) [^.]{0,30}limit/i);
    if (!m) return null;
    return { text: 'DeepSeek: ' + m[0], resetAt: X.parseReset(t.slice(m.index, m.index + 300)) };
  }
  X.register('deepseek', {
    name: 'DeepSeek',
    input: ['textarea#chat-input', 'textarea[placeholder*="essage" i]', 'textarea'],
    // DeepSeek's send control is an icon button next to the box; Enter (trusted) is the dependable path, so no send selector
    send: ['div[role="button"][aria-disabled="false"] svg', 'button[type="submit"]'],
    assistantNodes: () => H.qa(['.ds-markdown', '[class*="markdown"]']),
    assistantText: (el) => MD.toMarkdown(el),
    userNodes: () => H.qa(['[class*="fbb737a4"]', '[data-role="user"]', '.ds-message--user']),
    generating: () => !!H.q1(['[class*="stop"]', 'div[role="button"][aria-label*="top" i]']),
    stableMs: 3200,
    loggedOut: () => /sign_in|login/i.test(location.pathname) || !!document.querySelector('input[type="password"]'),
    limit,
    errorText: () => { const t = H.norm(H.bodyText().slice(-600)); return /server is busy/i.test(t) && !/usage limit/i.test(t) ? 'DeepSeek: server is busy' : ''; },
  });
})();
