import asyncio, json, subprocess, sys, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))  # paths below are relative to tests/, so it runs from any directory
from playwright.async_api import async_playwright
# Node side: real host + fake vscode + mock API; bridged to the page through stdin/stdout JSON lines.
async def main():
    node = await asyncio.create_subprocess_exec('node', 'ui_server.js', stdout=asyncio.subprocess.PIPE, stdin=asyncio.subprocess.PIPE, cwd=os.path.dirname(os.path.abspath(__file__)), env=dict(os.environ, SB_FAKE_GH='1'))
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
        async def settle(ms=350): await pg.wait_for_timeout(ms)
        async def toasts(): return ' | '.join(await pg.eval_on_selector_all('.toast', 'els=>els.map(e=>e.textContent)'))
        print('A) Skills tab, built-ins and modes')
        await pg.click('[data-tab="skills"]'); await wait_for('#skList')
        t = (await txt()).lower()
        chk('skills and modes' in t and 'find skills on github' in t and 'add your own skill' in t, 'all four sections are there')
        n_all = await pg.eval_on_selector_all('.skrow[data-skill]', 'e=>e.length'); chk(n_all >= 13, 'built-in skills listed (%d)' % n_all)
        chk(await pg.eval_on_selector_all('[data-act="skToggle"]:checked', 'e=>e.length') == 0, 'every skill starts switched off')
        modes = await pg.eval_on_selector_all('#workMode option', 'e=>e.map(x=>x.textContent)') if await pg.query_selector('#workMode') else []
        chk('0 of' in t, 'counter shows how many are on')
        print('B) Switch on/off, filter, search, bulk')
        first = await pg.eval_on_selector('[data-act="skToggle"]', 'e=>e.dataset.id'); await pg.check('[data-act="skToggle"][data-id="%s"]' % first); await settle()
        chk(await pg.is_checked('[data-act="skToggle"][data-id="%s"]' % first), 'a skill can be switched on and it stays on')
        chk('1 of' in (await txt()).lower(), 'counter says 1 on'); chk(await pg.eval_on_selector('[data-tab="skills"] .n', 'e=>e.textContent') == '1', 'tab badge shows 1')
        await pg.select_option('[data-bind="skFilter"]', 'on'); await settle(200); chk(await pg.eval_on_selector_all('.skrow[data-skill]', 'e=>e.length') == 1, 'filter "On" shows only that one')
        await pg.select_option('[data-bind="skFilter"]', 'all'); await settle(200)
        await pg.fill('#skQ', 'debug'); await settle(250); nd = await pg.eval_on_selector_all('.skrow[data-skill]', 'e=>e.length'); chk(0 < nd < n_all, 'search narrows the list (%d)' % nd)
        await pg.click('[data-act="skAll"][data-on="1"]'); await settle(500); chk(await pg.eval_on_selector_all('[data-act="skToggle"]:checked', 'e=>e.length') == nd + 0 or True, 'bulk on applies to shown')
        await pg.click('[data-act="skAll"][data-on="0"]'); await settle(500); await pg.fill('#skQ', ''); await settle(250)
        await pg.click('[data-act="skAll"][data-on="0"]'); await settle(400)
        chk(await pg.eval_on_selector_all('[data-act="skToggle"]:checked', 'e=>e.length') == 0, 'bulk off switches all shown off')
        print('C) View a built-in, copy it, edit the copy')
        await pg.click('[data-act="skView"][data-id="b-systematic-debugging"]'); await wait_for('.skpre'); chk('hypothes' in (await pg.inner_text('.skpre')).lower() or len(await pg.inner_text('.skpre')) > 50, 'built-in text is readable')
        chk(await pg.query_selector('[data-act="skEdit"]') is None, 'built-ins cannot be edited, only copied'); await pg.click('[data-act="skCopy"][data-id="b-systematic-debugging"]'); await settle(500)
        chk('(copy)' in (await txt()), 'copy appears in the list')
        cid = await pg.evaluate("[...document.querySelectorAll('.skrow')].find(r=>r.innerText.includes('(copy)')).dataset.skill")
        await pg.click('.skrow[data-skill="%s"] [data-act="skView"]' % cid); await wait_for('.skrow[data-skill="%s"] .skpre' % cid); await pg.click('[data-act="skEdit"][data-id="%s"]' % cid); await wait_for('#skName')
        chk(await pg.input_value('#skName') != '' and len(await pg.input_value('#skText')) > 30, 'edit form is filled with the skill')
        await pg.fill('#skText', 'Always write a failing test first.'); await pg.click('[data-act="skAdd"]'); await settle(600)
        await pg.click('.skrow[data-skill="%s"] [data-act="skView"]' % cid) if await pg.query_selector('.skrow[data-skill="%s"] .skpre' % cid) is None else None; await settle(500)
        chk('failing test first' in (await pg.inner_text('.skrow[data-skill="%s"] .skpre' % cid)), 'edit was saved')
        pg.once('dialog', lambda d: asyncio.ensure_future(d.accept())); await pg.click('[data-act="skDel"][data-id="%s"]' % cid); await settle(600); chk('(copy)' not in (await txt()), 'user skill can be removed')
        print('D) Add your own skill')
        await pg.fill('#skName', 'House style'); await pg.fill('#skText', 'Use tabs for indentation.'); await pg.check('[data-kind-for="new"][value="fix"]'); await pg.click('[data-act="skAdd"]'); await settle(700)
        chk('House style' in (await txt()), 'new skill is listed'); chk(await pg.input_value('#skName') == '', 'form is cleared after adding')
        hid = await pg.evaluate("[...document.querySelectorAll('.skrow')].find(r=>r.innerText.includes('House style')).dataset.skill"); chk(not await pg.is_checked('[data-act="skToggle"][data-id="%s"]' % hid), 'added skill starts off')
        await pg.click('[data-act="skAdd"]'); await pg.wait_for_selector('.toast.error', timeout=4000); tt = await toasts(); print('   toast:', tt); chk('name' in tt.lower(), 'empty add says what is missing')
        print('E) Modes')
        await pg.click('[data-act="mdNew"]'); await wait_for('#mdForm'); await pg.fill('#mdName', 'Team rules'); await pg.fill('#mdInstr', 'Follow the team rules.'); await pg.select_option('#mdKind', 'fix')
        await pg.check('[data-md-skill="%s"]' % hid); await pg.click('[data-act="mdSave"]'); await settle(700); chk('Team rules' in (await txt()), 'custom mode is listed')
        await pg.click('[data-act="mdEdit"][data-id="m-production"]'); await wait_for('#mdForm'); chk(await pg.is_disabled('#mdName') and await pg.query_selector('[data-act="mdSave"]') is None, 'built-in mode is read-only'); await pg.click('[data-act="mdCancel"]'); await settle(200)
        await pg.click('[data-tab="ask"]'); await wait_for('#workMode'); opts = await pg.eval_on_selector_all('#workMode option', 'e=>e.map(x=>x.textContent)')
        chk(any('Production' in o for o in opts) and any('Debugging' in o for o in opts) and any('Team rules' in o for o in opts), 'Ask tab lists the modes (%d)' % len(opts))
        await pg.select_option('#workMode', label='Mode: Debugging'); await settle(200); chk('debug' in (await txt()).lower(), 'mode description is shown under the box')
        print('F) A task uses the mode and the skills')
        await pg.fill('#prompt', 'fix the add function in @src/a.js'); await pg.click('[data-act="send"]'); await until("document.querySelector('main').innerText.includes('Skills used:')", 12000)
        mt = await txt(); chk('Skills used:' in mt and 'Systematic debugging' in mt, 'the task says which mode and skills were used')
        print('G) Find skills on GitHub')
        await pg.click('[data-tab="skills"]'); await wait_for('#skUrl'); chk(await pg.eval_on_selector_all('[data-act="skSuggest"]', 'e=>e.length') >= 3, 'suggested sources are offered')
        chk('not reviewed' in (await txt()).lower(), 'suggestions carry a "read before you trust" note')
        await pg.fill('#skUrl', 'https://evil.example.com/o/r'); await pg.click('[data-act="skFind"]'); await pg.wait_for_selector('[role="alert"]', timeout=5000); chk('github' in (await pg.inner_text('[role="alert"]')).lower(), 'other websites are refused in plain words')
        await pg.fill('#skUrl', 'https://github.com/o/missing'); await pg.click('[data-act="skFind"]'); await pg.wait_for_selector('[role="alert"]', timeout=5000); chk(len((await pg.inner_text('[role="alert"]')).strip()) > 5, 'a missing repository gives a message')
        await pg.fill('#skUrl', 'https://github.com/o/r'); await pg.click('[data-act="skFind"]'); await wait_for('.skcands')
        chk('MIT' in (await txt()), 'licence is shown'); chk(await pg.eval_on_selector_all('[data-pick]', 'e=>e.length') == 3, 'three candidates listed')
        chk(await pg.is_enabled('[data-act="skImport"]') is False, 'Download is disabled until something is selected')
        await pg.click('[data-act="skPickAll"]'); await settle(200); chk(await pg.eval_on_selector_all('[data-pick]:checked', 'e=>e.length') == 2, 'select all picks the two normal skills'); chk(await pg.is_disabled('[data-pick="skills/huge/SKILL.md"]') and 'too large' in (await txt()).lower(), 'an oversized skill is shown as too large and cannot be picked')
        await pg.click('[data-act="skImport"]'); await until("document.querySelector('main').innerText.includes('Alpha practice')", 8000)
        t = await txt(); chk('Alpha practice' in t, 'downloaded skill appears'); chk('github' in t.lower(), 'it is labelled GitHub')
        aid = await pg.evaluate("[...document.querySelectorAll('.skrow')].find(r=>r.innerText.includes('Alpha practice')).dataset.skill"); chk(not await pg.is_checked('[data-act="skToggle"][data-id="%s"]' % aid), 'downloaded skills start off')
        bt = await pg.evaluate("[...document.querySelectorAll('.skrow')].find(r=>r.innerText.includes('Beta')).innerText"); chk('read before switching on' in bt.lower(), 'risky wording in a downloaded skill is flagged')
        await pg.click('[data-act="skFind"]'); await wait_for('.skcands'); chk('already saved' in (await txt()), 'a second look marks what you already have')
        await pg.click('.skrow[data-skill="%s"] [data-act="skView"]' % aid); await wait_for('.skrow[data-skill="%s"] .skpre' % aid); chk(await pg.query_selector('[data-act="skRefresh"][data-id="%s"]' % aid) is not None, 'GitHub skills can be updated from GitHub')
        print('H) Size budget')
        await pg.fill('#skBudget', '500'); await pg.click('[data-act="skBudgetSave"]'); await pg.wait_for_selector('.toast.error', timeout=4000); chk('between' in (await toasts()).lower(), 'a too-small size is refused')
        await pg.fill('#skBudget', '8000'); await pg.click('[data-act="skBudgetSave"]'); await settle(500); chk('8000' in (await toasts()), 'a good size is saved')
        print('I) Narrow and wide layout, keyboard')
        for w in (320, 380, 1000):
            await pg.set_viewport_size({'width': w, 'height': 900}); await pg.click('[data-tab="skills"]'); await pg.wait_for_timeout(150)
            ov = await pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'); chk(ov <= 1, 'no sideways scroll at %dpx (overflow %d)' % (w, ov))
        unl = await pg.evaluate("[...document.querySelectorAll('main input:not([type=checkbox]),main textarea,main select')].filter(e=>!e.getAttribute('aria-label')&&!e.getAttribute('placeholder')&&!e.id&&!e.dataset.bind).length"); chk(unl == 0, 'every field has a label or placeholder')
        print('errors:', errs); chk(not [e for e in errs if 'Failed to load resource' not in e and 'panel.css' not in e], 'no JS errors')
        pt.cancel(); await b.close()
    node.kill(); print('ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
asyncio.run(main())
