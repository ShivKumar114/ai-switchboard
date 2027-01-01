# AI Switchboard

Send coding tasks from VS Code (also Cursor, Windsurf, VSCodium) to **DeepSeek, Gemini, Claude, ChatGPT, Mistral and the OpenAI Codex CLI**, using your own **API keys**, your own **logged-in web accounts** and/or your own **Codex sign-ins**. The extension picks a provider by task type, moves to the next account when one hits a limit or its login expires, shows what was used, and applies the answer to your files as a reviewable, undoable edit.

It is a separate extension. It does not replace Cline, Roo Code, Continue or Aider. Since 0.2 it can act as their model backend through a local OpenAI-compatible endpoint (see below).

## What you get
- **Accounts tab:** add API keys (one by one or in bulk, one key per line, or `name,key`), keep up to 100 accounts per provider, set priority and a daily cap, disable or test each account. Keys live in the editor's secret storage, never in settings files or the panel.
- **Routing tab:** for each task type (code, fix, refactor, review, explain, test, docs, chat) an ordered list of providers. Tasks are classified automatically; you can override per question.
- **Failover:** a limit puts that account to sleep until its reset time (or a default), an expired login is flagged, a refusal moves on to the next provider. Network trouble skips a provider after two failures instead of burning every key.
- **Ask tab:** attach the selection, the active file, open files, or `@path` mentions within a size budget. Answers stream in. Edits appear as cards: preview the diff, apply one, or apply all.
- **Safe apply:** SEARCH/REPLACE and full-file blocks, matched exactly, then whitespace-tolerant, never guessed when ambiguous. Paths outside the workspace, `.git`, `node_modules`, `.env*` are refused. Edits go through the editor's undo stack and are not saved automatically. Needs a trusted workspace.
- **Usage tab:** per account and provider counts, tokens when the API reports them, failures, limits, and a local history you can clear.

- **Codex pool:** a Codex tab keeps up to 100 separate Codex sign-ins (one per email), runs tasks through the official `codex` command, and moves to the next account when one hits its usage limit. It shows which email is next, which are waiting and when each limit is expected to reset. See "Codex accounts" below.
- **Automation:** one tab for auto-apply (off by default), your own check command after edits with an automatic fix loop, second opinion / compare / step-by-step runs, smart routing from your history, per-account health, quiet hours, project index, git branch and commit helpers, alerts, prompt templates, and settings export/import. See the Automation tab; each card explains what it does.
- **Skills and modes:** a Skills tab with 13 built-in engineering skills (debugging, code review, testing, security and more) and 10 working modes (Development, Debugging, Production, Review…). Download more from any public GitHub repository, write your own, and switch each one on or off. See below.
- **Guided tour:** the first time you open the panel, a short tour shows what each tab does. Replay it from Settings → Product tour, or run **AI Switchboard: Take the tour**.
- **Status bar:** shows how many accounts are ready and warns when you have web accounts but the browser is not connected. Click it to open the panel.
- **Local API:** Settings → Local API gives you a base URL and key that Cline, Roo Code, Continue and Aider accept as an OpenAI-compatible provider. Requests are routed and failed over like any other task.
- **Chrome control center:** the companion has a full page (right-click its icon → Options) to pair, add, test, rename and remove saved logins, run a site check, and read its log.
- **Self-healing web adapters:** if a site changes its page, the companion falls back to generic detection of the chat box, send button and answers, and tells you when it did. The **Check site** button reports what it can and cannot find.
- **Support:** Settings → Copy diagnostics (also a command) gives one report without keys, tokens or cookies.

## Install
1. VS Code: Extensions view → `…` menu → **Install from VSIX…** → pick `ai-switchboard-1.2.0.vsix`. (Cursor/Windsurf/VSCodium: same menu.)
2. Open the **AI Switchboard** icon in the activity bar.

### Using API keys (the stable path)
Accounts → **API key** → choose a provider → paste the key → Add. Press **Test** on the account. Free tiers exist for several providers (rate limited); check each provider's current terms and limits yourself.

