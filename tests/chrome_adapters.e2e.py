import os
import json, sys, time
from playwright.sync_api import sync_playwright
CH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'chrome', 'adapters') + '/'
FIXJS = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fx', 'fixture.js')).read()
STUB = """
window.__msgs=[]; window.chrome={runtime:{id:'x',_l:[],
  sendMessage:(m)=>{window.__msgs.push(m); if(m.type==='SB_ENTER'&&window.__goEnter){window.__goEnter();} return Promise.resolve({ok:true});},
  onMessage:{addListener(f){window.chrome.runtime._l.push(f);}}}};
"""
P = {
 'deepseek': dict(composerHtml='<textarea id="chat-input" placeholder="Message DeepSeek"></textarea>', composerSel='textarea', sendHtml=None, sendSel=None,
   stopHtml='<div class="stop-btn">stop</div>', userTpl='<div class="ds-message--user">%T</div>', asstTpl='<div class="ds-markdown"></div>', asstBodySel='.ds-markdown'),
 'chatgpt': dict(composerHtml='<div id="prompt-textarea" class="ProseMirror" contenteditable="true" style="min-height:20px"></div>', composerSel='#prompt-textarea',
   sendHtml='<button data-testid="send-button" disabled>send</button>', sendSel='button[data-testid="send-button"]',
   stopHtml='<button data-testid="stop-button">stop</button>', userTpl='<div data-message-author-role="user">%T</div>',
   asstTpl='<div data-message-author-role="assistant"><div class="markdown"></div></div>', asstBodySel='[data-message-author-role="assistant"] .markdown'),
 'claude': dict(composerHtml='<fieldset><div contenteditable="true" class="ProseMirror" style="min-height:20px"></div></fieldset>', composerSel='div[contenteditable]',
   sendHtml='<button aria-label="Send message" disabled>send</button>', sendSel='button[aria-label="Send message"]',
   stopHtml='<button aria-label="Stop response">stop</button>', userTpl='<div data-testid="user-message">%T</div>',
   asstTpl='<div data-testid="assistant-message"><div class="font-claude-response-body"></div></div>', asstBodySel='[data-testid="assistant-message"] > div'),
 'gemini': dict(composerHtml='<rich-textarea><div class="ql-editor" contenteditable="true" style="min-height:20px"></div></rich-textarea>', composerSel='.ql-editor',
   sendHtml='<button class="send-button" disabled>send</button>', sendSel='button.send-button',
   stopHtml='<button aria-label="Stop response">stop</button>', userTpl='<user-query>%T</user-query>',
   asstTpl='<model-response><div class="markdown"></div></model-response>', asstBodySel='model-response .markdown'),
}
LOGIN = {'deepseek': '<input type="password">', 'chatgpt': '<a href="/auth/login" data-testid="login-button">Log in</a>', 'claude': '<input type="email" placeholder="Email">', 'gemini': '<a aria-label="Sign in" href="https://accounts.google.com/ServiceLogin">Sign in</a>'}
ok = bad = 0
def check(name, cond, extra=''):
    global ok, bad
    if cond: ok += 1; print('PASS', name)
    else: bad += 1; print('FAIL', name, extra)
def run(br, prov, scenario, **kw):
    cfg = dict(P[prov]); cfg['scenario'] = scenario; cfg.update(kw)
    if scenario == 'loggedout': cfg['loginHtml'] = LOGIN[prov]
    ctx = br.new_context(); pg = ctx.new_page()
    pg.set_content('<html><body><div id="app"></div></body></html>')
    pg.add_script_tag(content=STUB)
    pg.add_script_tag(content=FIXJS); pg.evaluate('cfg => FX(cfg)', cfg)
    for f in ('md.js', 'engine.js', prov + '.js'): pg.add_script_tag(content=open(CH + f).read())
    job = {'id': 'job1', 'prompt': 'Please fix this.\n\nline two\n```js\nlet a = 1;\n```\n' + ('x ' * 300), 'timeoutMs': 40000}
    pg.evaluate("job => new Promise(r => { window.__res = null; const ls = chrome.runtime._l[0]; ls({type:'SB_ASK', provider:%s, job}, null, () => {}); const t=setInterval(()=>{ const m = window.__msgs.find(x => x.type==='SB_RESULT'); if (m) { clearInterval(t); window.__res = m; r(1); } }, 100); })" % json.dumps(prov), job)
    res = pg.evaluate('window.__res'); prog = [m for m in pg.evaluate('window.__msgs') if m['type'] == 'SB_PROGRESS']
    sent = pg.evaluate('window.__prompt'); ctx.close()
    return res, prog, sent, job
