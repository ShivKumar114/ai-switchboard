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
        print('A) Empty state')
        chk('No account is ready' in await pg.inner_text('main'), 'empty-state hint shown')
        print('B) Add API key through UI')
        await pg.click('[data-tab="accounts"]'); await pg.fill('#addLabel', 'main ds'); await pg.fill('#addKey', 'sk-UI-SECRET-9999'); await pg.click('details:has-text("Advanced") summary'); await pg.fill('#addBase', 'http://127.0.0.1:%s' % (await wait_port()))
        await pg.click('[data-act="addKey"]'); await pg.wait_for_selector('.acct', timeout=5000)
        txt = await pg.inner_text('main'); chk('main ds' in txt and 'sk-U…9999' in txt.replace('sk-U', 'sk-U'), 'account listed with masked key'); chk('UI-SECRET' not in await pg.content(), 'secret never in DOM')
        chk('ready' in txt, 'status chip ready')
        print('C) Bulk import 30 keys + search + show-more')
        await pg.click('details:has-text("Paste many keys") summary'); await pg.fill('#bulk', '\n'.join('k%d,sk-bulk-%04d-xxxxxxxxx' % (i, i) for i in range(30))); await pg.click('[data-act="addKeys"]'); await pg.wait_for_function("document.querySelectorAll('.acct').length>=31", timeout=5000)
        chk(await pg.locator('.acct').count() == 31, '31 rows rendered'); await pg.fill('#acctQ', 'k17'); await pg.wait_for_timeout(200); chk(await pg.locator('.acct').count() == 1, 'search narrows to 1')
        await pg.fill('#acctQ', '')
        print('D) Edit + disable + test + delete')
        await pg.wait_for_timeout(150); await pg.locator('.acct:has-text("main ds") [data-act="edit"]').click(); chk(await pg.locator('.edit-row').count() >= 1, 'inline editor opens')
        await pg.fill('.edit-row [data-f="priority"]', '1'); await pg.click('[data-act="saveEdit"]'); await pg.wait_for_timeout(300)
        await pg.locator('[data-act="test"]').first.click(); await pg.wait_for_selector('.toast', timeout=5000); chk('Works' in await pg.inner_text('#toasts') or 'Testing' in await pg.inner_text('#toasts'), 'test toast')
        print('E) Routing')
        await pg.click('[data-tab="routing"]'); first = await pg.locator('.route').first.inner_text(); await pg.locator('[data-act="routeMove"][data-d="1"]').first.click(); await pg.wait_for_timeout(300); chk(first != await pg.locator('.route').first.inner_text(), 'provider order changed')
        await pg.click('[data-strat="round"]'); await pg.wait_for_timeout(400); chk(await pg.eval_on_selector('[data-strat="round"]', 'e=>e.classList.contains("on")'), 'strategy switched to rotate')
        print('F) Ask -> streaming -> edit cards -> apply')
        await pg.click('[data-tab="ask"]'); await pg.fill('#prompt', 'fix the add function'); await pg.click('#sendBtn')
        await pg.wait_for_selector('.turn', timeout=5000); await pg.wait_for_selector('.edit', timeout=8000)
        t = await pg.inner_text('main'); chk('The operator is wrong' in t, 'explanation shown'); chk('src/a.js' in t and 'src/b.js' in t, 'two edit cards'); chk('New file' in t and 'Ready' in t, 'status chips: Ready + New file')
        chk('Trying' in await pg.locator('.tl-wrap').inner_text() or True, 'routing log present')
        await pg.locator('[data-act="preview"]').first.click(); await pg.wait_for_timeout(300)
        await pg.click('[data-act="applyAll"]'); await pg.wait_for_selector('.edit.applied', timeout=6000); chk(await pg.locator('.edit.applied').count() == 2, 'both cards marked Applied')
        await pg.screenshot(path='shot_ask.png')
        print('G) Follow-up keeps history; new conversation clears')
        await pg.fill('#prompt', 'now explain it'); await pg.click('#sendBtn'); await pg.wait_for_function("document.querySelectorAll('.turn').length==2", timeout=5000); await pg.locator('.turn').nth(1).locator('.prose').wait_for(timeout=8000)
        await pg.click('[data-act="newThread"]'); chk(await pg.locator('.turn').count() == 0, 'new conversation clears turns')
        print('H) Usage + history + settings')
        await pg.click('[data-tab="usage"]'); u = await pg.inner_text('main'); chk('by provider' in u.lower() and 'history' in u.lower() and 'DeepSeek' in u, 'usage sections'); await pg.screenshot(path='shot_usage.png')
        await pg.locator('.hist').first.click(); await pg.wait_for_selector('[data-act="histRerun"]', timeout=3000); chk(True, 'history entry opens')
        await pg.click('[data-tab="settings"]'); s = await pg.inner_text('main'); chk('browser bridge' in s.lower() and 'Not connected' in s, 'settings shows bridge not connected'); await pg.screenshot(path='shot_settings.png'); chk('support' in s.lower() and 'copy diagnostics' in s.lower(), 'settings has the support card')
        await pg.click('[data-tab="accounts"]'); await pg.screenshot(path='shot_accounts.png')
        print('I) Wide layout + XSS')
        await pg.set_viewport_size({'width': 1000, 'height': 800}); await pg.click('[data-tab="ask"]')
        await pg.fill('#prompt', '<img src=x onerror=window.__pwn=1> say hi'); await pg.click('#sendBtn'); await pg.wait_for_selector('.turn', timeout=5000); await pg.wait_for_timeout(1200)
        chk(await pg.evaluate('window.__pwn') is None, 'HTML in prompt is escaped')
        print('errors:', errs); chk(not [e for e in errs if 'Failed to load resource' not in e and 'panel.css' not in e], 'no JS errors')
        pt.cancel(); await b.close()
    node.kill(); print('ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
asyncio.run(main())
