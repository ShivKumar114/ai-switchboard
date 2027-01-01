import asyncio, json, os, re, sys
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); ok = bad = 0
def chk(c, m):
    global ok, bad
    if c: ok += 1; print('  PASS', m)
    else: bad += 1; print('  FAIL', m)
async def session(mode, body):
    node = await asyncio.create_subprocess_exec('node', 'codex_ui_server.js', mode, stdout=asyncio.subprocess.PIPE, stdin=asyncio.subprocess.PIPE, cwd=HERE)
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 400, 'height': 900}); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        async def to_host(msg): node.stdin.write((json.dumps(msg) + '\n').encode()); await node.stdin.drain()
        await pg.expose_function('__toHost', lambda m: asyncio.ensure_future(to_host(m)))
        html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>', '', open(HERE + '/../vscode/media/panel.html').read()).replace('{{nonce}}', 'x').replace('{{csp}}', 'self').replace('{{css}}', 'x')
        shim = "window.__st=null; window.acquireVsCodeApi=()=>({postMessage:m=>window.__toHost(m),getState:()=>window.__st,setState:s=>{window.__st=s}});"
        await pg.set_content(re.sub(r'<script[^>]*src="[^"]*"[^>]*></script>', '', html)); await pg.add_style_tag(path=HERE + '/../vscode/media/panel.css')
        await pg.evaluate("document.documentElement.style.setProperty('--vscode-foreground','#ccc');document.body.style.background='#1e1e1e'")
        await pg.evaluate(shim); await pg.evaluate(open(HERE + '/../vscode/media/panel.js').read())
        logs = []
        async def pump():
            while True:
                line = await node.stdout.readline()
                if not line: return
                try: m = json.loads(line)
                except Exception: continue
                if m.get('__log'): logs.append(m['__log']); continue
                await pg.evaluate("m=>window.dispatchEvent(new MessageEvent('message',{data:m}))", m)
        pt = asyncio.ensure_future(pump())
        try: await body(pg, to_host, logs, errs)
        finally: pt.cancel(); await b.close(); node.kill()
async def txt(pg): return await pg.inner_text('main')

