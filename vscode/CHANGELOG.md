# Changelog

## 1.2.0
- **Answers on the right.** Press **Open on the right** under any answer, or switch on **Show answers on the right** in the Ask tab, and the answer opens in a wide tab beside your editor instead of the narrow side panel. Command: *AI Switchboard: Open the last answer on the right*.
- **Every code block has its own actions:** Copy, **Insert at cursor**, **Replace selection**, **New file** (opens with the right language) and **Save…**. The toolbar has Copy answer, Copy all code, Save as .md, Apply all, wrap lines on or off, and larger or smaller text.
- **File changes** (Preview diff, Apply, Apply all) work in the wide tab too and stay in step with the side panel. A history list switches between earlier answers.
- **Fix:** a code block from a chat website no longer drags its toolbar ("js", "Copy", "Download") into the answer, which could break file changes. The converter now drops those buttons, and answers from websites are cleaned as a second safety net.
- **Fix:** Insert now says when no file is open instead of doing nothing.

## 1.1.0
- **Browser control.** A new Browser tab lets the AI work in the Chrome you paired, and lets you drive tabs yourself. The AI reads the page, clicks, types, scrolls and reports back; every step is listed live and a red Stop button is always on screen.
- **Three safety modes.** *Allowed sites* (default): works freely on sites you list, asks before sending, buying, deleting or opening an unknown site, and can remember a site you approve. *Ask every step*: asks before each action that changes a page. *Free*: no questions, but only for 15 to 120 minutes that you choose, and it switches itself off.
- **A fixed floor in every mode.** Bank and payment pages, sign-in pages, password managers, AI chat sites and browser settings are never opened or controlled, passwords and card numbers are never typed or read, and the floor is enforced twice: in VS Code and again inside Chrome.
- **You stay in charge in Chrome.** Chrome's own website permission must be granted by you; Switchboard only touches tabs it opened or tabs you hand over (shown in a blue "Switchboard" tab group); Stop, from VS Code, the Chrome popup or the banner on the page, halts everything until you press Resume; a tab that wanders onto a forbidden page is let go.
- **Safe by design against hostile pages.** Page text is given to the AI as untrusted data and your goal is its only instruction. Runs have a step limit, a time limit, loop detection and a cap on actions per minute. The audit log records the action and the site, never page text or what was typed.
- The guided tour has a new step (14 in total).
- Fixed while building this: the Browser tab's mode buttons clashed with an older click handler; a browser run's start address skipped the policy check.

## 1.0.0
First stable release.
- **Skills and modes.** A new Skills tab. 13 built-in engineering skills (systematic debugging, reading stack traces, test-driven development, code review, safe refactoring, security review, performance, error handling, API design, database migrations, documentation, commit messages, clear explanations) and 10 modes (Development, Debugging, Code review, Refactoring, Testing, Security, Production, Performance, Documentation, Learning). Pick a mode in the Ask tab; it adds its own instruction and skills and can set the task type.
- **Download skills from GitHub.** Paste a repository address, see every `SKILL.md` with the repository's licence, choose which to download. Only `github.com` is contacted, through your proxy settings. Downloaded skills start switched off, can be viewed, edited as your own copy and updated from GitHub. Wording that tries to override instructions or run commands is flagged.
- **Your own skills and modes.** Write, paste or add files; make custom modes that bundle skills; switch skills on or off one by one or in bulk; set how much room skills may use (shortened or left out when too long, and the task says so).
- **Every task shows** the mode and skills that were used.
- **Guided tour.** A 13-step tour opens the first time you use the panel and explains each tab. Replay it from Settings → Product tour or the command **AI Switchboard: Take the tour**. It works with the keyboard and respects reduced motion.
- Everything from earlier development is included: DeepSeek, Gemini, Claude, ChatGPT, Mistral, Ollama, your own endpoints and the Codex pool with failover; context fitting; privacy filter and audit log; proxy and certificate support; safe edits; automation (all opt-in); usage and history; the Chrome companion; the local API for Cline, Roo Code, Continue and Aider.
- Fixed while preparing this release: the Codex path and bridge port settings can no longer be set by a workspace; skill and mode edits are validated before they are sent; the Chrome companion's version now matches the extension.

## 0.5.0
- **Ollama and your own endpoints.** Ollama works without a key, talks to its native API and sets the context window per request. "Detect installed models" lists what you have pulled. Add any OpenAI-compatible, Anthropic-compatible or Ollama server (LM Studio, vLLM, LiteLLM, Azure OpenAI, a company gateway) as an endpoint: name, address, models, context size, key as Bearer, in a header, or none. Up to 20 endpoints, saved on this computer only and never exported.
- **Context fitting.** Every request is fitted to the model's real window before it is sent: oldest chat turns go first, then open files, then long files are shortened in the middle, and your question last. The answer shows what was trimmed. If a provider still says the prompt is too long, the same account is retried once or twice with less. Per-account "Context (tokens)" override.
- **Privacy filter.** Secrets (API keys, tokens, private keys, passwords, connection strings) are replaced by placeholders before anything leaves the computer, and put back in the answer so edits still apply. Modes: Off, Warn, Redact (default), Block. Optional personal data (card numbers, emails, phones, ID numbers) and your own words, links and patterns. Models on this computer are never filtered. The new **Privacy** tab has a "Try it" box.
- **Audit log.** A local record of what was sent and where: time, provider, account, model, size, file names, what the filter did. It never stores prompts, answers, keys or tokens. Rotates at 5 MB, can be switched off or cleared.
- **Network.** HTTP proxy, no-proxy list, extra certificate file for company proxies, and a "Test connection" button. System and VS Code proxy settings are used when nothing is set.
- Security: `switchboard.codex.path` and `switchboard.bridge.port` cannot be set by a workspace.

