# Security policy

## Reporting a vulnerability
Please **do not open a public issue** for a security problem. Use GitHub's private vulnerability reporting (Security tab → *Report a vulnerability*) on this repository. Include the version, what you did, and what you expected. You will get a reply within 7 days; fixes for confirmed issues are released as soon as they are ready and credited if you wish.

## What is in scope
Anything that lets a web page, another extension, another local program or a malicious repository do something the user did not intend, for example: reading or leaking API keys, saved logins or Codex sign-ins; running a program or command without the user's confirmation; writing files outside the workspace; reaching the local bridge or local API without the token.

## Design rules the code is held to
1. **Secrets stay put.** API keys: VS Code secret storage. Website logins: the Chrome extension's own storage. Codex sign-ins: one private folder per account (`CODEX_HOME`), file credential store forced, API-key environment variables removed. Exports, diagnostics, logs and error messages must not contain any of them (there are tests for redaction).
2. **Local only.** The bridge and the local API bind to `127.0.0.1` and require a token. Nothing is sent anywhere except the provider the user selected.
3. **A repository cannot choose what runs.** Settings that name a program or port are `machine`-scoped, so `.vscode/settings.json` in a cloned repo is ignored for them. The check command lives in user storage and must be typed and confirmed by the user; imports clear the confirmation.
4. **Edits are conservative.** Exact matching, never guessed when ambiguous, workspace-only paths, protected folders refused, needs a trusted workspace, goes through the undo stack, never auto-saved.
5. **No shell where avoidable.** Git runs with an argument array. The only shell use is the user's own confirmed check command.
6. **Data leaving the computer is filtered and recorded.** Before each request the privacy filter replaces secrets with placeholders (reversible, same value gets the same placeholder), or blocks the request. Findings never contain the matched value. A destination on a loopback address is treated as local and is not filtered; a model on another machine is. The audit log stores metadata only (time, provider, account, host, model, sizes, file names, filter summary), is size-limited, and is scrubbed of anything that looks like a secret.
7. **Endpoints and network settings are the user's alone.** Custom endpoints, proxy and certificate settings live in user storage, are excluded from settings export and import (an imported endpoint could send prompts somewhere the user never chose), and cannot be set by a workspace.
8. **No dependencies.** The extension has no runtime dependencies, which removes supply-chain risk.

## Skills
- Skills are plain text added to the instructions of a task. The extension never runs them.
- Skills are downloaded only from `api.github.com` and `raw.githubusercontent.com` over HTTPS, only when you press a button, through your proxy settings. Downloaded skills start switched off.
- A skill's text comes from a third party. The panel flags wording that tries to override instructions or run commands, but this is a heuristic. Read what you enable.
- Skill text is counted in the context size and passes through the privacy filter. A skill can never loosen the rules about edits: the header added to skills says so, and edits are still applied only after you accept them (or by the auto-apply rules you set).
- Skills and modes are not included in the settings export.

## Browser control
- Chrome's website permission is optional and can be granted only by you, from the companion's options page. Without it nothing can touch a page.
- Switchboard acts only on tabs it opened or tabs you hand over (a blue "Switchboard" tab group). A tab that moves to a forbidden page is released.
- A fixed floor applies in every mode, including Free: bank and payment pages, sign-in pages, password managers, AI chat sites and browser settings are never opened or controlled; password and card fields are never typed into or read; pages with such fields are not screenshotted. The floor lives in `vscode/src/browser/policy.js` and `chrome/bg/browser.js`, and a test fails if the two differ.
- Page text is passed to the AI as untrusted data inside markers, and the user's goal is its only instruction. This reduces, but cannot remove, the risk of a hostile page steering the AI, which is why *Allowed sites* is the default and Free mode is timed (15 to 120 minutes) and switches itself off.
- Stop is available in the panel, the Chrome popup and on the page; it persists until Resume. A run also ends at its step limit (default 25, maximum 60), a 15-minute limit, on repeated identical actions, and on repeated failures. Chrome caps actions at 120 per minute.
- The audit log records the action and the site for browser runs, never page text and never what was typed.
- The floor is a list of patterns (host names and path words), not an exhaustive classifier. A site it does not recognise as a bank or payment page is not protected by it.

## Known limits
- The privacy filter is pattern-based. It catches common secret formats and what you add, not everything. It can miss unusual secrets and can flag harmless text. Treat it as a safety net, not a guarantee.
- Only `http://` proxies are supported, and no-proxy rules match host names and suffixes, not network ranges.
- Web and Codex accounts are not fitted to a model window, because the extension cannot know it.
- Saved website logins are equivalent to being logged in. Anyone who can read your Chrome profile or the extension's storage can use them.
- Chat-site automation depends on page structure and may break or misbehave when a site changes.
- Browser control clicks with synthetic events, so a few sites that require real mouse input will ignore it. It does not read inside iframes or shadow DOM, and it has been tried on Chrome only.
