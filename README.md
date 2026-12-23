<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/wordmark-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/wordmark-light.png" />
  <img src="docs/wordmark-dark.png" alt="Euphoria" width="380" />
</picture>

<br />
<br />

**A unified desktop workspace for AI coding agents.**

Run multiple agent accounts side by side, share one set of skills, MCP servers, plugins and secrets across all of them, and follow every session as a live workflow graph built from local logs.

<a href="https://github.com/Layfate/euphoria/releases/latest"><img src="docs/badges/release.svg" alt="Release v0.3.0" /></a>
<a href="#-download"><img src="docs/badges/platform.svg" alt="Platform: Windows, macOS, Linux" /></a>
<a href="https://tauri.app"><img src="docs/badges/tauri.svg" alt="Tauri 2" /></a>
<a href="https://www.rust-lang.org"><img src="docs/badges/rust.svg" alt="Rust core" /></a>
<a href="https://www.typescriptlang.org"><img src="docs/badges/typescript.svg" alt="TypeScript, React 19" /></a>
<a href="LICENSE"><img src="docs/badges/license.svg" alt="License: MIT" /></a>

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
- [License](#-license)

## 💡 Why Euphoria

Every AI agent, and every account of the same agent, keeps its own configuration, skills, MCP servers and API keys. Euphoria brings them into one place:

- **Isolated accounts.** Each account runs with its own configuration, so personal and work accounts work side by side without signing in and out.
- **Configure once.** Skills, MCP servers, plugins and keys defined in the Hub reach every account.
- **Full visibility.** Prompts, tool calls and failures appear live, read from logs already on disk.

## ✨ Features

| | |
|---|---|
| 🖥️ **Terminals** | Agent CLIs and shells in tabs and split panes, each in its own pseudo-terminal. Resume the last session in one click; open tabs are restored on launch. A tab is marked when its agent finishes, with a desktop notification if Euphoria is in the background, and closing one that is still working asks first. |
| 🤖 **AI Agents** | Detects existing agent installations and imports them with their sign-in. Shows account status, two weeks of token usage and Codex plan limits, and consolidates scattered configuration folders into one location, leaving a link behind for compatibility. |
| 🧩 **Skills** | One skills folder linked into every account. Collect existing skills, disable any of them per account, or write new ones. |
| 🔌 **MCP servers** | Define a server once and Euphoria writes it into each agent's configuration, leaving servers you added by hand untouched. |
| 📦 **Plugins** | Choose a plugin once and Euphoria installs it on every Claude and Codex account, including ones you add later, using each agent's own installer. Turn it off for any account. |
| 🔐 **Env & Secrets** | One environment for every agent. Secrets are encrypted with the operating system's credential store, can be scoped to a single account, and are masked in the UI and redacted from logs. |
| 🕸️ **Workflow** | A live graph of every session (prompts, parallel tool calls, failures and replies) built entirely from local logs, at zero token cost. Search every past session and resume it. |
| 🎨 **UI Library** | Moodboards of images, links and notes that agents read as design reference. |
| 🌗 **Themes** | Dark, light and solarized, with optional film-grain, stochastic or dithered textures. |

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agents.png" alt="AI Agents" /><p align="center"><b>AI Agents</b>: every account, its sign-in and usage</p></td>
    <td width="50%"><img src="docs/screenshots/skills.png" alt="Skills" /><p align="center"><b>Skills</b>: one folder, linked into every account</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/mcp.png" alt="MCP servers" /><p align="center"><b>MCP</b>: define a server once, use it everywhere</p></td>
    <td width="50%"><img src="docs/screenshots/env.png" alt="Env and Secrets" /><p align="center"><b>Env & Secrets</b>: encrypted, masked by default</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/plugins.png" alt="Plugins" /><p align="center"><b>Plugins</b>: choose once, installed everywhere</p></td>
    <td width="50%"><img src="docs/screenshots/library.png" alt="UI Library" /><p align="center"><b>UI Library</b>: moodboards that double as agent skills</p></td>
  </tr>
</table>

## ⬇️ Download

Grab the file for your system from the [latest release](https://github.com/Layfate/euphoria/releases/latest), then install the AI agent CLIs you use and make sure they are on your `PATH`.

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
  Core --> PTY["Terminals (pty)<br/>agent CLIs · shells"]
  Core --> Hub["Hub sync<br/>links · agent configs"]
  Core --> Sec["Secrets<br/>DPAPI · Keychain · Secret Service"]
  Logs["Local session logs<br/>*.jsonl"] -- "file watcher" --> Core
```

**Environment each terminal gets**, in order (later wins):

> process env → Hub `.env` → Global secrets → agent settings (config dir, API key, model) → account variables → account secrets

Plain shell tabs only get Global secrets if you turn on *Give secrets to plain shells*.

### Plugins

Euphoria keeps the list of plugins you chose and runs `claude plugin install` or `codex plugin add` for each account, so every account has its own copy. It only uninstalls copies it installed itself.

A plugin made only for Claude still installs in Codex, where its skills, commands and MCP servers work but its agents and hooks may not. The Plugins page marks it **Partial**. Grok accounts don't get plugins.

### Usage

Token counts come from the agents' own logs. They leave out what was read from the prompt cache, and sub-agents, which keep separate logs. Plan limits are shown for Codex, which records them; Claude doesn't.

## 📂 Where your data lives

| Path | What |
|---|---|
| `~/.euphoria/euphoria.json` | Accounts, settings, open tabs, and the *names* of secrets (never their values) |
| `~/.euphoria/secrets.bin` | API keys and secret values, encrypted: with DPAPI for your Windows user, or with a key kept in the macOS Keychain / Linux Secret Service |
| `~/.euphoria/accounts/<agent>/<name>/` | Each account's config folder (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) |
| `~/.euphoria/hub/skills/` | Shared skills, linked into every account |
| `~/.euphoria/hub/mcp.json` | Shared MCP server definitions |
| `~/.euphoria/hub/.env` | Global plain-text variables (the Raw editor) |
| `~/.euphoria/history.json` | Index of past sessions (titles, folders, tokens per day), built from the agents' logs. Safe to delete |
| `~/.euphoria/library/` | UI Library collections and their images |
| `~/.euphoria/backups/<time>/` | A copy of every file Euphoria changed or moved, taken before the change |

Each agent's default configuration folder stays where it is, so the CLI keeps working outside Euphoria.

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
│   │   ├── hub.rs         Skill junctions, MCP merge
│   │   ├── plugins.rs     Installs the shared plugins through each agent's CLI
│   │   ├── env.rs         Env & Secrets: scopes, import/export, redaction
│   │   ├── secrets.rs     DPAPI on Windows; Keychain / Secret Service key elsewhere
│   │   ├── toml.rs        TOML reader/writer for MCP server blocks
│   │   ├── watcher.rs     Workflow graphs from agent session logs (JSONL)
│   │   ├── history.rs     Index of every past session, usage per day, plan limits
│   │   ├── library.rs     UI Library and its reference skills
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

The Rust suite covers TOML round trips, `.env` editing, secret detection, session log parsing, links, secret encryption, and one end-to-end sandbox run that imports fake accounts, collects and syncs skills and MCP servers, installs and removes plugins through a stand-in CLI, indexes past sessions, moves accounts into `~/.euphoria/accounts`, and checks that secret values never reach a file in clear text. It runs entirely in a temporary folder and never touches your real accounts, and CI runs it on Windows, macOS and Linux.

To drive the real app against a throwaway home and capture every panel (Windows, through WebView2's DevTools port):

```powershell
npm run build -- --debug
node scripts/shots.mjs --home C:\temp\euphoria-sandbox --out shots
```

`EUPHORIA_USER_HOME` and `EUPHORIA_HOME` point the app at any folder, so you can try it without touching your own setup.

## 🔒 Privacy

Everything stays on your computer under `~/.euphoria`. The Workflow view and usage read log files that the agent CLIs already write, and secrets are only handed to the processes that need them.

Euphoria uses the network in two cases:

- **Update check:** once a day it asks GitHub for the newest release number, only if you said yes. *Check now* in Settings asks once.
- **Plugins:** when you add or share a plugin, the agent's CLI downloads it from the source you chose.

## 📄 License

Released under the [MIT License](LICENSE).

<div align="center">
<br />
<sub>Made for people who juggle more than one AI agent. Windows, macOS and Linux.</sub>
</div>
