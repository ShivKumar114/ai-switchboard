<div align="center">

<img src="chrome/icons/128.png" width="88" alt="AI Switchboard logo">

# AI Switchboard

**Hit a limit? Keep coding.**

One VS Code panel for DeepSeek, Gemini, Claude, ChatGPT, Mistral, OpenAI Codex CLI and Ollama,
with automatic failover between your own accounts.

[![CI](https://github.com/ShivKumar114/ai-switchboard/actions/workflows/ci.yml/badge.svg)](https://github.com/ShivKumar114/ai-switchboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![VS Code 1.85+](https://img.shields.io/badge/VS%20Code-1.85%2B-007ACC)
![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)

[Install](#install) · [Quick start](#quick-start) · [Features](#features) · [Privacy](#privacy-and-security) · [Contributing](#contributing)

</div>

---

<table>
<tr>
<td width="50%"><img src="docs/images/ask.png" alt="Ask tab with routing log and reviewable file changes"><p align="center"><b>Ask, then review every edit</b></p></td>
<td width="50%"><img src="docs/images/routing.png" alt="Routing tab with provider order per task type"><p align="center"><b>Provider order per task type</b></p></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/privacy.png" alt="Privacy tab with secret filter and audit log"><p align="center"><b>Secret filter and audit log</b></p></td>
<td width="50%"><img src="docs/images/skills.png" alt="Skills tab with built-in modes"><p align="center"><b>Skills and working modes</b></p></td>
</tr>
</table>

<sub>Screenshots of the real panel UI with demo data.</sub>

## Why AI Switchboard

- **No interruptions.** When an account hits a limit, the task moves to the next account or provider.
- **You stay in control.** Answers become edit cards that you preview and apply.
- **Private by design.** No telemetry and no server of ours. Prompts go only to the provider you choose.
- **Lightweight.** Plain JavaScript, no runtime dependencies, no build step.

Works in VS Code, Cursor, Windsurf and VSCodium.

## Ways to connect

| Method | Providers | Notes |
|---|---|---|
| **API key** | DeepSeek, Gemini, Claude, ChatGPT, Mistral | Recommended. The most stable option. |
| **Local / self-hosted** | Ollama, LM Studio, vLLM, LiteLLM, Azure OpenAI, custom endpoints | Models on your own machine need no key. |
| **Codex CLI** | OpenAI Codex | One private sign-in folder per account. |
| **Website login** *(experimental)* | DeepSeek, Gemini, Claude, ChatGPT | Needs the Chrome companion. Breaks when a site changes. |

> [!IMPORTANT]
> Automating a chat website, or spreading use across several accounts to get around limits, may break a provider's terms of service and can get accounts limited or banned. Use only accounts you are entitled to use. See [Responsible use](#responsible-use).

## Install

### From a release
1. Download `ai-switchboard-<version>.vsix` from [Releases](https://github.com/ShivKumar114/ai-switchboard/releases).
2. In VS Code: **Extensions** → `…` → **Install from VSIX…**
3. *(Website logins and browser control only)* Download `switchboard-bridge.zip`, unzip it, open `chrome://extensions`, turn on **Developer mode** and click **Load unpacked**.

### From source
Requires Node 20+ and Python 3. No `npm install` is needed.

```sh
git clone https://github.com/ShivKumar114/ai-switchboard.git
cd ai-switchboard
npm run verify   # syntax check, tests and build; packages appear in dist/
```

## Quick start

1. Open the **AI Switchboard** icon in the activity bar.
2. Go to **Accounts → API key**, pick a provider, paste your key and press **Add**.
3. Press **Test** on the new account.
4. Open the **Ask** tab, attach code if you want, and send your question.
5. Preview the diff and press **Apply**.

Full guide: [extension manual](vscode/README.md) · [English setup](docs/SETUP-english.txt) · [Hinglish setup](docs/SETUP-hinglish.txt)

## Features

| Area | What you get |
|---|---|
| **Failover** | Limited accounts rest until reset, expired logins are flagged, up to 100 accounts per provider. |
| **Routing** | An ordered provider list for each task type: code, fix, refactor, review, explain, test, docs, chat. |
| **Safe edits** | SEARCH/REPLACE cards with diff preview and undo. `.git`, `node_modules`, `.env*` and paths outside the workspace are refused. |
| **Automation** *(opt-in)* | Auto-apply small edits, run your check command, second opinion, compare, step-by-step runs, Git helpers. |
| **Skills and modes** | 13 built-in engineering skills, 10 modes, your own skills, or import from GitHub. |
| **Browser control** | Let the AI read, click and type in tabs you allow, with safety modes and a Stop button. |
| **Local API** | Use the router from Cline, Roo Code, Continue or Aider (chat only, no tool calling). |

## How it works

```mermaid
flowchart LR
    P[VS Code panel] --> H[Host] --> E[Engine]
    E --> A[Provider APIs / Ollama]
    E --> C[Codex CLI]
    E --> B[Local bridge<br>127.0.0.1 + token]
    B --> X[Chrome companion] --> W[Chat websites]
```

Each request is fitted to the model's context window, filtered for secrets, sent, and recorded in a local metadata-only audit log. Details: [architecture](docs/ARCHITECTURE.md) · [context handling](docs/CONTEXT.md).

## Privacy and security

- API keys are kept in VS Code secret storage.
- Secrets in what you send are replaced by placeholders, or the request is blocked, as you choose. The filter is pattern-based, so treat it as a safety net, not a guarantee.
- The audit log never stores prompts, answers, keys or tokens.
- The browser bridge listens on `127.0.0.1` only and requires a token.
- Saved website logins stay in the Chrome extension's storage. Protect your browser profile.
- Browser control blocks pages it recognises as bank, payment, sign-in, password or AI chat pages.

Found a vulnerability? Please report it privately. See [SECURITY.md](SECURITY.md).

## Responsible use

API keys are the supported, stable route. Website logins and multi-account pools are for accounts **you are entitled to use**, and you are responsible for following each provider's terms. Contributions that evade detection, solve CAPTCHAs or hide automation are not accepted.

## Contributing

Contributions are welcome, especially fixes when a chat site changes its layout.

```sh
npm run verify      # required before a pull request
npm run test:e2e    # for UI or adapter changes (needs Playwright)
```

Read [CONTRIBUTING.md](CONTRIBUTING.md), [how to add a provider](docs/ADDING_A_PROVIDER.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

| Folder | Contents |
|---|---|
| `vscode/` | VS Code extension |
| `chrome/` | Chrome companion (Manifest V3) |
| `tests/` | Unit, integration and browser tests |
| `scripts/` | Build and check scripts |
| `docs/` | Architecture and guides |

## License

[MIT](LICENSE) © 2026 Shiv Kumar and AI Switchboard contributors.

AI Switchboard is an independent project, not affiliated with or endorsed by OpenAI, Anthropic, Google, DeepSeek or Mistral AI. Product names belong to their owners.