# Contributing

Thanks for helping. This is a plain JavaScript project with **no dependencies and no build step**, so getting started takes a minute.

## Set up
```sh
git clone <your fork> && cd ai-switchboard
npm run verify      # syntax check + all unit/integration tests + build into dist/
```
You need Node 20+ and Python 3. For the browser tests also: `pip install playwright && python3 -m playwright install chromium`, then `npm run test:e2e`.

To try your change in VS Code: open `vscode/` in VS Code and press **F5** (Extension Development Host). For the Chrome companion, load `chrome/` with *Load unpacked* and reload it after edits.

## A chat site stopped working
This is the most common and most valuable fix. Chat sites change their pages, so selectors rot.
1. In the Chrome control center (right-click the companion icon → Options) press **Check site** for that provider and copy the result. Settings → **Copy diagnostics** in the panel helps too. Neither contains keys, tokens or cookies.
2. Open `chrome/adapters/<provider>.js`. Update the selector lists (`input`, `send`, `assistantNodes`, `generating`, `loggedOut`, `limit`). Keep older selectors in the list when they may still be used; the engine tries them in order and falls back to generic detection.
3. Add or adjust a scenario in `tests/fx/fixture.js` / `tests/chrome_adapters.e2e.py` that reproduces the new markup.
4. Describe in the PR what you saw (a screenshot with personal data removed is fine) and the date you checked.

## Adding a provider
See [docs/ADDING_A_PROVIDER.md](docs/ADDING_A_PROVIDER.md).

## Pull requests
- Keep one change per PR. Small PRs are reviewed faster.
- Run `npm run verify` and, for UI or adapter changes, `npm run test:e2e`.
- Add a test for every bug fix and every new behaviour. Pure logic goes in a small module under `vscode/src/` with a unit test; the host wiring gets an integration test (see `tests/features_host.test.js`).
- Update `vscode/CHANGELOG.md` under a new version heading when users would notice the change. `tests/repo.test.js` fails if the versions drift.
- Don't add runtime dependencies. If you think one is essential, open an issue first.
- Never commit keys, tokens, cookies, real account emails or screenshots that show them.
- Style: 2 spaces, `'use strict'`, small functions, comments that say *why*. Messages shown to users should be plain and say what to do next.

## What we will not accept
Features whose purpose is to evade a provider's detection or enforcement (fingerprint or header spoofing, CAPTCHA solving, hiding automation), anything that collects credentials or sends data to a third party, telemetry, and changes that make the extension apply or run things without the user's confirmation.

## Reporting bugs and ideas
Use the issue templates. For security problems follow [SECURITY.md](SECURITY.md) instead.