async def installed(pg, to_host, logs, errs):
    await pg.wait_for_selector('.tabs'); await pg.click('[data-tab="codex"]')
    await pg.wait_for_function("document.querySelector('main').innerText.includes('Codex 3.1.4 found')", timeout=8000); chk(True, 'installed: version shown')
    chk('no codex accounts yet' in (await txt(pg)).lower(), 'empty list hint'); chk(await pg.is_enabled('[data-act="cxLogin"]'), 'sign-in enabled when Codex is present')
    emails = ['alice@example.com|pro|a1', 'bob@example.com|plus|b1', 'carol@example.com|plus|c1', 'dave@example.com|plus|d1']
    await to_host({'__plan': {'version': '3.1.4', 'logins': emails, 'accounts': {}}})
    await pg.fill('#cxLabel', 'Work'); await pg.click('[data-act="cxLogin"]')
    await pg.wait_for_function("document.querySelector('main').innerText.includes('auth.openai.com')", timeout=8000); chk(True, 'sign-in link is shown while signing in')
    chk(not await pg.is_enabled('[data-act="cxLogin"]'), 'buttons are disabled during a sign-in')
    await pg.wait_for_function("document.querySelectorAll('.acct').length === 1", timeout=8000); chk('alice@example.com' in await txt(pg) and 'Work' in await txt(pg), 'first account listed with email and name')
    for i in range(3):
        await pg.wait_for_function("document.querySelector('[data-act=cxLogin]') && !document.querySelector('[data-act=cxLogin]').disabled", timeout=8000); await pg.click('[data-act="cxDevice"]' if i == 0 else '[data-act="cxLogin"]')
        if i == 0: await pg.wait_for_function("document.querySelector('main').innerText.includes('ABCD-12345')", timeout=8000); chk(True, 'device code is shown')
        await pg.wait_for_function("document.querySelectorAll('.acct').length === %d" % (i + 2), timeout=9000)
    t = await txt(pg); chk('accounts (4)' in t.lower(), 'four accounts listed'); chk('/ 100' in t, 'max 100 displayed')
    chk('SECRET' not in await pg.content(), 'no token anywhere in the page')
    # make alice + bob hit limits, then run a task so the host records them
    await to_host({'__plan': {'version': '3.1.4', 'logins': [], 'accounts': {'alice@example.com': {'mode': 'limit', 'msg': "You've hit your usage limit. Try again in 3 hours."}, 'bob@example.com': {'mode': 'limit'}, 'carol@example.com': {'mode': 'ok', 'text': 'carol'}, 'dave@example.com': {'mode': 'ok'}}}})
    await to_host({'__run': 1}); await pg.wait_for_function("document.querySelectorAll('.chip.limited').length >= 2", timeout=10000); chk(True, 'two logins show as limited')
    t = await txt(pg)
    chk('Waiting for reset (2)' in t, 'waiting-for-reset list has both'); chk('Next in line (2)' in t, 'two logins left in the fallback order')
    chk('limit hit' in t and 'resets' in t, 'hit time and reset time are shown'); chk(await pg.locator('[data-until]').count() >= 3, 'countdowns are live')
    chk(int(await pg.evaluate("document.querySelector('.acct [data-until]').textContent.includes('h') ? 1 : 0")) == 1, 'countdown reads in hours')
    first = await pg.inner_text('.route .p'); chk('carol@example.com' in first or 'dave@example.com' in first, 'fallback order starts with a working login')
    # re-login, test, toggle, remove
    await pg.click('.acct:has-text("carol") [data-act="test"]'); await pg.wait_for_function("document.querySelector('.toast')", timeout=8000); chk(True, 'Test gives feedback')
    await pg.click('.acct:has-text("dave") input[data-act="toggle"]'); await pg.wait_for_function("document.querySelector('main').innerText.includes('Next in line (1)')", timeout=6000); chk(True, 'turning a login off removes it from the fallback order')
    await pg.click('.acct:has-text("dave") [data-act="remove"]'); await pg.wait_for_function("document.querySelectorAll('.acct').length === 3", timeout=6000); chk(True, 'remove works')
    await pg.click('[data-act="cxBulk"][data-op="clearLimits"]'); await pg.wait_for_function("document.querySelectorAll('.chip.limited').length === 0", timeout=6000); chk(True, 'Clear limits makes them ready again')
    await pg.click('[data-tab="accounts"]'); chk(await pg.locator('.acct').count() == 0 or 'carol' not in await txt(pg), 'Codex accounts are not mixed into the API/web Accounts tab')
    opts = await pg.eval_on_selector_all('#addProv option', 'els => els.map(e => e.value)'); chk('codex' not in opts, 'Codex is not offered as an API-key provider')
    await pg.click('[data-tab="ask"]'); chk('Codex' in await pg.inner_text('#prov'), 'Codex can be picked as a provider on the Ask tab')
    await pg.click('[data-tab="codex"]'); await pg.set_viewport_size({'width': 320, 'height': 800}); await pg.wait_for_timeout(100)
    chk(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), 'no horizontal scroll at 320px')
    chk(not [e for e in errs if 'stylesheet' not in e], 'no JavaScript errors: %s' % errs)

async def missing(pg, to_host, logs, errs):
    await pg.wait_for_selector('.tabs'); await pg.click('[data-tab="codex"]')
    await pg.wait_for_function("document.querySelector('main').innerText.toLowerCase().includes('codex is not installed')", timeout=8000); chk(True, 'missing: install guide shown')
    t = await txt(pg); chk('Install Codex' in t and 'codex --version' in t, 'steps include install and verify'); chk('Restart VS Code' in t, 'restart step is there'); chk('Official instructions' in t, 'link to the official page')
    chk(not await pg.is_enabled('[data-act="cxLogin"]') and not await pg.is_enabled('[data-act="cxDevice"]'), 'sign-in is disabled until Codex exists')
    chk(await pg.locator('[data-act="cxCopy"]').count() >= 2, 'copy buttons for the commands'); await pg.click('[data-act="cxDetect"]'); await pg.wait_for_function("document.querySelector('.toast')", timeout=6000); chk('not found' in (await txt(pg)).lower(), 're-check keeps the message')
    chk(not [e for e in errs if 'stylesheet' not in e], 'no JavaScript errors: %s' % errs)

async def main():
    print('A) Codex installed'); await session('installed', installed)
    print('B) Codex missing'); await session('missing', missing)
    print('RESULT ok', ok, 'bad', bad); sys.exit(1 if bad else 0)
asyncio.run(main())
