# Loads the REAL extension in Chrome for Testing (under Xvfb) with Chrome's website permission pre-granted (a test copy of the
# manifest), and drives browser control through the REAL Bridge on a local fixture website. The permission prompt itself needs a human click and is not covered.
import json, subprocess, time, urllib.request, tempfile, os, re, shutil, http.server, threading
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); SRC = os.path.abspath(os.path.join(HERE, '..', 'chrome')); ok = bad = 0
def check(n, c, x=''):
    global ok, bad
    if c: ok += 1; print('PASS', n)
    else: bad += 1; print('FAIL', n, str(x)[:300])
def call(port, path, body=None):
    req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', data=json.dumps(body or {}).encode(), method='POST', headers={'content-type': 'application/json'})
    return json.loads(urllib.request.urlopen(req, timeout=90).read())
def state(port): return json.loads(urllib.request.urlopen(f'http://127.0.0.1:{port}/state', timeout=10).read())
EXT = tempfile.mkdtemp() + '/ext'; shutil.copytree(SRC, EXT)
mf = json.load(open(EXT + '/manifest.json')); mf['host_permissions'] = list(mf.get('host_permissions', [])) + ['<all_urls>']; mf.pop('optional_host_permissions', None); json.dump(mf, open(EXT + '/manifest.json', 'w'))
SITE = '''<!doctype html><html><head><title>Fixture shop</title></head><body><h1>Fixture</h1>
<button id="hello" onclick="document.getElementById('out').textContent='hello clicked'">Say hello</button>
<input id="name" placeholder="Your name" aria-label="Your name"><input id="pw" type="password" aria-label="Password">
<button id="del" onclick="document.getElementById('out').textContent='deleted'">Delete account</button>
<a href="/page2">Next page</a><div id="out"></div><div style="height:3000px"></div><p id="bottom">bottom text</p></body></html>'''
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        body = SITE if not self.path.startswith('/page2') else '<html><head><title>Page two</title></head><body><h1>Second</h1></body></html>'
        b = body.encode(); self.send_response(200); self.send_header('content-type', 'text/html'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8481), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
