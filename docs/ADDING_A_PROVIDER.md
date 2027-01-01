# Adding a provider

## 1. API provider (the easy, stable case)
Most services speak the OpenAI chat-completions format. Add one entry to `vscode/src/providers/catalog.js`:

```js
myprovider: {
  id: 'myprovider', name: 'My Provider', color: '#123456',
  api: { style: 'openai', baseUrl: 'https://api.example.com', path: '/v1/chat/completions',
         models: ['model-a'], default: 'model-a', keyHint: 'sk-…', keyUrl: 'https://example.com/keys' },
  web: null,
  tags: ['code'],
},
```
`style` is `openai`, `anthropic` or `gemini` (see `providers/api.js`). Then:
1. Add the id to the lists in `DEFAULT_ROUTES` in the same file, where it makes sense.
2. Add a test in `tests/core.test.js` or `tests/openai.test.js` style: a mock HTTP server that streams a reply, one that returns a rate-limit, one that returns an auth error. Check the account ends up `limited` / `expired` as expected.
3. Mention it in `vscode/README.md` and `vscode/CHANGELOG.md`.

A new response format (not one of the three styles) needs a function in `providers/api.js` that streams text and throws `ProviderError(kind, message, { resetAt })` for failures. `kind` drives failover and is one of `auth`, `limit`, `refused`, `context`, `timeout`, `network`, `server`, `login`, `cancelled`, `other` (see `ProviderError` in `src/util.js`).

## 2. Website account (optional, fragile)
Only add this if the site has no usable API, and read [the responsible-use note](../README.md#responsible-use) first.
1. In the catalog entry set `web: { origin, loginUrl, adapter: 'myprovider' }`.
2. Create `chrome/adapters/myprovider.js` and register a definition, modelled on `chatgpt.js`:
   ```js
   (function () {
     const X = window.SBX, H = X.helpers, MD = window.SBMD;
     X.register('myprovider', {
       name: 'My Provider',
       input: [/* selectors for the chat box */],
       send: [/* selectors for the send button */],
       assistantNodes: () => H.qa([/* answer elements */]),
       assistantText: (el) => MD.toMarkdown(el),
       userNodes: () => H.qa([/* your own messages */]),
       generating: () => !!H.q1([/* the stop button */]),
       loggedOut: () => false,
       limit: () => null,            // return { text, resetAt } when a usage limit message is on the page
       errorText: () => '',
     });
   })();
   ```
3. Add the site's origin to `host_permissions` in `chrome/manifest.json` and, if sessions are cookie based, to the session handling in `chrome/bg/sessions.js`.
4. Add the provider to the loops in `tests/chrome_adapters.e2e.py` with fake markup in `tests/fx/fixture.js`. Test a normal answer, a logged-out page, a limit message, and markup where your selectors no longer match (the engine's generic fallback should still find the box).
5. Keep selectors in lists, newest first, and prefer stable attributes (`data-testid`, `aria-label`, roles) over class names.

## 3. A CLI
Look at `vscode/src/codex.js` for the pattern: one private home folder per account, no shell, a timeout with a process-tree kill, output classified into `limit` / `auth` / `setup` errors, a parser for the reset time. Use `tests/fx/fakecodex.js` as a template for a fake CLI in tests.
