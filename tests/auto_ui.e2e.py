import asyncio, json, os, re
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); ok = bad = 0
def chk(c, m):
    global ok, bad
    if c: ok += 1; print('  PASS', m)
    else: bad += 1; print('  FAIL', m)
async def main():
    node = await asyncio.create_subprocess_exec('node', 'ui_server.js', stdout=asyncio.subprocess.PIPE, stdin=asyncio.subprocess.PIPE, cwd=HERE)
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 380, 'height': 900}); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        async def to_host(msg): node.stdin.write((json.dumps(msg) + '\n').encode()); await node.stdin.drain()
        await pg.expose_function('__toHost', lambda m: asyncio.ensure_future(to_host(m)))
        html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>', '', open(HERE + '/../vscode/media/panel.html').read()).replace('{{nonce}}', 'x').replace('{{csp}}', 'self').replace('{{css}}', 'x')
        shim = "window.__st=null; window.acquireVsCodeApi=()=>({postMessage:m=>window.__toHost(m),getState:()=>window.__st,setState:s=>{window.__st=s}});"
        await pg.set_content(re.sub(r'<script[^>]*src="[^"]*"[^>]*></script>', '', html)); await pg.add_style_tag(path=HERE + '/../vscode/media/panel.css')
        await pg.evaluate("document.documentElement.style.setProperty('--vscode-foreground','#ccc');document.body.style.background='#1e1e1e'")
        await pg.evaluate(shim); await pg.evaluate(open(HERE + '/../vscode/media/panel.js').read())
        async def pump():
            while True:
                line = await node.stdout.readline()
                if not line: return
                try: m = json.loads(line)
                except Exception: continue
                if m.get('__log'): continue
                await pg.evaluate("m=>window.dispatchEvent(new MessageEvent('message',{data:m}))", m)
        pt = asyncio.ensure_future(pump())
        async def main_text(): return (await pg.inner_text('main')).lower()
        await pg.wait_for_selector('.tabs'); await pg.click('[data-tab="auto"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('applying edits')", timeout=6000)
        t = await main_text()
        print('A) Automation tab renders every card')
        for h in ['Applying edits', 'How a task is run', 'Run my checks after edits', 'Smart routing', 'Quiet hours', 'Alerts', 'Git', 'Project index', 'Prompt templates', 'Backup and move']:
            chk(h.lower() in t, 'card: ' + h)
        chk('ask me first' in t, 'apply modes shown')
        print('B) Apply mode switch + limits')
        await pg.click('[data-autoseg="apply.mode"][data-v="small"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('changed lines per file')", timeout=5000); chk(True, 'small mode shows its limits')
        await pg.click('[data-autoseg="apply.mode"][data-v="ask"]')
        await pg.wait_for_function("!document.querySelector('main').innerText.toLowerCase().includes('changed lines per file')", timeout=5000); chk(True, 'ask mode hides the limits')
        print('C) Verify command needs confirmation')
        await pg.fill('#vcmd', 'node -e "process.exit(0)"'); await pg.click('[data-act="vSave"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('not confirmed')", timeout=5000); chk(True, 'unconfirmed state shown')
        chk(await pg.locator('[data-act="vTest"]').count() == 0, 'Test now hidden until confirmed')
        await pg.click('[data-act="vConfirm"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('confirmed')", timeout=5000); chk(True, 'confirmed after the button')
        await pg.click('[data-act="vTest"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('last check')", timeout=15000); chk('passed' in (await main_text()).lower() or 'ok' in (await main_text()).lower(), 'Test now ran and showed the result')
        await pg.fill('#vcmd', 'node -e "process.exit(1)"'); await pg.click('[data-act="vSave"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('not confirmed')", timeout=5000); chk(True, 'changing the command asks again')
        print('D) Smart routing toggle')
        await pg.check('[data-auto="smartRouting.enabled"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('answers needed')", timeout=5000); chk(True, 'smart routing options appear')
        print('E) Quiet hours add and remove')
        await pg.check('[data-auto="quiet.enabled"]'); await pg.wait_for_timeout(150)
        await pg.fill('[data-bind="qwFrom"]', '22:00'); await pg.fill('[data-bind="qwTo"]', '07:00'); await pg.click('[data-act="qwAdd"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('22:00')", timeout=5000); chk(True, 'window listed')
        await pg.locator('[data-act="qwDel"]').first.click()
        await pg.wait_for_function("!document.querySelector('main').innerText.toLowerCase().includes('22:00 –')", timeout=5000); chk(True, 'window removed')
        print('F) Templates')
        chk('explain' in await main_text() or 'built-in' in await main_text(), 'built-in templates listed')
        await pg.fill('#tpName', 'Add checks'); await pg.fill('#tpText', 'Add input validation to {{selection}}'); await pg.click('[data-act="tmplSave"]')
        await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('add checks')", timeout=5000); chk(True, 'custom template saved')
        print('G) Ask tab extras')
        await pg.click('[data-tab="ask"]'); await pg.wait_for_selector('[data-bind="mode"]'); chk(await pg.locator('[data-bind="mode"] option').count() >= 4, 'run-mode select has all modes')
        chk(await pg.locator('#tmplPick').count() == 1, 'template picker present')
        print('H) Usage health card')
        await pg.click('[data-tab="usage"]'); await pg.wait_for_timeout(300); chk(len(await main_text()) > 20, 'usage tab renders')
        print('I) No JS errors'); chk(not errs, 'no page errors ' + str(errs[:2]))
        pt.cancel(); await b.close(); node.kill()
    print('RESULT ok', ok, 'bad', bad)
asyncio.run(main())
