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

        async def wait_text(t, ms=6000): await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes(" + json.dumps(t.lower()) + ")", timeout=ms)
        # ---------- the sidebar side ----------
        await pg.wait_for_selector('.tabs'); await pg.click('[data-tab="ask"]')
        print('A) Sidebar: the switch for showing answers on the right')
        chk(await pg.locator('input[data-act="avAuto"]').count() == 1, 'checkbox "Show answers on the right" present')
        chk('show answers on the right' in await main_text(), 'its label is clear')
        sent = []
        await pg.evaluate("window.__sent=[]; const o=window.__toHost; window.__toHost=(m)=>{window.__sent.push(m); return o(m)}")
        TURN = {'taskId': 'tk1', 'prompt': 'Write isEven', 'status': 'done', 'text': 'Here is the file:\n\n```js\nfunction isEven(n) { return n % 2 === 0; }\n```\n', 'explanation': 'Here is the file:', 'edits': [], 'rejected': [], 'result': {'provider': 'deepseek', 'label': 'me', 'ms': 1200}}
        await pg.evaluate("t => window.dispatchEvent(new MessageEvent('message',{data:{t:'taskStart',taskId:t.taskId,prompt:t.prompt,ctx:{files:[],selection:null,dropped:[],picked:[]}}}))", TURN)
        await pg.evaluate("t => window.dispatchEvent(new MessageEvent('message',{data:{t:'answer',taskId:t.taskId,text:t.text,explanation:t.explanation,edits:[],rejected:[],result:t.result}}))", TURN)
        await wait_text('open on the right')
        chk(await pg.locator('[data-act="avOpen"]').count() == 1, '"Open on the right" button under the answer')
        await pg.click('[data-act="avOpen"]'); await pg.wait_for_timeout(200)
        m = await pg.evaluate("window.__sent.filter(m=>m&&m.t==='answer.open')")
        chk(len(m) == 1 and m[0]['turn']['taskId'] == 'tk1' and 'isEven' in m[0]['turn']['text'], 'pressing it sends this answer to be opened')
        chk(not m[0].get('auto'), 'a manual open is not marked automatic')
        await pg.check('input[data-act="avAuto"]')
        await pg.evaluate("t => { window.dispatchEvent(new MessageEvent('message',{data:{t:'taskStart',taskId:'tk2',prompt:'again',ctx:{files:[],selection:null,dropped:[],picked:[]}}})); window.dispatchEvent(new MessageEvent('message',{data:{t:'answer',taskId:'tk2',text:'ok',explanation:'ok',edits:[],rejected:[],result:{}}})) }", TURN)
        await pg.wait_for_timeout(300)
        m = await pg.evaluate("window.__sent.filter(m=>m&&m.t==='answer.open')")
        chk(len(m) == 2 and m[1].get('auto') is True, 'with the switch on, a new answer opens by itself (marked automatic)')

        # ---------- the answer tab (separate page, same script) ----------
        pg2 = await b.new_page(viewport={'width': 1000, 'height': 800}); errs2 = []
        pg2.on('pageerror', lambda e: errs2.append(str(e))); pg2.on('console', lambda m: errs2.append(m.text) if m.type == 'error' else None)
        out2 = []
        async def to_host2(msg): out2.append(msg)
        await pg2.expose_function('__toHost', lambda m: asyncio.ensure_future(to_host2(m)))
        html2 = html.replace('<body data-view="{{mode}}">', '<body data-view="answer">') if '<body data-view="{{mode}}">' in html else html
        await pg2.set_content(re.sub(r'<script[^>]*src="[^"]*"[^>]*></script>', '', html2)); await pg2.add_style_tag(path=HERE + '/../vscode/media/panel.css')
        await pg2.evaluate("document.documentElement.style.setProperty('--vscode-foreground','#ccc');document.body.style.background='#1e1e1e'")
        await pg2.evaluate("window.__st=null; window.acquireVsCodeApi=()=>({postMessage:m=>window.__toHost(m),getState:()=>window.__st,setState:s=>{window.__st=s}}); Object.defineProperty(navigator,'clipboard',{value:{writeText:t=>{window.__clip=t;return Promise.resolve()}},configurable:true})")
        await pg2.evaluate(open(HERE + '/../vscode/media/panel.js').read()); await pg2.wait_for_timeout(300)
        async def t2(): return (await pg2.inner_text('#app')).lower()
        print('B) Answer tab: empty at first, and it tells the module is ready')
        chk('waiting for an answer' in await t2(), 'empty state explains what to do')
        chk(any(x.get('t') == 'answerReady' for x in out2), 'it tells the host it is ready')
        BIG = {'taskId': 'tk9', 'prompt': 'Write isEven and a test', 'status': 'done', 'text': 'Intro\n\n## Steps\n\n- first **bold** step\n- second `code` step\n\n```js\nfunction isEven(n) {\n  return n % 2 === 0;\n}\n```\n\nThen the test:\n\n```python\nassert is_even(2)\n```\n', 'explanation': None, 'edits': [{'id': 'e1', 'path': 'src/a.js', 'type': 'replace', 'status': 'ok', 'exists': True, 'stats': {'add': 2, 'del': 1}}, {'id': 'e2', 'path': 'src/b.js', 'type': 'create', 'status': 'ok', 'exists': False, 'stats': {'add': 5, 'del': 0}}], 'rejected': [], 'result': {'provider': 'deepseek', 'label': 'Shiv', 'model': 'deepseek-chat', 'ms': 4300}}
        await pg2.evaluate("t => window.dispatchEvent(new MessageEvent('message',{data:{t:'answerSeed',turn:t}}))", BIG); await pg2.wait_for_selector('.avcode')
        print('C) The answer is shown wide, with actions')
        t = await t2()
        chk('write isever' not in t and 'write iseven and a test' in t, 'the question is the title')
        chk(await pg2.locator('.avcode').count() == 2, 'both code blocks shown')
        chk(await pg2.locator('.avlang').nth(0).inner_text() == 'js' and await pg2.locator('.avlang').nth(1).inner_text() == 'python', 'each block shows its language')
        chk(await pg2.locator('.avbody h3').count() == 1 and await pg2.locator('.avbody li b').count() == 1 and await pg2.locator('.avbody li code').count() == 1, 'headings, lists, bold and inline code are formatted')
        for lbl in ['Copy', 'Insert at cursor', 'Replace selection', 'New file', 'Save…']:
            chk(await pg2.locator('.avcode').first.locator('button', has_text=lbl).count() >= 1, 'code block button: ' + lbl)
        for lbl in ['Copy answer', 'Copy all code', 'Save as .md']: chk(lbl.lower() in t, 'toolbar: ' + lbl)
        chk('apply all (2)' in t, 'Apply all shows for the two file changes'); chk('src/a.js' in t and 'src/b.js' in t, 'file changes listed')
        chk(await pg2.locator('[data-act="preview"]').count() == 2 and await pg2.locator('[data-act="applyOne"]').count() == 2, 'each file change has Preview diff and Apply')
        print('D) Buttons do the right thing')
        await pg2.locator('.avcode').first.locator('button', has_text='Copy').first.click(); await pg2.wait_for_timeout(150)
        chk(await pg2.evaluate('window.__clip') == 'function isEven(n) {\n  return n % 2 === 0;\n}', 'Copy puts exactly that block on the clipboard')
        chk('copied' in (await pg2.locator('.avcode').first.inner_text()).lower(), 'the button says Copied')
        out2.clear()
        await pg2.locator('.avcode').first.locator('button', has_text='Insert at cursor').click(); await pg2.wait_for_timeout(120)
        chk(out2 and out2[-1]['t'] == 'insert' and 'isEven' in out2[-1]['text'], 'Insert at cursor sends the code')
        await pg2.locator('.avcode').first.locator('button', has_text='Replace selection').click(); await pg2.wait_for_timeout(120)
        chk(out2[-1]['t'] == 'code.replace', 'Replace selection sends the code')
        await pg2.locator('.avcode').nth(1).locator('button', has_text='New file').click(); await pg2.wait_for_timeout(120)
        chk(out2[-1]['t'] == 'code.newfile' and out2[-1]['lang'] == 'python', 'New file carries the language')
        await pg2.locator('.avcode').nth(1).locator('button', has_text='Save').click(); await pg2.wait_for_timeout(120)
        chk(out2[-1]['t'] == 'code.save' and out2[-1]['name'] == 'snippet.py', 'Save suggests a sensible file name')
        await pg2.click('[data-act="avCopyCode"]'); await pg2.wait_for_timeout(150)
        chk('assert is_even(2)' in await pg2.evaluate('window.__clip') and 'function isEven' in await pg2.evaluate('window.__clip'), 'Copy all code joins the blocks')
        await pg2.click('[data-act="avCopyAll"]'); await pg2.wait_for_timeout(150)
        chk((await pg2.evaluate('window.__clip')).startswith('Intro'), 'Copy answer copies the whole answer text')
        await pg2.click('[data-act="applyAll"]'); await pg2.wait_for_timeout(120)
        chk(any(x.get('t') == 'edits.applyAll' or x.get('t', '').startswith('edits.apply') or x.get('t') == 'applyAll' for x in out2), 'Apply all is sent to the host')
        print('E) Reading comfort')
        w0 = await pg2.evaluate("getComputedStyle(document.querySelector('.avpre')).whiteSpace"); chk(w0 == 'pre-wrap', 'long lines wrap by default')
        await pg2.click('[data-act="avWrap"]'); chk(await pg2.evaluate("getComputedStyle(document.querySelector('.avpre')).whiteSpace") == 'pre', 'wrapping can be turned off')
        f0 = await pg2.evaluate("parseFloat(getComputedStyle(document.querySelector('.avpre')).fontSize)"); await pg2.click('[data-act="avFs"][data-d="1"]')
        chk(await pg2.evaluate("parseFloat(getComputedStyle(document.querySelector('.avpre')).fontSize)") > f0, 'A+ makes the text larger')
        await pg2.click('[data-act="avFs"][data-d="-1"]'); await pg2.click('[data-act="avFs"][data-d="-1"]')
        chk(await pg2.evaluate("parseFloat(getComputedStyle(document.querySelector('.avpre')).fontSize)") < f0, 'A− makes it smaller')
        print('F) History of answers')
        SECOND = dict(BIG); SECOND['taskId'] = 'tk10'; SECOND['prompt'] = 'Second question'; SECOND['edits'] = []
        await pg2.evaluate("t => window.dispatchEvent(new MessageEvent('message',{data:{t:'answerSeed',turn:t}}))", SECOND); await pg2.wait_for_timeout(200)
        chk('second question' in await t2(), 'the newest answer is shown')
        chk(await pg2.locator('select[data-act="avPick"] option').count() == 2, 'earlier answers are in a list')
        await pg2.select_option('select[data-act="avPick"]', 'tk9'); await pg2.wait_for_timeout(200)
        chk('write isEven and a test'.lower() in await t2(), 'choosing an earlier answer shows it')
        print('G) Edit status updates arrive in this tab too')
        await pg2.evaluate("window.dispatchEvent(new MessageEvent('message',{data:{t:'applied',taskId:'tk9',ids:['e1']}}))"); await pg2.wait_for_timeout(200)
        chk(await pg2.locator('.edit.applied').count() == 1, 'an applied file change is marked as applied')
        print('H) Layout at several widths')
        for w in (360, 700, 1200):
            await pg2.set_viewport_size({'width': w, 'height': 800}); await pg2.wait_for_timeout(150)
            chk(await pg2.evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"), 'no sideways page scroll at %dpx' % w)
        chk(await pg2.evaluate("[...document.querySelectorAll('button')].every(b=>b.innerText.trim()||b.getAttribute('aria-label'))"), 'every button has a name')
        chk(await pg2.evaluate("getComputedStyle(document.querySelector('.avbar')).position") == 'sticky', 'the toolbar stays on screen while scrolling')
        print('I) Safety: text is shown as text')
        EVIL = dict(BIG); EVIL['taskId'] = 'tk11'; EVIL['prompt'] = '<img src=x onerror=window.__pwn=1>'; EVIL['text'] = '<script>window.__pwn=1</script>\n\n```html\n<img src=x onerror=window.__pwn=1>\n```\n'; EVIL['edits'] = []
        await pg2.evaluate("t => window.dispatchEvent(new MessageEvent('message',{data:{t:'answerSeed',turn:t}}))", EVIL); await pg2.wait_for_timeout(250)
        chk(await pg2.evaluate('window.__pwn') is None, 'no script from an answer ever runs'); chk('<script>' in await t2() or '&lt;script' in await pg2.inner_html('#app'), 'it is displayed as plain text')
        print('J) No JS errors'); chk(not errs and not errs2, 'no page errors ' + str((errs + errs2)[:2]))
        pt.cancel(); await b.close(); node.kill()
    print('RESULT ok', ok, 'bad', bad)
asyncio.run(main())
