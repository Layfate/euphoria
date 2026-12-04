<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/wordmark-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/wordmark-light.png" />
  <img src="docs/wordmark-dark.png" alt="Euphoria" width="380" />
</picture>

<br />
<br />

**One home for all your AI agent accounts.**

Run Claude Code, Codex, Grok and OpenRouter side by side, share one set of skills, MCP servers, plugins and secrets between them, and watch every session as a live graph that costs zero tokens.

<a href="https://github.com/Layfate/euphoria/releases/latest"><img src="docs/badges/release.svg" alt="Release v0.1.0" /></a>
<a href="#-download"><img src="docs/badges/platform.svg" alt="Platform: Windows, macOS, Linux" /></a>
<a href="https://tauri.app"><img src="docs/badges/tauri.svg" alt="Tauri 2" /></a>
<a href="https://www.rust-lang.org"><img src="docs/badges/rust.svg" alt="Rust core" /></a>
<a href="https://www.typescriptlang.org"><img src="docs/badges/typescript.svg" alt="TypeScript, React 19" /></a>

[**Download**](https://github.com/Layfate/euphoria/releases/latest) ·
[Features](#-features) ·
[Screenshots](#-screenshots) ·
[Build from source](#-build-from-source) ·
[Report a bug](https://github.com/Layfate/euphoria/issues)

<br />

<img src="docs/screenshots/workflow.png" alt="Euphoria's live workflow graph" width="100%" />

</div>

<br />

## 📑 Table of contents

- [Why Euphoria](#-why-euphoria)
- [Features](#-features)
- [Screenshots](#-screenshots)
- [Download](#-download)
- [Build from source](#-build-from-source)
- [How it works](#-how-it-works)
- [Where your data lives](#-where-your-data-lives)
- [Project structure](#-project-structure)
- [Testing](#-testing)
- [Privacy](#-privacy)

## 💡 Why Euphoria

If you use more than one AI coding agent, or more than one account of the same agent, every one of them keeps its own folder, its own skills, its own MCP servers and its own copy of your API keys. Euphoria puts them in one window:

- **One sign-in per account, no switching.** Each account runs with its own config folder, so a personal and a work Claude account can sit in tabs next to each other.
- **Set things up once.** A skill, an MCP server, a plugin or an API key added to the Hub reaches every account.
- **See what your agents are doing.** Every prompt, tool call, pass and failure, drawn live from the logs already on your disk.

## ✨ Features

| | |
|---|---|
| 🖥️ **Terminals** | The real Claude Code, Codex, Grok and OpenRouter CLIs (and plain shells) in tabs and split panes, each in its own pseudo-terminal (ConPTY on Windows). Resume the last session with one click; tabs come back when you reopen the app. |
| 🤖 **AI Agents** | Finds the agent folders already on your computer and imports them signed in. Shows who is signed in, tokens and sessions today, and can tidy loose `~/.claude-*` folders into one place, leaving a link behind so other tools keep working. |
| 🧩 **Skills** | One shared skills folder, linked into every account (junctions on Windows, symlinks elsewhere). Collect the skills scattered across accounts, turn any off per account, or write a new one. |
| 🔌 **MCP servers** | Define a server once; Euphoria merges it into each Claude `.claude.json` and into a managed block of Codex's `config.toml`, never touching servers you added by hand. |
| 📦 **Plugins** | See which Claude plugins each account has and share an installed plugin with the others. |
| 🔐 **Env & Secrets** | One `.env` for every agent. Secrets are encrypted (Windows DPAPI, or a key in the macOS Keychain / Linux Secret Service), can be scoped to a single account, and are masked in the UI and redacted from the workflow view. |
| 🕸️ **Workflow** | A live graph of every session built only from local log files: prompts, parallel tool calls, failures and replies. Watching costs **0 tokens**. |
| 🎨 **UI Library** | Moodboards of images, links and notes. Any collection can become a skill that every agent reads before designing UI. |
| 🌗 **Themes** | Dark, light and solarized, with film-grain, stochastic or dithered textures. |

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agents.png" alt="AI Agents" /><p align="center"><b>AI Agents</b>: every account, its sign-in and today's usage</p></td>
    <td width="50%"><img src="docs/screenshots/skills.png" alt="Skills" /><p align="center"><b>Skills</b>: one folder, linked into every account</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/mcp.png" alt="MCP servers" /><p align="center"><b>MCP</b>: define a server once, use it everywhere</p></td>
    <td width="50%"><img src="docs/screenshots/env.png" alt="Env and Secrets" /><p align="center"><b>Env & Secrets</b>: encrypted, masked by default</p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/library.png" alt="UI Library" /><p align="center"><b>UI Library</b>: moodboards that double as Claude skills</p></td>
  </tr>
</table>

## ⬇️ Download

Grab the file for your system from the [latest release](https://github.com/Layfate/euphoria/releases/latest), then install the agent CLIs you want to use (`claude`, `codex`, `grok`, …).

| System | File | Install |
|---|---|---|
| **Windows 10 / 11** (x64) | `Euphoria_<version>_x64-setup.exe` | Run it. Installs for your user only, no admin rights needed. |
| **macOS 11+** (Apple Silicon and Intel) | `Euphoria_<version>_universal.dmg` | Open it and drag **Euphoria** into **Applications**. |
| **Debian / Ubuntu** (x64) | `Euphoria_<version>_amd64.deb` | `sudo apt install ./Euphoria_<version>_amd64.deb` |
| **Fedora / RHEL / openSUSE** (x64) | `Euphoria-<version>-1.x86_64.rpm` | `sudo dnf install ./Euphoria-<version>-1.x86_64.rpm` |
| **Any Linux** (x64) | `Euphoria_<version>_amd64.AppImage` | `chmod +x Euphoria_*.AppImage` and run it. |

> [!NOTE]
> The builds aren't code-signed or notarized yet.
> - **Windows:** SmartScreen may say *"Windows protected your PC"*. Choose **More info → Run anyway**.
> - **macOS:** the first time, right-click Euphoria in Applications and choose **Open**. If macOS says the app *"is damaged"*, run `xattr -dr com.apple.quarantine /Applications/Euphoria.app` once.

**Requirements**
- **Windows:** the Microsoft Edge WebView2 runtime, which Windows 11 already includes. The installer fetches it on older systems.
- **Linux:** WebKitGTK 4.1, which the `.deb` and `.rpm` pull in. Encrypted secrets also need a Secret Service keyring (GNOME Keyring or KWallet); without one, Euphoria can't store secrets.
- **macOS:** the first time you save a secret, macOS asks whether Euphoria may use the Keychain. Choose **Always Allow**.

## 🛠️ Build from source

You need [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system (WebView2 on Windows, Xcode Command Line Tools on macOS, WebKitGTK and friends on Linux).

```powershell
git clone https://github.com/Layfate/euphoria.git
cd euphoria
npm install

npm run dev      # app with hot reload for the UI
npm run build    # release app in src-tauri/target/release/
npm run dist     # installers in src-tauri/target/release/bundle/ (.exe, .dmg, .deb/.rpm/.AppImage)
npm start        # build, then start the release app
```

| Script | What it does |
|---|---|
| `npm run dev` | Starts Vite and the Tauri app together; UI changes reload instantly. |
| `npm run typecheck` | Type-checks the React UI. |
| `npm test` | Runs the Rust unit and sandbox tests. |
| `npm run check` | `typecheck` plus `cargo clippy` with warnings as errors. |
| `npm run dist` | Installers for the system you build on; [GitHub Actions](.github/workflows/build.yml) builds all three. |
| `npm run shots` | Screenshots of every panel against a sandbox home (see [Testing](#-testing)). |

## ⚙️ How it works

Euphoria is a [Tauri 2](https://tauri.app) app: the window is a React + TypeScript page, and everything that touches your files, terminals and secrets is Rust.

```mermaid
flowchart LR
  UI["React UI<br/>(TypeScript)"] -- "invoke · events" --> Core["Rust core<br/>(Tauri 2)"]
  Core --> PTY["Terminals (pty)<br/>claude · codex · grok"]
  Core --> Hub["Hub sync<br/>links · .claude.json · config.toml"]
  Core --> Sec["Secrets<br/>DPAPI · Keychain · Secret Service"]
  Logs["Local session logs<br/>*.jsonl"] -- "file watcher" --> Core
```

**Environment each terminal gets**, in order (later wins):

> process env → Hub `.env` → Global secrets → agent settings (config dir, API key, model) → account variables → account secrets

Plain shell tabs only get Global secrets if you turn on *Give secrets to plain shells*.

## 📂 Where your data lives

| Path | What |
|---|---|
| `~/.euphoria/euphoria.json` | Accounts, settings, open tabs, and the *names* of secrets (never their values) |
| `~/.euphoria/secrets.bin` | API keys and secret values, encrypted: with DPAPI for your Windows user, or with a key kept in the macOS Keychain / Linux Secret Service |
| `~/.euphoria/accounts/<agent>/<name>/` | Each account's config folder (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) |
| `~/.euphoria/hub/skills/` | Shared skills, linked into every account |
| `~/.euphoria/hub/mcp.json` | Shared MCP servers (Claude format) |
| `~/.euphoria/hub/.env` | Global plain-text variables (the Raw editor) |
| `~/.euphoria/library/` | UI Library collections and their images |
| `~/.euphoria/backups/<time>/` | A copy of every file Euphoria changed or moved, taken before the change |

The default `~/.claude` folder always stays where it is, because plain `claude` outside Euphoria depends on it.

## 🗂️ Project structure

```text
euphoria/
├── src/
│   ├── renderer/          React UI: views, components, themes, the Tauri bridge (api.ts)
│   └── shared/types.ts    Data shapes shared by the UI and the Rust core
├── src-tauri/
│   ├── src/
│   │   ├── main.rs        Window, IPC dispatch, eu-asset:// image protocol
│   │   ├── accounts.rs    Agent kinds, detection, per-account environment, Organize
│   │   ├── hub.rs         Skill junctions, MCP merge, plugin sharing
│   │   ├── env.rs         Env & Secrets: scopes, import/export, redaction
│   │   ├── secrets.rs     DPAPI on Windows; Keychain / Secret Service key elsewhere
│   │   ├── toml.rs        Just enough TOML for Codex's [mcp_servers.*]
│   │   ├── watcher.rs     Workflow graphs from Claude and Codex JSONL logs
│   │   ├── library.rs     UI Library and its Claude reference skills
│   │   ├── pty.rs         Terminals (ConPTY on Windows)
│   │   └── store.rs       Paths, state file, backups, .env parsing
│   └── tauri.conf.json    (+ tauri.macos/linux.conf.json for the .dmg, .deb, .rpm, .AppImage)
├── .github/workflows/     Tests and installers for Windows, macOS and Linux
├── scripts/               shots.mjs (panel screenshots), start.mjs
└── docs/                  Logo and README screenshots
```

## 🧪 Testing

```powershell
npm test
```

The Rust suite covers TOML round trips, `.env` editing, secret detection, log parsing for Claude and Codex, links, secret encryption, and one end-to-end sandbox run that imports fake accounts, collects and syncs skills and MCP servers, shares a plugin, moves accounts into `~/.euphoria/accounts`, and checks that secret values never reach a file in clear text. It runs entirely in a temporary folder and never touches your real accounts, and CI runs it on Windows, macOS and Linux.

To drive the real app against a throwaway home and capture every panel (Windows, through WebView2's DevTools port):

```powershell
npm run build -- --debug
node scripts/shots.mjs --home C:\temp\euphoria-sandbox --out shots
```

`EUPHORIA_USER_HOME` and `EUPHORIA_HOME` point the app at any folder, so you can try it without touching your own setup.

## 🔒 Privacy

Everything stays on your computer under `~/.euphoria`. Euphoria makes no network requests of its own: the Workflow view reads log files that the agent CLIs already write, and secrets are only handed to the processes that need them.

<div align="center">
<br />
<sub>Made for people who juggle more than one AI agent. Windows, macOS and Linux.</sub>
</div>
