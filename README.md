# AI Switchboard

Send coding tasks from VS Code (also Cursor, Windsurf and VSCodium) to **DeepSeek, Gemini, Claude, ChatGPT, Mistral and the OpenAI Codex CLI**, with automatic failover between your own accounts. Free and open source (MIT). No telemetry, no server, no runtime dependencies.

> **Heads-up about websites and Codex.** API keys, Ollama and your own endpoints, the privacy filter, safe edits and the Skills system are the stable core. Website logins and Codex sign-ins depend on pages and a command-line tool that change often. They are covered by tests that run against simulated pages and a simulated Codex CLI, so a site that changes its layout may need a small selector fix. See [CONTRIBUTING.md](CONTRIBUTING.md#a-chat-site-stopped-working).

## What it does
- **Three ways to connect a provider:** your own API key (most stable), a website account you are logged into in Chrome (optional, more fragile), or Codex CLI sign-ins (one private folder per account).
- **Failover:** when an account hits a limit it rests until its reset time, an expired login is flagged, and the task moves to the next account or provider. Up to 100 accounts per provider.
- **Routing:** an ordered provider list per task type (code, fix, refactor, review, explain, test, docs, chat).
- **Safe edits:** answers become SEARCH/REPLACE cards you preview and apply. Edits are matched exactly, go through the editor's undo stack, and are never saved for you. Paths outside the workspace, `.git`, `node_modules` and `.env*` are refused.
- **Automation (all opt-in):** auto-apply of small clean edits, your own check command after edits with a bounded fix loop, second opinion / compare / step-by-step runs, smart routing from your own history, quiet hours, git branch and commit helpers, alerts, prompt templates, settings export/import.
- **Skills and modes:** 13 built-in engineering skills and 10 working modes (Debugging, Production, Review…), skills you can download from any public GitHub repository, write yourself, and switch on or off. [How it works](vscode/README.md#skills-and-modes).
- **Guided tour:** a short in-panel tour explains every tab the first time you open it.
- **Local API:** Cline, Roo Code, Continue and Aider can use the router as an OpenAI-compatible provider (chat only, no tool calling).

## Install
**From a release:** download `ai-switchboard-<version>.vsix` from the Releases page, then in VS Code: Extensions → `…` → *Install from VSIX…*. For website accounts also download `switchboard-bridge.zip`, unzip it, and load the folder in `chrome://extensions` (Developer mode → *Load unpacked*).

**From source:**
```sh
git clone <this repo> && cd ai-switchboard
npm run verify        # syntax check, tests, build
# the packages appear in dist/
```
Requirements: Node 20+ and Python 3. No `npm install` is needed because there are no dependencies.

First steps are in [vscode/README.md](vscode/README.md). A Hinglish quick guide is in [docs/SETUP-hinglish.txt](docs/SETUP-hinglish.txt).

## Privacy and safety
- Everything runs on your computer. Prompts go only to the provider you chose.
- API keys are stored in VS Code's secret storage. Website logins stay in the Chrome extension's storage. Codex sign-ins stay in per-account folders. None of these are exported or put in diagnostics.
- The browser bridge listens on `127.0.0.1` only and needs a token.
- Browser control never touches bank, payment, sign-in, password or AI chat pages, and it works only on tabs it opened or you handed over. See [SECURITY.md](SECURITY.md).
- Your check command is stored in your user data, never in a workspace, and runs only after you confirm it.
- Settings that choose a program or a port cannot be set by a repository's `.vscode/settings.json`.
- **Privacy filter.** Secrets in what you attach (API keys, tokens, private keys, passwords, connection strings) are replaced by placeholders before anything leaves your computer, and put back in the answer. You can block instead, add personal data (cards, emails, phones, ID numbers) and your own words and links. Models on this computer are never filtered.
- **Audit log.** A local record of what was sent and where. It never contains prompts, answers, keys or tokens.
- Skills are plain text. They never run, they are fetched only from `github.com` and only when you ask, and imported skills start switched off.
- Custom endpoints and network settings (proxy, certificate) are stored on this computer only and are never exported.

How the context you send is chosen and fitted to each model: [docs/CONTEXT.md](docs/CONTEXT.md).

More in [SECURITY.md](SECURITY.md).

## Responsible use
Automating a chat website, or spreading one person's use over many accounts to get around limits, may break that provider's terms of service and can get accounts limited or banned. API keys are the supported, stable route. The website and Codex pool features exist for people who want failover across accounts **they are entitled to use**; you are responsible for complying with each provider's terms. Contributions that help evade detection, solve CAPTCHAs or hide automation will not be accepted.

## Repository layout
| Path | What |
|---|---|
| `vscode/` | The VS Code extension (plain CommonJS, no build step) |
| `chrome/` | The Chrome companion ("Switchboard Bridge", Manifest V3) |
| `tests/` | Unit and integration tests (`node --test`) and browser e2e tests (Python + Playwright) |
| `scripts/` | Build and check scripts |
| `docs/` | Architecture, adding a provider, releasing |

## Contributing
Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Everyone is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License
[MIT](LICENSE). AI Switchboard is an independent project and is not affiliated with or endorsed by OpenAI, Anthropic, Google, DeepSeek or Mistral AI. Product names belong to their owners.