with sync_playwright() as p:
    br = p.chromium.launch()
    for prov in ([] if os.environ.get('ONLY') == 'drift' else P):
        res, prog, sent, job = run(br, prov, 'normal')
        check(prov + ': ok result', res and res['ok'], res)
        t = res.get('text', '') if res else ''
        check(prov + ': code fence kept with language', '```python\ndef add(a, b):\n    return a + b\n```' in t, repr(t[:200]))
        check(prov + ': no "Copy code" toolbar text', 'Copy code' not in t)
        check(prov + ': inline code + list', '`add()`' in t and '- one\n- two' in t, repr(t))
        check(prov + ': prompt delivered intact', (sent or '').replace('\xa0', ' ').split() == job['prompt'].split(), (sent or '')[:80])
        check(prov + ': progress streamed', len(prog) >= 2)
        res, _, _, _ = run(br, prov, 'normal', answer='edit')
        check(prov + ': SEARCH/REPLACE block verbatim', res and res['ok'] and '<<<<<<< SEARCH\nx = 1\n=======\nx = 2\n>>>>>>> REPLACE' in res['text'], res)
        res, _, _, _ = run(br, prov, 'limit', **({'limitText': 'Server is busy. Usage limit reached, reset on Dec 27, 2099 at 22:30'} if prov == 'deepseek' else {}))
        check(prov + ': limit -> kind limit + resetAt', res and not res['ok'] and res['error']['kind'] == 'limit' and res['error']['resetAt'] > time.time() * 1000, res)
        res, _, _, _ = run(br, prov, 'loggedout')
        check(prov + ': logged out -> kind login', res and not res['ok'] and res['error']['kind'] == 'login', res)
        res, _, _, _ = run(br, prov, 'normal', answer='refuse')
        check(prov + ': refusal -> kind refused', res and not res['ok'] and res['error']['kind'] == 'refused', res)
    # paste ignored -> insertText fallback ; send button missing -> SB_ENTER path
    res, _, sent, job = run(br, 'chatgpt', 'normal', pasteWorks=False)
    check('chatgpt: insertText fallback when paste is ignored', res and res['ok'])
    cfg_no_send = dict(sendHtml=None, sendSel=None)
    res, prog, sent, job = run(br, 'claude', 'normal', **cfg_no_send)
    check('claude: Enter fallback when no send button', res and res['ok'])
    # layout drift: none of chatgpt's own selectors match any more; generic detection must still work
    DRIFT = dict(composerHtml='<div contenteditable="true" role="textbox" style="min-height:20px"></div>', composerSel='div[contenteditable]',
        sendHtml='<button aria-label="Go" disabled><svg width="10" height="10"></svg></button>', sendSel='button[aria-label="Go"]', stopHtml=None,
        userTpl='<div class="bubble">%T</div>', asstTpl='<div class="answer-body"><div class="inner"></div></div>', asstBodySel='.answer-body .inner')
    res, prog, sent, job = run(br, 'chatgpt', 'normal', **DRIFT)
    check('drift: answer still found with generic detection', res and res['ok'] and '```python\ndef add(a, b):\n    return a + b\n```' in res['text'], res)
    check('drift: prompt still delivered', (sent or '').split() == job['prompt'].split())
    check('drift: user told the generic path was used', any('generic' in (m.get('step') or '') for m in prog), [m.get('step') for m in prog][:6])
    # probe reports what it can see, and how
    def probe(prov, **kw):
        cfg = dict(P[prov]); cfg['scenario'] = 'normal'; cfg.update(kw); ctx = br.new_context(); pg = ctx.new_page()
        pg.set_content('<html><body><div id="app"></div></body></html>'); pg.add_script_tag(content=STUB); pg.add_script_tag(content=FXJS_); pg.evaluate('cfg => FX(cfg)', cfg)
        for f in ('md.js', 'engine.js', prov + '.js'): pg.add_script_tag(content=open(CH + f).read())
        r = pg.evaluate("p => window.SBX.probe(p)", prov); ctx.close(); return r
    FXJS_ = FIXJS
    pr = probe('chatgpt'); check('probe: selectors found on a normal page', pr['input']['via'] == 'selector' and pr['send']['via'] == 'selector' and not pr['loggedOut'], pr)
    pr = probe('chatgpt', **DRIFT); check('probe: reports fallback on a drifted page', pr['input']['via'] == 'fallback' and pr['send']['via'] == 'fallback', pr)
    br.close()
print('RESULT ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
