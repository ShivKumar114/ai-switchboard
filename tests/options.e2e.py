# Control center page in headless Chrome with a stubbed chrome.runtime (the logic behind it is covered by chrome_bg.test.js)
import os, sys, json
from playwright.sync_api import sync_playwright
CH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'chrome') + '/'
ok = bad = 0
def check(n, c, d=''):
    global ok, bad
    if c: ok += 1; print('PASS', n)
    else: bad += 1; print('FAIL', n, str(d)[:300])
STUB = '''
window.__sent = []; window.__opened = 0; window.__clip = '';
window.__S = { paired: true, connected: true, error: '', running: '', cfg: { port: 47821, windowMode: 'peek', keepOpenOnError: true }, version: '0.2.0',
  sessions: [{ sid: 'a1', provider: 'deepseek', label: 'Work <b>x</b>', identity: 'al***@x.com', state: 'ok', savedAt: Date.now() - 7200000, note: '' },
             { sid: 'b2', provider: 'claude', label: 'Old', identity: '', state: 'expired', savedAt: Date.now() - 86400000 * 3, note: 'login expired' }],
  log: [{ at: Date.now(), level: 'info', msg: 'connected' }] };
window.chrome = { runtime: { openOptionsPage() { window.__opened++; }, sendMessage(m, cb) { window.__sent.push(m); setTimeout(() => {
  if (m.type === 'POPUP_STATUS') return cb(JSON.parse(JSON.stringify(window.__S)));
  if (m.type === 'POPUP_DIAG') return cb({ ok: true, text: '{"app":"switchboard-bridge"}' });
  if (m.type === 'POPUP_CMD' && m.cmd === 'site_probe') return cb({ ok: true, data: { message: 'DeepSeek: logged in · chat box: found (selector) · answers on page: 0' } });
  if (m.type === 'POPUP_CMD' && m.cmd === 'session_test') return cb({ ok: false, error: 'DeepSeek login "Old" is expired' });
  if (m.type === 'POPUP_CMD' && m.cmd === 'session_rename') { window.__S.sessions[0].label = m.args.label; return cb({ ok: true, data: { message: 'Renamed' } }); }
  if (m.type === 'POPUP_CMD' && m.cmd === 'session_remove') { window.__S.sessions = window.__S.sessions.filter(s => s.sid !== m.args.sid); return cb({ ok: true, data: { message: 'Removed' } }); }
  cb({ ok: true, data: { message: 'Done' } }); }, 10); } } };
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__clip = t; } } });
'''
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1000, 'height': 900}); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    pg.add_init_script(STUB); pg.goto('file://' + CH + 'options.html'); pg.wait_for_selector('#rows tr')
    check('status shows connected', 'Connected' in pg.inner_text('#status'))
    check('two logins listed with count', pg.locator('#rows tr').count() == 2 and '(2)' in pg.inner_text('#count'))
    check('label is escaped, not rendered as HTML', pg.locator('#rows b').count() == 0 and 'Work <b>x</b>' in pg.inner_text('#rows'))
    check('state chips', pg.locator('.st.ok').count() == 1 and pg.locator('.st.bad').count() == 1)
    pg.click('#rows tr:first-child button[data-a=rename]'); pg.fill('#rows input', 'Main'); pg.keyboard.press('Enter'); pg.wait_for_function("document.querySelector('#rows .nm') && document.querySelector('#rows .nm').textContent === 'Main'", timeout=6000)
    check('rename works', True)
    pg.click('#rows tr:first-child button[data-a=rename]'); pg.fill('#rows input', 'Nope'); pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
    check('escape cancels rename', pg.inner_text('#rows .nm') == 'Main' and not any(m.get('cmd') == 'session_rename' and m['args']['label'] == 'Nope' for m in pg.evaluate('window.__sent')))
    pg.click('#rows tr:nth-child(2) button[data-a=test]'); pg.wait_for_selector('#toast.bad', timeout=4000)
    check('failed test shows an error toast', 'expired' in pg.inner_text('#toast'))
    pg.click('#rows tr:nth-child(2) button[data-a=remove]'); pg.wait_for_function("document.querySelectorAll('#rows tr').length === 1", timeout=6000)
    check('remove (after confirm) updates the list', True)
    pg.select_option('#prov', 'gemini'); check('gemini switches the label to an account number', 'Google account' in pg.inner_text('#lbllabel'))
    pg.fill('#lbl', '1'); pg.click('#savelogin'); pg.wait_for_timeout(300)
    sv = [m for m in pg.evaluate('window.__sent') if m.get('cmd') == 'session_save'][-1]
    check('gemini save sends index, not a label', sv['args'] == {'provider': 'gemini', 'index': '1', 'label': ''}, sv)
    pg.click('#probes button[data-p=deepseek]'); pg.wait_for_function("document.getElementById('probeout').textContent.includes('chat box')", timeout=5000)
    check('site check prints one line per finding', pg.inner_text('#probeout').count('\n') == 2)
    pg.fill('#port', '80'); pg.click('#save'); pg.wait_for_timeout(200)
    check('bad port is rejected without saving', not any(m['type'] == 'POPUP_SAVE' for m in pg.evaluate('window.__sent')))
    pg.fill('#port', '47900'); pg.fill('#token', 'T'); pg.click('#save'); pg.wait_for_timeout(300)
    sv = [m for m in pg.evaluate('window.__sent') if m['type'] == 'POPUP_SAVE'][-1]
    check('save sends token, port and mode', sv['token'] == 'T' and sv['port'] == 47900 and sv['windowMode'] == 'peek', sv)
    pg.click('#diag'); pg.wait_for_timeout(300); check('copy diagnostics', 'switchboard-bridge' in pg.evaluate('window.__clip'))
    check('log is shown', 'connected' in pg.inner_text('#log'))
    pg.set_viewport_size({'width': 380, 'height': 800}); pg.wait_for_timeout(150); w = pg.evaluate('[document.documentElement.scrollWidth, window.innerWidth, [...document.querySelectorAll("body *")].filter(e => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0,4).map(e => e.tagName + (e.id ? "#" + e.id : "") + "." + e.className)]'); check('no horizontal scroll on a narrow window', w[0] <= w[1] + 1, w)
    pg2 = ctx.new_page(); pg2.on('pageerror', lambda e: errs.append(str(e))); pg2.add_init_script(STUB); pg2.goto('file://' + CH + 'popup.html'); pg2.wait_for_timeout(300)
    pg2.click('#center'); check('popup opens the control center', pg2.evaluate('window.__opened') == 1)
    pg2.click('#diag'); pg2.wait_for_timeout(300); check('popup copies diagnostics', 'switchboard-bridge' in pg2.evaluate('window.__clip'))
    check('no JavaScript errors', not errs, errs); br.close()
print('RESULT ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
