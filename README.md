# Euphoria

One home for all your AI agent accounts (Claude, Codex, Grok, OpenRouter): real CLIs inside, a shared Hub of skills, MCP servers, plugins and Env & Secrets, a live zero-token workflow graph, and a UI reference library.

Windows only for now.

## Download

Get the installer, `Euphoria Setup <version>.exe`, from [Releases](https://github.com/Layfate/euphoria/releases). It isn't code-signed yet, so Windows SmartScreen may warn the first time: choose **More info → Run anyway**.

## Run

```
npm install          # once (see "Electron download" below if it fails)
npm start            # build + launch
npm run dist         # Windows installer in release/ (Euphoria Setup <version>.exe)
```

Or double-click `Euphoria.cmd` (builds on first run, then starts with no console window).

Dev mode with hot reload for the UI: `npm run dev`.

### Electron download

npm 11 blocks install scripts, and on some networks (broken IPv6) Node's `fetch` can't download Electron's binary. Fetch it with curl over IPv4:

```
curl -4 -L -o electron.zip https://github.com/electron/electron/releases/download/v45.6.0/electron-v45.6.0-win32-x64.zip
unzip electron.zip -d node_modules/electron/dist && printf electron.exe > node_modules/electron/path.txt
```

## Where things live

| Path | What |
|---|---|
| `~/.euphoria/euphoria.json` | accounts, settings, open tabs, names of secrets (never their values) |
| `~/.euphoria/accounts/<agent>/<name>/` | each account's config folder (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`). New accounts start here; **AI Agents → Review & organize** moves older `~/.claude-*` / `~/.codex` folders in (a rename on the same drive) and leaves a junction at the old path so outside tools keep working. The default `~/.claude` stays put. |
| `~/.euphoria/secrets.bin` | API keys and secret env values (Windows DPAPI via `safeStorage`) |
| `~/.euphoria/hub/skills/` | shared skills (junctioned into every account) |
| `~/.euphoria/hub/mcp.json` | shared MCP servers (Claude format) |
| `~/.euphoria/hub/.env` | Global plain-text env (the Raw editor). Secrets and account-scoped vars are kept out of it |
| `~/.euphoria/library/` | UI Library collections + copied images |
| `~/.euphoria/backups/<time>/` | every file Euphoria changed or moved, before the change |

## Code map

- `src/main/accounts.ts`: agent kinds, account detection, per-account env (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, keys), `accounts/` layout and Organize (move + junction)
- `src/main/env.ts`: Env & Secrets: plain vs secret storage, scopes, injection order, redaction, import/export
- `src/main/pty.ts`: terminals (node-pty, ConPTY), CLI runs inside your shell
- `src/main/hub.ts`: skills junctions, MCP merge (`.claude.json` + Codex `config.toml` managed block), plugin sharing
- `src/main/toml.ts`: minimal TOML read/write for Codex MCP tables
- `src/main/watcher.ts`: Workflow graphs from local Claude/Codex JSONL logs (0 tokens)
- `src/main/library.ts`: UI Library + "use as Claude reference" skill writer
- `src/renderer/`: React UI (themes in `themes.ts`, texture in `components/Texture.tsx`, official agent/shell logos in `components/logos.tsx`)

## Tests

```
npm test                                  # unit: TOML, .env, frontmatter, env line edits, secret detection
```

Sandbox probes (never touch real accounts; they refuse to run unless the home is inside a scratch folder):

```
npx esbuild test/integration.probe.ts --bundle --platform=node --format=cjs --outfile=.test-dist/i.cjs
USERPROFILE=<empty scratch dir> node .test-dist/i.cjs        # junctions, MCP merge, plugins, backups

```

```
npx esbuild test/organize.probe.ts --bundle --platform=node --format=cjs --outfile=.test-dist/o.cjs --external:electron --external:@lydell/node-pty
EUPHORIA_USER_HOME=<empty scratch dir> node .test-dist/o.cjs  # accounts/ layout, move + junction, secrets, scopes, redaction
```

### Env injection order

process env → Hub `.env` → Global secrets (agents always; plain shells only with *Give secrets to plain shells*) → agent settings (config dir, API key, model) → account plain vars → account secrets. Later wins.

For screenshots of every panel against a sandbox: `EUPHORIA_USER_HOME=<dir> EUPHORIA_HOME=<dir>/.euphoria EUPHORIA_SHOTS=<out dir> electron .`
(Don't override `USERPROFILE` for Electron itself; it won't start.)