### Using logged-in web accounts (optional, more fragile)
1. In Chrome (or Edge/Brave): `chrome://extensions` → Developer mode → **Load unpacked** → the `switchboard-bridge` folder.
2. VS Code: Switchboard → Settings → **Copy token**. Click the Chrome extension icon, paste the token, **Save and connect**. The popup and the panel both show "connected".
3. Accounts → **Web login** → provider → **1. Prepare browser** (opens the site's login page) → log in in the window that opens → **3. Save this login**. Repeat for each account. Do not press "Log out" on the site afterwards.
4. Gemini does not copy cookies: it uses the browser's own Google accounts. Enter the account number in the name box (`0` is the first account, `1: work` names the second).

How a web request runs: the Chrome companion opens a small window on the site, puts the browser into the saved account's login, types the prompt, waits for the answer, converts it back to Markdown (code fences intact), and closes the window. One request per provider at a time. Saved logins stay inside Chrome's extension storage and are never sent to VS Code.

## Codex accounts
Needs the official Codex CLI on this computer. The **Codex** tab checks for it and, if it is missing, shows install steps for your system with copy buttons. Install commands from OpenAI's page at https://developers.openai.com/codex/cli: macOS/Linux `curl -fsSL https://chatgpt.com/codex/install.sh | sh`, or `npm install -g @openai/codex` (needs Node.js). Windows users: see that page (it has Windows and WSL steps). If `codex` is installed but not on the PATH, set `switchboard.codex.path`.

**Add accounts:** Codex tab → name → **Sign in with browser** (or **Use device code** if the browser sign-in cannot reach this computer). The sign-in link or code appears in the tab. Finish the sign-in with the ChatGPT account you want to add; the account is then listed with its email and plan. Do one sign-in at a time, because Codex's browser sign-in uses a fixed local port (1455). Use **Sign in again** on an account whose sign-in expired.

**How it is kept apart:** every account gets its own private `CODEX_HOME` folder inside this extension's storage, and the extension forces Codex to keep that account's login in a file in that folder, not in the shared system keychain. Because of that, accounts cannot overwrite each other. Your normal `~/.codex` sign-in is never touched. Environment variables such as `OPENAI_API_KEY` are removed from the Codex process so it always uses the account's own sign-in. Tokens are never shown, logged, exported or sent to the panel.

**How a task runs:** `codex exec` in read-only mode with a "reply with text only" instruction; the answer is shown in the Ask tab like any other provider's. Codex does not edit your files itself: any edits come back as normal SEARCH/REPLACE cards that you preview and apply.

**Fallback:** the next ready account is used. If it hits its usage limit it is put to sleep until the reset time Codex reported (if the message has no time, one hour, then it is tried again), and the next account takes the same task. The tab lists, per account, when the limit was hit and when it should be back, with a live countdown, plus "next in line" and a "needs sign-in" list. When every Codex account is waiting, the task moves to the next provider in your routing and the error says which account is back first. A missing Codex install stops the Codex step at once instead of trying 100 accounts.

Limits, stated plainly:
- The extension cannot see how much quota is left. It only learns about a limit when an account hits it, and reset times come from Codex's message, so they are approximate.
- The wording of Codex's limit messages is not documented. The classifier recognises the common wording; an unrecognised message is treated as an ordinary failure and shown as such.
- Using several accounts to get around usage limits can violate OpenAI's terms and can get accounts limited. Use accounts you are entitled to use. This is your choice and your risk.
- Saved Codex sign-ins are credentials in this extension's storage folder. Do not share that folder or your profile.

## Read this before using web logins
- **Terms of service.** Driving a chat website with automation, and using several accounts to get past usage limits, can violate a provider's terms and can get accounts limited or banned. API keys are the supported route. Web logins are your choice and your risk.
- **Fragile by nature.** The sites change their pages. When one does, that provider's web accounts fail with a message such as "Chat box not found"; API accounts are unaffected.
- **Web accounts use the site's default model**, not the model field.
- Saved logins are credentials. Anyone with your Chrome profile has them. Keep the bridge token private; regenerate it in Settings if it leaks.

## Ollama, your own endpoints and company networks
- **Ollama** works without a key. Accounts, choose Ollama, press **Detect installed models**, add the account. The extension sends the context size with every request, because Ollama otherwise cuts long prompts without telling you.
- **Endpoints** lets you add any OpenAI-compatible, Anthropic-compatible or Ollama server (LM Studio, vLLM, LiteLLM, Azure OpenAI, a company gateway): address, models, context size and how the key is sent (Bearer, a header, or none). Up to 20. They are saved on this computer only and never exported.
- **Network** (Privacy tab): an HTTP proxy, a no-proxy list and an extra certificate file for company proxies, with a **Test connection** button. SOCKS is not supported.
- **Context fitting:** every request is fitted to the model's window and the answer says what was left out. See `docs/CONTEXT.md` in the repository.

## Privacy filter and audit log
- Secrets (API keys, tokens, private keys, passwords, connection strings) are replaced by placeholders before anything leaves your computer, and put back in the answer so edits still apply. Modes: **Off, Warn, Redact (default), Block**.
- You can add personal data (card numbers, emails, phones, ID numbers) and your own words, links and patterns.
- Models on this computer (loopback addresses) are never filtered. A model on another machine is.
- The audit log records what was sent and where, never prompts, answers, keys or tokens. You can switch it off or clear it.
- The filter is pattern-based. It is a safety net, not a guarantee.

## Privacy
Prompts and the files you attach go to the provider you route to (API) or to that provider's website (web). History is stored on this machine and can be turned off. The bridge listens on `127.0.0.1` only, requires the token, and accepts only browser-extension origins.

## Answers on the right
Press **Open on the right** under an answer, or tick **Show answers on the right** in the Ask tab, to read it in a wide tab beside the editor. Every code block has **Copy**, **Insert at cursor**, **Replace selection**, **New file** and **Save…**. The toolbar has **Copy answer**, **Copy all code**, **Save as .md**, **Apply all**, wrap and text size, and a list of earlier answers. Proposed file changes can be previewed and applied from there too. Command: *AI Switchboard: Open the last answer on the right*.

## Browser control
The **Browser** tab lets the AI work in the Chrome you paired with the Switchboard Bridge, and lets you open, read, click and type in tabs yourself.
- **Set up once:** in Chrome open the Switchboard Bridge options → **Browser control** → allow websites (Chrome asks you; only you can grant it).
- **Pick how careful it is:** *Allowed sites* (default), *Ask every step*, or *Free* (timed, 15 to 120 minutes, turns itself off).
- **Never touched, in any mode:** bank and payment pages, sign-in pages, password managers, AI chat sites and browser settings. Passwords and card numbers are never typed or read.
- **Always in your control:** a Stop button in the panel, in the Chrome popup and on the page itself. Stop halts everything until you press Resume.
- **Read the warning:** a web page can contain text that tries to steer the AI. Switchboard treats page text as untrusted, but no filter is perfect. Use *Allowed sites* for anything with your logged-in accounts, and keep Free mode for pages you trust.

## Skills and modes
A **skill** is a short piece of written guidance the AI follows, for example "debug by forming a hypothesis and testing it" or a code review checklist. Skills are plain text. They never run anything.

A **mode** is a way of working. Pick one in the Ask tab. A mode adds its own instruction and its own skills to that task, and can set the task type:
Development, Debugging, Code review, Refactoring, Testing, Security, Production, Performance, Documentation and Learning are built in. You can make your own.

- **Switch on or off:** each skill has its own switch. Enabled skills are added to the instructions of tasks they apply to. Everything is off until you switch it on.
- **Add your own:** Skills tab → *Add your own skill*. Paste a `SKILL.md`, type guidance, or add `.md` / `.txt` files from your computer.
- **Download from GitHub:** paste a repository address and press *Find*. You see each skill, the repository's licence and which ones you already have, then choose what to download. Downloaded skills start **off**. Press *Update from GitHub* on a skill to fetch its current text.
- **Size limit:** skills together may use up to the size you set (12,000 characters by default). If they are longer, the longest are shortened or left out, and the task tells you which.
- **Every task shows** which mode and skills were used.

Read what you download. A skill is text from someone else that you are asking the AI to follow, and a few wrong words can steer the AI badly. The panel flags wording that tries to override instructions or run commands, but that check is a hint, not a guarantee. Skills go through the privacy filter like everything else you send. Skills and modes are not part of the settings export.

## Local API for Cline, Roo Code, Continue and Aider
Settings → **Local API for Cline…** → turn it on. Use the shown base URL (`http://127.0.0.1:47822/v1` by default) and key. Copy ready-made setup text for each tool with its button. Model names: `switchboard-auto`, `switchboard-<provider>` (for example `switchboard-deepseek`), or `switchboard-<provider>|<task kind>`.
Limits, stated plainly:
- It speaks chat completions only (streaming and non-streaming). There is no embeddings endpoint and **no native tool calling**: a request with `tools` gets a clear 400. Tools that rely on tool calling (parts of Cline and Roo Code) may need their text-based edit mode.
- It listens on `127.0.0.1` only, requires the key, and refuses any request that carries a browser `Origin`, so a web page cannot use it.
- If a provider fails mid-stream and another takes over, the stream restarts with a visible marker rather than silently mixing two answers.
- Web accounts use the site's default model.

## Settings
`switchboard.codex.path`, `switchboard.bridge.port`, `contextBudgetChars` (60000), `timeoutSec` (240), `maxConcurrentTasks` (3), `maxAccountsPerProvider` (100), `preferWeb`, `history.enabled`, `history.max`, `excludeGlobs`.

## Troubleshooting
- **"Browser bridge is not connected"**: open Chrome with the companion installed; re-paste the token; check the port (the bridge tries 10 ports upward).
- **Codex tab says "not installed"**: follow the shown steps, then press Re-check. If `codex --version` works in a terminal but not here, set `switchboard.codex.path` to its full path.
- **Codex sign-in does not finish**: close other Codex sign-in attempts (port 1455 must be free) or use **Use device code**.
- **Account shows "expired"**: log in again through Prepare browser → Save this login; or press Unexpire if it was a one-off.
- **Edit says "SEARCH not found"**: the file changed since the answer. Ask again or use Re-check.


## Automation: what it can and cannot do
- **Auto-apply is off by default.** "Small edits" applies only clean, exact-match edits within your limits. Everything else is held with the reason shown. Nothing is saved for you; Ctrl+Z works.
- **Your check command runs on your computer with your permissions.** Only confirm commands you trust. The panel never runs a command you have not typed and confirmed.
- **Second opinion and Compare use two providers' quota** for one question.
- **Smart routing and health scores come from your own local history.** With few answers they do nothing.
- **Quota left is not readable** for web or Codex accounts. A limit is only known when it happens, and the reset time is the provider's own message (or an estimate).
- **Git:** a branch is created only if you turn it on, a commit contains only files the task changed, and nothing is pushed.
- Using many accounts of one provider to get around limits, and driving chat websites automatically, may break that provider's terms. That risk is yours.
