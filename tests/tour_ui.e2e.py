import asyncio, json, subprocess, sys, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))  # paths below are relative to tests/, so it runs from any directory
from playwright.async_api import async_playwright
# Node side: real host + fake vscode + mock API; bridged to the page through stdin/stdout JSON lines.
async def main():
    node = await asyncio.create_subprocess_exec('node', 'ui_server.js', stdout=asyncio.subprocess.PIPE, stdin=asyncio.subprocess.PIPE, cwd=os.path.dirname(os.path.abspath(__file__)), env=dict(os.environ, SB_TOUR='1'))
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
        await pg.set_viewport_size({'width': 420, 'height': 900})
        async def rect(sel): return await pg.evaluate("s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,d:getComputedStyle(e).display}}", sel)
        def inside(o, i): return i and o['l'] <= i['l'] + 1 and o['t'] <= i['t'] + 1 and o['r'] >= i['r'] - 1 and o['b'] >= i['b'] - 1
        def overlap(a, b): return not (a['r'] <= b['l'] or b['r'] <= a['l'] or a['b'] <= b['t'] or b['b'] <= a['t'])
        print('A) Starts by itself on first run')
        await pg.wait_for_selector('#tour', timeout=5000); chk(True, 'tour opens automatically with no accounts')
        chk('Welcome' in await pg.inner_text('#tourT'), 'first step is the welcome'); chk('step 1 of' in (await pg.inner_text('#tourN')).lower(), 'progress is shown')
        chk(await pg.get_attribute('#tour', 'role') == 'dialog' and await pg.get_attribute('#tour', 'aria-modal') == 'true', 'is an accessible dialog')
        chk(await pg.evaluate("document.activeElement && document.activeElement.id") == 'tourNext', 'focus is on the Next button')
        print('B) Walk every step: the highlight sits on the right thing and the text never covers it')
        titles = [await pg.inner_text('#tourT')]; n = 1
        for w in (420, 1000):
            await pg.set_viewport_size({'width': w, 'height': 900})
            while await pg.inner_text('#tourNext') != 'Done':
                await pg.click('#tourNext'); await pg.wait_for_timeout(260); t = await pg.inner_text('#tourT')
                if w == 420: titles.append(t); n += 1
                hole = await rect('#tourHole'); card = await rect('#tourCard')
                if hole and hole['d'] != 'none':
                    sel = await pg.evaluate("(()=>{const t=document.querySelector('.tab.on');return t?t.dataset.tab:''})()")
                    chk(hole['b'] - hole['t'] > 8 and hole['r'] - hole['l'] > 8, '%dpx %s: highlight has a size' % (w, t))
                    chk(not overlap(hole, card), '%dpx %s: explanation does not cover the highlight' % (w, t))
                    chk(hole['t'] >= 0 and hole['b'] <= 902 and hole['l'] >= 0 and hole['r'] <= w + 2, '%dpx %s: highlight is on screen' % (w, t))
            # back to the start for the second width
            if w == 420:
                for _ in range(15): await pg.keyboard.press('ArrowLeft')
                await pg.wait_for_timeout(300)
        chk(len(titles) == 14 and len(set(titles)) == 14, 'fourteen distinct steps (%d)' % len(titles))
        print('C) Highlight matches the tab it explains')
        for tab in ('accounts', 'ask', 'routing', 'auto', 'codex', 'privacy', 'usage', 'settings'):
            await pg.evaluate("t=>{window.__goto=t}", tab)
        await pg.keyboard.press('ArrowLeft'); await pg.wait_for_timeout(200)
        await pg.set_viewport_size({'width': 420, 'height': 900})
        for _ in range(15): await pg.keyboard.press('ArrowLeft')
        await pg.wait_for_timeout(250)
        for i in range(1, 12):
            await pg.keyboard.press('ArrowRight'); await pg.wait_for_timeout(280)
            if i in (1, 4, 5, 6, 7, 8, 9, 10, 11):
                tab = await pg.evaluate("document.querySelector('.tab.on').dataset.tab"); hole = await rect('#tourHole'); tabr = await rect('.tab.on')
                chk(inside(hole, tabr), 'step %d: the highlight surrounds the %s tab' % (i + 1, tab))
        print('D) Blocks the page behind it; keyboard works')
        await pg.screenshot(path='shot_tour.png')
        await pg.keyboard.press('ArrowLeft'); await pg.keyboard.press('ArrowLeft'); await pg.wait_for_timeout(250)
        before = await pg.evaluate("document.querySelector('.tab.on').dataset.tab"); ur = await rect('[data-tab="usage"]'); await pg.mouse.click((ur['l'] + ur['r']) / 2, (ur['t'] + ur['b']) / 2); await pg.wait_for_timeout(250)
        chk(await pg.evaluate("document.querySelector('.tab.on').dataset.tab") == before, 'clicking behind the overlay does nothing')
        await pg.keyboard.press('Tab'); await pg.keyboard.press('Tab'); await pg.keyboard.press('Tab'); await pg.keyboard.press('Tab'); chk(await pg.evaluate("!!document.activeElement.closest('#tourCard')"), 'Tab stays inside the tour')
        print('E) Leaving')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300); chk(await pg.locator('#tour').count() == 0, 'Escape closes it')
        await pg.click('[data-tab="settings"]'); await pg.click('[data-act="tour"]'); await pg.wait_for_selector('#tour', timeout=4000); chk('Welcome' in await pg.inner_text('#tourT'), 'Take the tour in Settings starts it')
        await pg.click('#tourNext'); await pg.wait_for_timeout(300); await pg.click('#tourSkip'); await pg.wait_for_timeout(300)
        chk(await pg.locator('#tour').count() == 0 and await pg.evaluate("document.querySelector('.tab.on').dataset.tab") == 'settings', 'Skip returns to the tab you were on')
        await pg.click('[data-tab="accounts"]'); chk('New here' in await pg.inner_text('main'), 'Accounts tab offers the tour when empty')
        await pg.click('[data-act="tour"]'); await pg.wait_for_selector('#tour')
        for _ in range(13): await pg.click('#tourNext'); await pg.wait_for_timeout(120)
        chk(await pg.inner_text('#tourT') == 'You are ready', 'last step'); await pg.click('#tourNext'); await pg.wait_for_timeout(300)
        chk(await pg.locator('#tour').count() == 0 and await pg.evaluate("document.querySelector('.tab.on').dataset.tab") == 'accounts', 'Done lands on Accounts')
        await pg.evaluate(js); await pg.wait_for_timeout(1800)   # a second copy of the panel = the panel being opened again
        chk(await pg.locator('#tour').count() == 0, 'does not start again after it was seen')
        print('errors:', errs); chk(not [e for e in errs if 'Failed to load resource' not in e and 'panel.css' not in e], 'no JS errors')
        pt.cancel(); await b.close()
    node.kill(); print('ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
asyncio.run(main())
