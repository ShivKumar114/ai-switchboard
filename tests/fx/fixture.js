// Fake chat site. cfg: {composer:'textarea'|'ce', composerHtml, sendHtml|null, stopHtml, userTpl, asstTpl, pasteWorks, scenario}
window.FX = function (cfg) {
  const root = document.getElementById('app');
  root.innerHTML = '<div id="log"></div><div id="bar"></div>';
  const log = document.getElementById('log'), bar = document.getElementById('bar');
  if (cfg.scenario === 'loggedout') { bar.innerHTML = cfg.loginHtml || '<a href="/auth/login" data-testid="login-button">Log in</a>'; return; }
  bar.innerHTML = cfg.composerHtml + (cfg.sendHtml || '');
  const comp = bar.querySelector(cfg.composerSel); const send = cfg.sendSel ? bar.querySelector(cfg.sendSel) : null;
  const val = () => comp.tagName === 'TEXTAREA' ? comp.value : comp.innerText;
  const refresh = () => { if (send) send.disabled = val().trim().length === 0; };
  comp.addEventListener('input', refresh); refresh();
  if (comp.tagName !== 'TEXTAREA') comp.addEventListener('paste', (e) => { if (cfg.pasteWorks === false) return; e.preventDefault(); const t = e.clipboardData.getData('text/plain'); comp.textContent = t; comp.dispatchEvent(new Event('input', { bubbles: true })); });
  if (comp.tagName === 'TEXTAREA') comp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
  let stop = null;
  const answer = {
    normal: '<p>Here is the fix.</p><pre><div class="hdr"><span>python</span><button>Copy code</button></div><code class="language-python">def add(a, b):\n    return a + b\n</code></pre><p>Use <code>add()</code> now.</p><ul><li>one</li><li>two</li></ul>',
    edit: '<p>Edit:</p><pre><code>app.py\n&lt;&lt;&lt;&lt;&lt;&lt;&lt; SEARCH\nx = 1\n=======\nx = 2\n&gt;&gt;&gt;&gt;&gt;&gt;&gt; REPLACE\n</code></pre>',
    refuse: '<p>I\'m sorry, but I can\'t help with that.</p>',
    limit: null,
    slow: '<p>' + 'word '.repeat(400) + '</p>',
  }[cfg.scenario === 'limit' ? 'limit' : (cfg.answer || 'normal')];
  function go() {
    if (!val().trim() || window.__sent) return; window.__sent = true; window.__prompt = val();
    log.insertAdjacentHTML('beforeend', cfg.userTpl.replace('%T', 'USER MESSAGE'));
    if (comp.tagName === 'TEXTAREA') comp.value = ''; else comp.textContent = ''; refresh();
    if (cfg.scenario === 'limit') { setTimeout(() => { bar.innerHTML = '<div class="banner">' + (cfg.limitText || "You've reached your usage limit. Your limit will reset at 5:30 PM.") + '</div>'; }, 400); return; }
    log.insertAdjacentHTML('beforeend', cfg.asstTpl);
    const body = log.querySelector(cfg.asstBodySel + ':last-of-type') || [...log.querySelectorAll(cfg.asstBodySel)].pop();
    if (cfg.stopHtml) { bar.insertAdjacentHTML('beforeend', cfg.stopHtml); stop = bar.lastElementChild; }
    const full = answer; let i = 0; const step = Math.ceil(full.length / (cfg.chunks || 12));
    const t = setInterval(() => {
      i += step; const partial = full.slice(0, i); body.innerHTML = i >= full.length ? full : partial.replace(/<[^>]*$/, '');
      if (i >= full.length) { clearInterval(t); if (stop) stop.remove(); window.__done = true; }
    }, cfg.tick || 120);
    window.__stopTimer = t;
  }
  if (send) send.addEventListener('click', go);
  window.__goEnter = go;
};
