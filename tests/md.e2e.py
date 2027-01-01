# The DOM-to-markdown converter on code blocks drawn the way chat sites draw them (a banner with language, Copy and Download, then the code).
import os
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); ok = bad = 0
def chk(c, m):
    global ok, bad
    if c: ok += 1; print('PASS', m)
    else: bad += 1; print('FAIL', m)
DEEPSEEK = '''<div class="ds-markdown"><p>chrome-extension/is-even.js</p>
<div class="md-code-block md-code-block-dark"><div class="md-code-block-banner-wrap"><div class="md-code-block-banner"><div class="x1"><span class="d813">js</span></div>
<div class="x2"><div role="button" class="ds-atom-button">Copy</div><div role="button" class="ds-atom-button">Download</div></div></div></div>
<pre><span>function isEven(n) {</span>
<span>  return n % 2 === 0;</span>
<span>}</span></pre></div><p>Done <b>now</b>.</p></div>'''
PLAIN = '<div><p>Hi</p><pre><code class="language-python">print(1)\nprint(2)</code></pre><p>`x` stays</p></div>'
NOCLASS = '<div><div class="wrapper"><div>js</div><button>Copy</button><pre>let a = 1;</pre></div></div>'
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.set_content('<body></body>'); pg.add_script_tag(path=HERE + '/../chrome/adapters/md.js')
    def md(html): return pg.evaluate("h => { const d=document.createElement('div'); d.innerHTML=h; return SBMD.toMarkdown(d); }", html)
    r = md(DEEPSEEK); print(repr(r))
    chk('Copy' not in r and 'Download' not in r, 'toolbar words do not leak into the answer')
    chk('```js\nfunction isEven(n) {\n  return n % 2 === 0;\n}\n```' in r, 'the block is fenced with its language and exact code')
    chk(r.startswith('chrome-extension/is-even.js'), 'the file path line before the block is kept')
    chk('Done **now**.' in r, 'text after the block is kept')
    r = md(PLAIN); chk('```python\nprint(1)\nprint(2)\n```' in r and 'Hi' in r, 'an ordinary block still works')
    r = md(NOCLASS); chk('Copy' not in r and '```' in r and 'let a = 1;' in r, 'a block whose banner uses a real button is also clean')
    b.close()
print('RESULT ok', ok, 'bad', bad); raise SystemExit(1 if bad else 0)