## 0.4.0
- New **Automation** tab. Everything below is controlled from the panel.
- **Auto-apply:** Ask me first (default) / Auto: small edits / Auto: everything clean. Only exact-match edits are ever applied automatically; others are held and the reason is shown. Edits go through the editor's undo stack and are never saved for you. Size limits (files, changed lines, new files) are settings.
- **Run my checks:** after edits are applied, your own command (tests, build, lint) runs in the workspace folder. A failure goes back to the AI for a fix, up to a limit you set. The command must be typed by you and confirmed; changing it, or importing it, asks again.
- **Second opinion / Compare two / Steps:** a different provider reviews an answer; two providers answer the same question side by side (never auto-applied); a big task is split into up to 6 steps that run one after another and pause when something needs you.
- **Smart routing:** reorders providers per task type from your own history, only when the gap is clear and there are enough answers. An explicit provider choice is never changed.
- **Health score** per account (success rate, limits today, speed) and a new strategy "Healthiest first".
- **Quiet hours:** windows by day, time, provider and task type, including past midnight. Accounts rest and show "quiet, back in …". Bulk daily cap for many accounts at once.
- **Project index:** a local word index of the workspace picks the files a question is probably about. Nothing leaves the computer for this.
- **Git helpers:** optional branch per task, a drafted commit message, commit of only the files a task changed. Nothing is ever pushed.
- **Alerts:** all accounts limited, provider available again, login expired, task done, check failed. Rate-limited.
- **Prompt templates:** 6 built in, up to 100 of your own, with variables {{selection}} {{file}} {{filename}} {{language}} {{clipboard}}.
- **Export / import settings** (routing, automation, templates). Keys, browser logins and Codex sign-ins are never exported.
- Security: `switchboard.codex.path` and `switchboard.bridge.port` are now machine-scoped, so a cloned repository's `.vscode/settings.json` cannot point the extension at a program of its choice.
- Found and fixed while testing: a check that ended instantly crashed the runner, a fix attempt that could not be applied ended silently, and a quoted commit message kept a stray quote.

## 0.3.0
- Codex pool: up to 100 separate Codex CLI sign-ins (one private CODEX_HOME per account, file-based credential store forced, API-key environment variables removed), install check with per-system steps, serialized browser or device-code sign-in with live link/code, duplicate-email detection, re-login, remove.
- Codex runs through `codex exec` (read-only, text-only, JSON events); usage limits and expired sign-ins are classified, reset time is parsed from the message, and the account sleeps until then.
- Advanced fallback: skip limited accounts, walk up to 30 accounts per task, stop after 4 real failures, stop at once when Codex is missing, report the earliest reset, then continue to the next provider.
- New Codex tab: install guide, KPIs, fallback order with limit-hit and reset times and a live countdown, searchable account list, bulk actions. Codex accounts are kept out of the API/web Accounts tab.
- Reset-time parser handles dates, clock times and relative times ("in 2 days 3 hours", "1h 30m").
- Fix: when every account of a provider had been tried, the earliest-ready time was not reported.
- New setting `switchboard.codex.path`; diagnostics include a Codex section (no secrets).

## 0.2.0
- Local OpenAI-compatible endpoint (chat completions, streaming, key-protected, localhost only) so Cline, Roo Code, Continue and Aider can use the router.
- Chrome control center page: pairing, logins table with Test, Rename, Remove, site check, log and diagnostics. Popup links to it.
- Self-healing web adapters: generic detection of chat box, send button and answers when a site's own selectors stop matching, with a visible notice.
- Site check command and button; test a saved login end to end from the panel or the control center.
- Status bar item with ready-account count and a bridge warning. Copy diagnostics command and button (no secrets).
- DeepSeek save-login fix: tries every token candidate, prefers `userToken`, and no longer rejects a page that is visibly logged in; errors now say why.
- DeepSeek: faster answer pickup after the `===END===` marker, refusal detection, limit detection with reset time.

## 0.1.0
- First release: five providers (DeepSeek, Gemini, Claude, ChatGPT, Mistral), API-key and logged-in-web accounts, up to 100 accounts per provider.
- Task-aware routing with editable provider order per task type, automatic failover on limits, expired logins and errors.
- Safe apply: SEARCH/REPLACE and full-file blocks, diff preview, undoable edits.
- Usage and history views. Chrome companion for web accounts (DeepSeek, Claude, ChatGPT, Gemini).
