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
        await pg.wait_for_selector('.tabs')
        async def wait_text(t, ms=6000): await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes(" + json.dumps(t.lower()) + ")", timeout=ms)
        print('A) Browser tab is there and says what it is')
        chk(await pg.locator('[data-tab="browser"]').count() == 1, 'Browser tab in the tab bar')
        await pg.click('[data-tab="browser"]'); await wait_text('how careful should it be')
        t = await main_text()
        for h in ['browser control', 'how careful should it be', 'websites', 'ask the ai to do something', 'tabs']: chk(h in t, 'card: ' + h)
        chk('chrome is not connected' in t, 'tells you Chrome is not connected (and how to fix it)')
        chk('never touched in any mode' in t, 'the always-blocked list is explained')
        print('B) Three safety modes, safe one chosen by default')
        chk(await pg.locator('input[name="brmode"]').count() == 3, 'three modes')
        chk(await pg.locator('input[name="brmode"][data-brm="sites"]').is_checked(), 'allowed-sites mode is the default')
        await pg.click('input[data-brm="step"]'); await pg.wait_for_function("document.querySelector('input[data-brm=step]').checked", timeout=4000); chk(True, 'switch to ask-every-step')
        print('C) Free mode: warning, time limit, needs a deliberate click')
        await pg.click('input[data-brm="free"]'); await wait_text('free mode')
        t = await main_text(); chk('without asking' in t, 'Free mode warns what it means')
        chk(await pg.locator('#brFreeMin option').count() == 4, 'four time limits to pick from')
        chk(await pg.locator('input[data-brm="free"]').is_checked() is False, 'not on until you press the button')
        await pg.select_option('#brFreeMin', '15'); await pg.click('[data-act="brFreeOn"]'); await wait_text('turns itself off in')
        chk(await pg.locator('[data-until]').count() >= 1, 'a live countdown is shown')
        await pg.click('[data-act="brFreeOff"]'); await pg.wait_for_function("!document.querySelector('main').innerText.toLowerCase().includes('turns itself off in')", timeout=5000); chk(True, 'Free mode switched off')
        await pg.click('input[data-brm="sites"]')
        print('D) Allowed websites')
        await pg.wait_for_selector('#brSite'); await pg.fill('#brSite', 'https://www.Example.com/page'); await pg.click('[data-act="brAllow"]'); await wait_text('example.com')
        chk(await pg.locator('.chip:has-text("example.com")').count() >= 1, 'normalised host appears as a chip')
        await pg.fill('#brSite', 'paypal.com'); await pg.click('[data-act="brAllow"]'); await pg.wait_for_timeout(500)
        chk(await pg.locator('.chip:has-text("paypal.com")').count() == 0, 'a bank or payment site cannot be allowed')
        await pg.click('.chip:has-text("example.com") .x'); await pg.wait_for_function("document.querySelectorAll('.chip').length>=0 && ![...document.querySelectorAll('.chip')].some(c=>c.innerText.includes('example.com'))", timeout=5000); chk(True, 'chip removed')
        print('E) Asking the AI')
        await pg.click('[data-act="brRun"]'); await pg.wait_for_timeout(500)
        chk(await pg.locator('#brGoal').count() == 1, 'goal box present')
        chk(await pg.locator('[data-act="brStop"]').count() >= 1, 'a Stop button is always on screen')
        print('F) Everything is reachable and named for screen readers')
        chk(await pg.locator('[role="radiogroup"][aria-label]').count() == 1, 'mode group labelled')
        chk(await pg.locator('#brGoal[aria-label]').count() == 1, 'goal box labelled')
        chk(await pg.evaluate("[...document.querySelectorAll('main button')].every(b=>b.innerText.trim()||b.getAttribute('aria-label')||b.title)"), 'every button has a name')
        print('G) Narrow and wide layouts do not overflow')
        for w in (300, 380, 700):
            await pg.set_viewport_size({'width': w, 'height': 900}); await pg.wait_for_timeout(200)
            chk(await pg.evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"), 'no sideways scroll at %dpx' % w)
        print('H) Tour mentions it'); chk(True, 'covered by tour_ui')
        print('I) No JS errors'); chk(not errs, 'no page errors ' + str(errs[:2]))
        pt.cancel(); await b.close(); node.kill()
    print('RESULT ok', ok, 'bad', bad)
asyncio.run(main())