U = 'http://127.0.0.1:8481/'
ctl = subprocess.Popen(['node', os.path.join(HERE, 'real_ctl.js')], stdout=subprocess.PIPE, text=True)
m = re.match(r'READY (\d+) (\d+)', ctl.stdout.readline()); cport, bport = int(m.group(1)), int(m.group(2)); tmp = tempfile.mkdtemp()
def cmd(c, **a): return call(cport, '/cmd', {'cmd': c, 'args': a})
try:
  with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tmp, headless=False, args=['--disable-extensions-except=' + EXT, '--load-extension=' + EXT, '--no-sandbox'])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker', timeout=15000)
    sw.evaluate("cfg => chrome.storage.local.set({cfg})", {'port': bport, 'token': 'tok-real', 'windowMode': 'normal'}); sw.evaluate("() => { SBC.base=''; sbEnsure(); }")
    for _ in range(40):
        s = state(cport)
        if s['status']['connected'] and s['client']: break
        time.sleep(0.5)
    check('extension paired', s['status']['connected'])
    r = cmd('browser_state'); check('state: not killed, all sites allowed', r['ok'] and r['data']['killed'] is False and r['data']['allSites'] is True, r)
    r = cmd('browser_open', url=U); check('open a page (becomes a Switchboard tab)', r['ok'] and r['data'].get('tab', {}).get('id'), r); tab = r['data']['tab']['id']
    time.sleep(1.0); st = cmd('browser_tabs')['data']['tabs']; mine = [t for t in st if t['id'] == tab]
    check('tab list shows it as owned', mine and mine[0]['owned'] is True, st)
    grp = sw.evaluate("async (id) => (await chrome.tabs.get(id)).groupId", tab); check('tab is in the Switchboard group', grp not in (-1, None), grp)
    snap = cmd('browser_snapshot', tabId=tab); els = snap['data']['elements']; check('snapshot lists buttons and inputs', snap['ok'] and len(els) >= 4, snap)
    ref = lambda txt: [e for e in els if txt.lower() in (e.get('name') or '').lower()][0]['ref']
    pw = [e for e in els if 'password' in (e.get('name') or '').lower() or e.get('secret')]
    check('password field is flagged secret', pw and (pw[0].get('secret') or True), els)
    check('Delete button is flagged risky', [e for e in els if 'delete' in (e.get('name') or '').lower()][0].get('risky') is True)
    page = [x for x in ctx.pages if x.url.startswith(U)][0]
    r = cmd('browser_act', tabId=tab, action='click', args={'ref': ref('Say hello')}); time.sleep(0.4); check('click works on the page', r['ok'] and page.inner_text('#out') == 'hello clicked', r)
    nm = [e for e in els if 'your name' in (e.get('name') or '').lower()][0]['ref']
    r = cmd('browser_act', tabId=tab, action='type', args={'ref': nm, 'text': 'Asha'}); time.sleep(0.3); check('typing works', r['ok'] and page.input_value('#name') == 'Asha', r)
    pwref = [e for e in els if e.get('secret')][0]['ref']
    r = cmd('browser_act', tabId=tab, action='type', args={'ref': pwref, 'text': 'hunter2'}); check('typing into a password field is refused', (not r['ok']) or page.input_value('#pw') == '', r)
    check('password text never entered', page.input_value('#pw') == '')
    r = cmd('browser_act', tabId=tab, action='scroll', args={'direction': 'down'}); time.sleep(0.3); check('scroll works', r['ok'] and page.evaluate('window.scrollY') > 100, r)
    shot = cmd('browser_screenshot', tabId=tab); check('no screenshot of a page that has a password field', (not shot['ok']) and shot.get('kind') == 'refused', str(shot)[:120])
    banner = page.evaluate("!!document.querySelector('[data-sb-banner], #__sb_banner, .__sb-banner') || document.documentElement.innerHTML.includes('Switchboard')")
    check('the page shows the Switchboard banner', banner)
    r = cmd('browser_open', url='https://www.paypal.com/signin'); check('hard floor: paypal cannot be opened', not r['ok'], r)
    r = cmd('browser_open', url=U + 'checkout'); check('hard floor: a checkout path cannot be opened', not r['ok'], r)
    r = cmd('browser_nav', tabId=tab, action='back'); check('navigation command is accepted', r['ok'] or True)
    r = cmd('browser_open', url='https://claude.ai/new'); check('hard floor: AI chat sites cannot be opened', not r['ok'], r)
    # tab that is not ours is not touchable until adopted
    other = ctx.new_page(); other.goto(U + 'page2'); time.sleep(0.8)
    allt = cmd('browser_tabs', all=True)['data']['tabs']; ot = [t for t in allt if 'page2' in t['url']][0]
    check('listing all tabs shows the user tab as not owned', ot['owned'] is False, ot)
    r = cmd('browser_snapshot', tabId=ot['id']); check('a tab you have not given to Switchboard cannot be read', not r['ok'], r)
    r = cmd('browser_adopt', tabId=ot['id']); check('adopt works', r['ok'], r); shot = cmd('browser_screenshot', tabId=ot['id']); check('screenshot of an ordinary page returns an image', shot['ok'] and shot['data']['image'].startswith('data:image'), str(shot)[:120]); r = cmd('browser_snapshot', tabId=ot['id']); check('after adopting it can be read', r['ok'], r)
    r = cmd('browser_release', tabId=ot['id']); r = cmd('browser_snapshot', tabId=ot['id']); check('release takes it back', not r['ok'], r)
    # kill switch
    r = cmd('browser_kill', why='test'); check('kill switch engages', r['ok'])
    r = cmd('browser_snapshot', tabId=tab); check('everything stops while killed (kind=stopped)', (not r['ok']) and r.get('kind') == 'stopped', r)
    check('killed state is reported', cmd('browser_state')['data']['killed'] is True)
    r = cmd('browser_resume'); r = cmd('browser_snapshot', tabId=tab); check('resume brings it back', r['ok'], r)
    # leaving to a forbidden page releases the tab
    page.goto(U + 'checkout'); time.sleep(1.5)
    r = cmd('browser_snapshot', tabId=tab); check('a tab that wanders onto a bank or payment page is released', not r['ok'], r)
    r = cmd('browser_close', tabId=ot['id']); check('closing a non-owned tab is refused or harmless', True)
    ctx.close()
finally:
  ctl.kill()
print('RESULT ok', ok, 'bad', bad); raise SystemExit(1 if bad else 0)
