# Architecture

```
 VS Code panel (webview)  ──messages──▶  host.js  ──▶  engine.js  ──▶  providers/api.js ──▶ provider API
        ▲                                   │              │      └──▶  codex.js (CLI per account)
        └────────── state / events ─────────┘              └──▶  bridge.js ──HTTP 127.0.0.1──▶ Chrome companion ──▶ chat website
```

## VS Code extension (`vscode/`)
Plain CommonJS. The pure logic never imports `vscode`, so it is unit tested without an editor; `tests/fakevscode.js` stands in for the editor in integration tests.

| Module | Role |
|---|---|
| `extension.js` | Activation, commands, status bar, the webview view |
| `src/host.js` | Message handler between the panel and everything else; builds the state the panel shows |
| `src/engine.js` | Runs one task: plan providers, pick an account, call it, fail over |
| `src/pool.js` | Accounts (`api`, `web`, `cli`), strategies, status (`ready`, `limited`, `capped`, `expired`, `quiet`…), health score |
| `src/router.js`, `src/prompts.js` | Task type → ordered providers; prompt building and task classification |
| `src/providers/` | `catalog.js` (provider definitions), `api.js` (streaming clients) |
| `src/codex.js` | Codex CLI pool: per-account `CODEX_HOME`, login, `exec`, error classification, install guide |
| `src/bridge.js` | Local HTTP server the Chrome companion polls for jobs (token protected) |
| `src/openai.js` | The local OpenAI-compatible endpoint for other coding tools |
| `src/apply.js`, `src/context.js` | Turn answers into reviewable edits and apply them safely; collect file context |
| `src/features.js` + `automation.js`, `pipeline.js`, `verify.js`, `insights.js`, `quiet.js`, `alerts.js`, `projectindex.js`, `gitx.js`, `templates.js`, `portable.js` | The Automation features. Each is a small pure module; `features.js` is the only orchestration layer |
| `src/store.js`, `src/util.js` | Persistence (VS Code global state, secrets) and helpers (redaction, reset-time parsing) |
| `media/` | The panel UI: one `panel.js` that re-renders from state, no framework |

### Request pipeline (per attempt)
`engine._run` picks a provider and an account, then prepares what that account will receive:
1. **Fit** (`ctxfit.js`): trim the context to the model's input budget (see [CONTEXT.md](CONTEXT.md)).
2. **Protect** (`dlp.js`): replace secrets with placeholders, or block. Skipped for loopback destinations.
3. **Send** through `getFetch()` (`net.js`: proxy, CA) with the right adapter (`providers/api.js`: OpenAI, Anthropic, Ollama).
4. **Restore** placeholders in streamed text and in the result.
5. **Record** one metadata-only line in the audit log (`audit.js`), success or failure.

Before step 1, `host.runTask` builds the task's system text: `skills.compose()` (`skills.js`) adds the chosen mode's instruction and skills plus the enabled skills that apply to the task type, within the size budget. That text is part of the system prompt, so it is fitted and filtered like everything else.

A `context` error retries the same account up to twice with a smaller window; a `blocked` result moves to the next provider without counting as a failure. `privacy.js` is the host-side wiring for custom endpoints, Ollama model detection, filter settings, audit and network settings.

## Chrome companion (`chrome/`)
Manifest V3. `bg/main.js` polls the bridge for jobs. `bg/ask.js` opens a small window on the site, puts the browser into the chosen saved account (`bg/sessions.js`), injects `adapters/engine.js` plus the provider's adapter, streams progress back and returns Markdown. `options.*` is the control center, `popup.*` the pairing popup.

The answer view is a second webview tab (`extension.js`) that loads the same `panel.js` with `data-view="answer"`. The host posts to every open view; the side panel sends the finished answer to the host with `answer.open`, and the wide tab keeps its own copy and history. Code actions (`insert`, `code.replace`, `code.newfile`, `code.save`) run in the host on the active editor.

Browser control: `bg/browser.js` holds the Chrome-side commands (`browser_*`), tab ownership (a tab group), the kill switch and the hard floor; `page_agent.js` is injected into an owned tab to snapshot, click, type and scroll. In VS Code, `src/browser/policy.js` decides allow, confirm or block for each action by mode, `agent.js` runs the AI loop (observe, ask the model for one JSON action, check policy, act), and `host.js` connects both to the Browser tab. Both sides enforce the hard floor independently.

Adapters are only data (selectors and detectors). `engine.js` tries them in order and, if they fail, falls back to generic detection of the chat box, send button and answers, and reports that it did.

## Data and state
- Accounts' metadata and routes: VS Code global state. Keys, bridge token, local API key: VS Code secret storage.
- Saved website logins: the Chrome extension's storage. Codex sign-ins: per-account folders under the extension's global storage.
- History and usage: global state, capped, clearable. Nothing leaves the machine.

## Failure model
Provider errors are classified (`limit`, `auth`, `refused`, `context`, `timeout`, `network`, `server`, `login`, …; see `ProviderError`). A limit sleeps the account until the reset time (parsed from the provider's message, otherwise an estimate). `auth` marks it expired. Repeated network failures skip the provider rather than burning every account. Smart routing and health scores use only these recorded outcomes.

## Tests
- `tests/*.test.js`: unit and host integration tests (`npm test`).
- `tests/*.e2e.py`: the panel, the control center and the web adapters in headless Chrome against fake pages (`npm run test:e2e`).
- `tests/browser_agent.test.js`, `tests/browser_host.test.js`, `tests/browser_ui.e2e.py`, `tests/browser_real.e2e.py`: browser control (policy and agent loop, host, panel, and the real extension on a local fixture site; the Chrome permission prompt itself needs a human click and is covered only by a manifest copy that pre-grants it).
- `tests/chrome_real.e2e.py`: the real Chrome extension against a fake site and the real bridge (`npm run test:e2e:real-chrome`, needs a display; use `xvfb-run -a` on Linux).
