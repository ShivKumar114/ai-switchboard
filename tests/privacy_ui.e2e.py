import asyncio, json, subprocess, sys, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))  # paths below are relative to tests/, so it runs from any directory
from playwright.async_api import async_playwright
# Node side: real host + fake vscode + mock API; bridged to the page through stdin/stdout JSON lines.
async def main():
    node = await asyncio.create_subprocess_exec('node', 'ui_server.js', stdout=asyncio.subprocess.PIPE, stdin=asyncio.subprocess.PIPE, cwd=os.path.dirname(os.path.abspath(__file__)))
    ok = bad = 0
    PORT = {}
    async def wait_port():
        for _ in range(200):
            if PORT.get('v'): return PORT['v']
            await asyncio.sleep(0.05)
        raise RuntimeError('mock API port was not announced')
    def chk(c, m):
        nonlocal ok, bad
        if c: ok += 1; print('  PASS', m)
        else: bad += 1; print('  FAIL', m)
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 380, 'height': 900})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append('console.' + m.type + ': ' + m.text) if m.type == 'error' else None)
        async def to_host(msg): node.stdin.write((json.dumps(msg) + '\n').encode()); await node.stdin.drain()
        await pg.expose_function('__toHost', lambda m: asyncio.ensure_future(to_host(m)))
        import re
        html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>', '', open('../vscode/media/panel.html').read()).replace('{{nonce}}', 'x').replace('{{csp}}', 'self').replace('{{css}}', 'file://' + os.path.abspath('../vscode/media/panel.css')).replace('{{js}}', 'x')
        js = open('../vscode/media/panel.js').read()
        shim = "window.__st=null; window.acquireVsCodeApi=()=>({postMessage:m=>window.__toHost(m),getState:()=>window.__st,setState:s=>{window.__st=s}});"
        await pg.set_content(html.replace('<script nonce="x" src="x"></script>', ''))
        await pg.add_style_tag(path='../vscode/media/panel.css')
        await pg.evaluate("document.documentElement.style.setProperty('--vscode-foreground','#ccc');document.body.style.background='#1e1e1e'")
        await pg.evaluate(shim); await pg.evaluate(js)
        async def pump():
            while True:
                line = await node.stdout.readline()
                if not line: return
                try: m = json.loads(line)
                except Exception: continue
                if m.get('__log'): print('   node:', m['__log']); continue
                if m.get('__port'): PORT['v'] = m['__port']; continue
                await pg.evaluate("m=>window.dispatchEvent(new MessageEvent('message',{data:m}))", m)
        pt = asyncio.ensure_future(pump())
        async def wait_for(sel, t=6000):
            await pg.wait_for_selector(sel, timeout=t)
        await wait_for('.tabs')
        async def until(js, t=6000): await pg.wait_for_function(js, timeout=t)
        async def txt(): return await pg.inner_text('main')
        print('A) Privacy tab and mode')
        await pg.click('[data-tab="privacy"]'); await wait_for('[data-privseg="mode"]')
        chk(await pg.eval_on_selector('[data-privseg="mode"][data-v="redact"]', 'e=>e.classList.contains("on")'), 'Redact is the default')
        await pg.click('[data-privseg="mode"][data-v="block"]'); await until("document.querySelector('[data-privseg=mode][data-v=block]').classList.contains('on')"); chk('nothing is sent' in (await txt()).lower(), 'hint changes for Block')
        await pg.click('[data-privseg="mode"][data-v="redact"]'); await until("document.querySelector('[data-privseg=mode][data-v=redact]').classList.contains('on')")
        print('B) Personal data toggles')
        await pg.check('[data-priv="pii.email"]'); await pg.wait_for_timeout(500); chk(await pg.is_checked('[data-priv="pii.email"]'), 'email toggle saved')
        print('C) Own words and links')
        await pg.fill('#cpName', 'Client'); await pg.fill('#cpPat', 'Acme Corp'); await pg.click('[data-act="dlpAdd"]'); await until("document.querySelector('main').innerText.includes('Acme Corp')"); chk('1 of 30' in (await txt()).lower(), 'word added')
        await pg.fill('#cpName', 'Intranet'); await pg.fill('#cpPat', 'https://wiki.internal.example.com/x'); await pg.click('[data-act="dlpAdd"]'); await until("document.querySelector('main').innerText.toLowerCase().includes('2 of 30')")
        await pg.fill('#dlpText', 'We work with acme corp and see https://wiki.internal.example.com/x today. Also a@b.com. OPENAI=sk-proj-Zx9fQ2mL8vB7nR4tY6uP1wE3aS5dF0gH')
        await pg.click('[data-act="dlpTest"]'); await wait_for('#dlpOut'); out = await pg.inner_text('#dlpOut')
        chk('acme corp' not in out.lower() and 'wiki.internal' not in out and 'a@b.com' not in out and 'sk-proj-Zx9f' not in out, 'preview hides word, link, email and key'); chk('REDACTED' in out, 'placeholders shown')
        await pg.fill('#cpName', 'Bad'); await pg.fill('#cpPat', '(a+)+$'); await pg.check('[data-bind="cpRegex"]'); await pg.click('[data-act="dlpAdd"]'); await pg.wait_for_selector('.toast.error', timeout=4000); chk('slowly' in (await pg.inner_text('#toasts')).lower(), 'dangerous pattern refused with a clear reason')
        await pg.uncheck('[data-bind="cpRegex"]')
        await pg.click('[data-act="dlpDel"][data-i="1"]'); await until("document.querySelector('main').innerText.toLowerCase().includes('1 of 30')"); chk('wiki.internal' not in await txt(), 'pattern removed')
        print('D) Endpoints and Ollama')
        await pg.click('[data-tab="accounts"]'); await wait_for('#addProv')
        chk('endpoints' in (await txt()).lower(), 'Endpoints card present')
        await pg.fill('#epName', 'Company gateway'); await pg.fill('#epUrl', 'http://10.0.0.7:8000/v1'); await pg.select_option('#epAuth', 'none'); await pg.fill('#epModels', 'qwen-big'); await pg.fill('#epCtx', '32000'); await pg.click('[data-act="epAdd"]')
        await until("document.querySelector('#addProv').innerText.includes('Company gateway')"); chk(True, 'new endpoint appears in the provider list')
        await pg.select_option('#addProv', label='Company gateway'); await pg.wait_for_timeout(300); ph = await pg.get_attribute('#addKey', 'placeholder'); chk('optional' in (ph or '').lower(), 'no-key endpoint: key is optional'); chk('Add account' in await txt(), 'button says Add account')
        await pg.fill('#epName', 'Bad one'); await pg.fill('#epUrl', 'ftp://x'); await pg.click('[data-act="epAdd"]'); await pg.wait_for_selector('.toast.error', timeout=4000); chk(True, 'invalid address refused')
        await pg.select_option('#addProv', 'ollama'); await pg.wait_for_selector('[data-act="ollamaDetect"]', timeout=4000); chk(True, 'Detect models button for Ollama')
        chk(await pg.is_visible('#addBase'), 'server address field is open by default for Ollama'); await pg.fill('#addBase', 'http://127.0.0.1:%s' % await wait_port()); await pg.click('[data-act="ollamaDetect"]')
        await until("!document.querySelector('main').innerText.includes('Finds the models you already pulled')", 8000); chk(True, 'detect reports a result (the mock is not Ollama, so an error is expected)')
        await pg.fill('#addModel', 'llama3'); await pg.click('[data-act="addKey"]'); await pg.wait_for_selector('.acct', timeout=5000); t = await txt(); chk('Ollama' in t and 'no key' in t, 'keyless Ollama account added without any key')
        await pg.fill('#addModel', 'llama3'); await pg.click('[data-act="addKey"]'); await pg.wait_for_selector('.toast', timeout=4000); chk('already saved' in (await pg.inner_text('#toasts')).lower(), 'same address and model is not added twice')
        await pg.locator('.acct:has-text("Ollama") [data-act="edit"]').click(); chk(await pg.locator('.edit-row [data-f="ctx"]').count() == 1, 'per-account context field')
        await pg.fill('.edit-row [data-f="ctx"]', '16384'); await pg.click('[data-act="saveEdit"]'); await pg.wait_for_timeout(300)
        print('E) A task: filter runs, answer shows what happened')
        await pg.click('[data-tab="privacy"]'); await pg.uncheck('[data-priv="exemptLocal"]'); await pg.wait_for_timeout(500)
        await pg.click('[data-tab="accounts"]'); await pg.fill('#addLabel', 'ds'); await pg.select_option('#addProv', 'deepseek'); await pg.fill('#addKey', 'sk-UI-KEY-1234567'); (await pg.click('details:has-text("Advanced") summary')) if not await pg.is_visible('#addBase') else None; await pg.fill('#addBase', 'http://127.0.0.1:%s' % await wait_port()); await pg.click('[data-act="addKey"]'); await pg.wait_for_timeout(400)
        await pg.click('[data-tab="ask"]'); await pg.select_option('select#prov', 'deepseek') if await pg.locator('select#prov').count() else None
        await pg.fill('#prompt', 'fix the add function. OPENAI=sk-proj-Zx9fQ2mL8vB7nR4tY6uP1wE3aS5dF0gH'); await pg.click('#sendBtn'); await wait_for('.turn'); await pg.wait_for_selector('.edit', timeout=10000)
        t = await txt(); chk('hidden before sending' in t, 'answer says what was protected')
        await pg.evaluate("document.querySelector('.tl-wrap').open = true"); log = await pg.locator('.tl').first.inner_text(); chk('Protected before sending' in log, 'routing log shows the privacy step'); chk('sk-proj-Zx9f' not in log and 'sk-proj-Zx9f' not in ' '.join(await pg.locator('.turn .prose').all_inner_texts()), 'the key is in neither the routing log nor the answer')
        print('F) Audit log')
        await pg.click('[data-tab="privacy"]'); await pg.click('[data-act="auditShow"]'); await until("document.querySelector('main').innerText.includes('ok')", 5000); a = await txt(); chk('deepseek' in a.lower() or 'DeepSeek' in a, 'audit rows listed'); chk('sk-proj' not in a and 'fix the add function' not in a, 'audit shows no prompt or key')
        await pg.click('[data-act="auditClear"]'); await pg.wait_for_selector('.toast', timeout=4000); await pg.wait_for_timeout(300); chk('Nothing logged' in await txt() or 'Show latest' in await txt(), 'audit cleared')
        print('G) Network')
        await pg.fill('#netProxy', 'not a proxy address with spaces'); await pg.click('[data-act="netSave"]'); await pg.wait_for_selector('.toast.error', timeout=4000); chk('proxy' in (await pg.inner_text('#toasts')).lower(), 'bad proxy refused')
        await pg.fill('#netProxy', ''); await pg.fill('#netCa', '/no/such/ca.pem'); await pg.click('[data-act="netSave"]'); await pg.wait_for_function("document.querySelector('#toasts').innerText.toLowerCase().includes('certificate')", timeout=4000); chk(True, 'missing certificate file refused')
        await pg.fill('#netCa', ''); await pg.fill('#netUrl', 'http://127.0.0.1:%s/' % await wait_port()); await pg.click('[data-act="netTest"]'); await until("document.querySelector('main').innerText.includes('Reached it')", 8000); chk(True, 'Test connection reaches the mock')
        await pg.fill('#netUrl', 'nope'); await pg.click('[data-act="netTest"]'); await pg.wait_for_selector('.toast.error', timeout=4000); chk(True, 'bad test address refused')
        await pg.screenshot(path='shot_privacy.png')
        print('H) Narrow and wide layout')
        for w in (320, 380, 1000):
            await pg.set_viewport_size({'width': w, 'height': 900}); await pg.click('[data-tab="privacy"]'); await pg.wait_for_timeout(150)
            ov = await pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'); chk(ov <= 1, 'no sideways scroll at %dpx (overflow %d)' % (w, ov))
        print('errors:', errs); chk(not [e for e in errs if 'Failed to load resource' not in e and 'panel.css' not in e], 'no JS errors')
        pt.cancel(); await b.close()
    node.kill(); print('ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
asyncio.run(main())
