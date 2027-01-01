# Loads the REAL unpacked Chrome extension into Chrome for Testing (under Xvfb), with fake chat sites served via request routing,
# and drives it through the REAL VS Code Bridge. Cookies, windows, content scripts, the service worker and the popup are all real.
import json, subprocess, sys, time, urllib.request, tempfile, os, re
from playwright.sync_api import sync_playwright
EXT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'chrome'))
FX = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fx', 'fixture.js')).read()
ok = bad = 0
def check(n, c, x=''):
    global ok, bad
    if c: ok += 1; print('PASS', n)
    else: bad += 1; print('FAIL', n, x)
def call(port, path, body=None):
    req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', data=json.dumps(body or {}).encode(), method='POST', headers={'content-type': 'application/json'})
    return json.loads(urllib.request.urlopen(req, timeout=90).read())
def wins(sw): return sw.evaluate("async () => (await chrome.windows.getAll({populate:true})).flatMap(w => w.tabs.map(t => t.url))")
def state(port): return json.loads(urllib.request.urlopen(f'http://127.0.0.1:{port}/state', timeout=10).read())

CLAUDE_CFG = dict(composerHtml='<fieldset><div contenteditable="true" class="ProseMirror" style="min-height:20px"></div></fieldset>', composerSel='div[contenteditable]',
   sendHtml='<button aria-label="Send message" disabled>send</button>', sendSel='button[aria-label="Send message"]', stopHtml='<button aria-label="Stop response">stop</button>',
   userTpl='<div data-testid="user-message">%T</div>', asstTpl='<div data-testid="assistant-message"><div></div></div>', asstBodySel='[data-testid="assistant-message"] > div', scenario='normal', answer='normal')
state_site = {'cfg': dict(CLAUDE_CFG)}
PAGE = lambda cfg: '<!doctype html><html><body><div id="app"></div><script src="/__fx.js"></script><script>FX(%s)</script></body></html>' % json.dumps(cfg)
import http.server, ssl, threading
CERT = tempfile.mkdtemp()
subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', CERT + '/k.pem', '-out', CERT + '/c.pem', '-days', '2', '-subj', '/CN=claude.ai', '-addext', 'subjectAltName=DNS:claude.ai'], check=True, capture_output=True)
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, body, ctype):
        b = body.encode(); self.send_response(200); self.send_header('content-type', ctype); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.endswith('/__fx.js'): return self._send(FX, 'application/javascript')
        if '/api/account' in self.path: return self._send(json.dumps({'email_address': 'dave@x.com' if 'KEY-TWO' in (self.headers.get('cookie') or '') else 'carol@x.com'}), 'application/json')
        self._send(PAGE(state_site['cfg']), 'text/html')
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8443), H)
sc = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); sc.load_cert_chain(CERT + '/c.pem', CERT + '/k.pem'); srv.socket = sc.wrap_socket(srv.socket, server_side=True)
threading.Thread(target=srv.serve_forever, daemon=True).start()

ctl = subprocess.Popen(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'real_ctl.js')], stdout=subprocess.PIPE, text=True)
line = ctl.stdout.readline(); m = re.match(r'READY (\d+) (\d+)', line); cport, bport = int(m.group(1)), int(m.group(2))
tmp = tempfile.mkdtemp()
try:
  with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tmp, headless=False, args=['--disable-extensions-except=' + EXT, '--load-extension=' + EXT, '--no-sandbox', '--ignore-certificate-errors', '--no-proxy-server', '--host-resolver-rules=MAP claude.ai 127.0.0.1:8443, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker', timeout=15000)
    check('extension service worker started', 'chrome-extension://' in sw.url)
    ext_id = sw.url.split('/')[2]
    sw.evaluate("cfg => chrome.storage.local.set({cfg})", {'port': bport, 'token': 'tok-real', 'windowMode': 'normal', 'keepOpenOnError': True})
    sw.evaluate("() => { SBC.base=''; sbEnsure(); }")
    for _ in range(40):
        s = state(cport)
        if s['status']['connected'] and s['client']: break
        time.sleep(0.5)
    check('real extension paired with the bridge', s['status']['connected'] and 'Chrome' in (s['client'] or {}).get('name', ''), s)

    # log in "Account 1" (cookie + page open), save it
    def login(val):
        ctx.clear_cookies()
        ctx.add_cookies([{'name': 'sessionKey', 'value': val, 'domain': '.claude.ai', 'path': '/', 'secure': True, 'httpOnly': True, 'expires': time.time() + 86400 * 30}])
    pg = ctx.new_page(); login('KEY-ONE'); pg.goto('https://claude.ai/new')
    r = call(cport, '/cmd', {'cmd': 'session_save', 'args': {'provider': 'claude', 'label': 'Acct One'}})
    check('session_save #1 via bridge', r['ok'] and len(r['data']['sessions']) == 1 and r['data']['sessions'][0]['identity'] == 'ca***@x.com', r)
    login('KEY-TWO'); pg.reload()
    r = call(cport, '/cmd', {'cmd': 'session_save', 'args': {'provider': 'claude', 'label': 'Acct Two'}})
    check('session_save #2 (different login)', r['ok'] and len(r['data']['sessions']) == 2, r)
    sess = state(cport)['sessions']; s1 = [x for x in sess if x['label'] == 'Acct One'][0]['sid']; s2 = [x for x in sess if x['label'] == 'Acct Two'][0]['sid']
    check('no secrets in reported sessions', 'KEY-' not in json.dumps(sess))
    pg.close()

    # ask through account ONE: cookies must be swapped to KEY-ONE, answer comes back as markdown
    r = call(cport, '/ask', {'provider': 'claude', 'sid': s1, 'prompt': 'Fix add().\n\nplease', 'timeoutMs': 60000})
    check('ask via account one returns markdown', r['ok'] and '```python\ndef add(a, b):\n    return a + b\n```' in r['text'], r)
    ck = {c['name']: c['value'] for c in ctx.cookies('https://claude.ai')}
    check('browser now holds account ONE login', ck.get('sessionKey') == 'KEY-ONE', ck)
    check('progress steps reached VS Code', len(r.get('steps', [])) >= 2, r.get('steps'))
    r = call(cport, '/ask', {'provider': 'claude', 'sid': s2, 'prompt': 'second', 'timeoutMs': 60000})
    ck = {c['name']: c['value'] for c in ctx.cookies('https://claude.ai')}
    check('ask via account two swaps cookies', r['ok'] and ck.get('sessionKey') == 'KEY-TWO', (r, ck))
    time.sleep(1.5)
    check('answer windows were closed after success', not [u for u in wins(sw) if 'claude.ai' in u], wins(sw))

    # limit page -> kind limit with a reset time
    state_site['cfg'] = dict(CLAUDE_CFG, scenario='limit', limitText="You've reached your usage limit. Your limit will reset at 5:30 PM.")
    r = call(cport, '/ask', {'provider': 'claude', 'sid': s1, 'prompt': 'x', 'timeoutMs': 45000})
    check('limit surfaces as kind=limit with resetAt', r['ok'] is False and r['kind'] == 'limit' and (r.get('resetAt') or 0) > time.time() * 1000, r)
    # logged-out page -> login, session flagged expired, window left open
    state_site['cfg'] = dict(CLAUDE_CFG, scenario='loggedout', loginHtml='<input type="email" placeholder="Email">')
    r = call(cport, '/ask', {'provider': 'claude', 'sid': s2, 'prompt': 'x', 'timeoutMs': 45000})
    check('logged-out page -> kind=login', r['ok'] is False and r['kind'] == 'login', r)
    time.sleep(1)
    st = {x['sid']: x['state'] for x in state(cport)['sessions']}
    check('that session is now marked expired in VS Code', st.get(s2) == 'expired', st)
    check('login window stayed open for the user', any('claude.ai' in u for u in wins(sw)), wins(sw))
    r = call(cport, '/ask', {'provider': 'claude', 'sid': s2, 'prompt': 'x', 'timeoutMs': 20000})
    check('expired session fails fast with kind=login', r['ok'] is False and r['kind'] == 'login', r)

    # popup page renders status + sessions
    pop = ctx.new_page(); pop.goto(f'chrome-extension://{ext_id}/popup.html'); time.sleep(1.5)
    txt = pop.inner_text('body')
    check('popup shows Connected + both saved logins', 'Connected to VS Code' in txt and 'Acct One' in txt and 'Acct Two' in txt, txt[:300])
    pop.close()
    r = call(cport, '/cmd', {'cmd': 'session_remove', 'args': {'sid': s1}})
    check('session_remove', r['ok'] and len(r['data']['sessions']) == 1, r)
    ctx.close()
finally:
  ctl.terminate()
print('RESULT ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
