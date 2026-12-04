import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EuphoriaState, Settings } from '../shared/types';

export const HOME = path.resolve(process.env.EUPHORIA_USER_HOME || os.homedir());
export const ROOT = path.resolve(process.env.EUPHORIA_HOME || path.join(HOME, '.euphoria'));
export const HUB = path.join(ROOT, 'hub');
/** New accounts live in accounts/<agent>/<name>/ */
export const ACCOUNTS = path.join(ROOT, 'accounts');
export const HUB_SKILLS = path.join(HUB, 'skills');
export const HUB_MCP = path.join(HUB, 'mcp.json');
export const HUB_ENV = path.join(HUB, '.env');
export const LIBRARY = path.join(ROOT, 'library');
export const LIBRARY_ASSETS = path.join(LIBRARY, 'assets');
export const BACKUPS = path.join(ROOT, 'backups');
const STATE_FILE = path.join(ROOT, 'euphoria.json');
const SECRETS_FILE = path.join(ROOT, 'secrets.bin');

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  texture: 'grain',
  grain: 0.35,
  shell: 'powershell.exe',
  restoreTabs: true,
  layout: 'single',
  fontSize: 13,
  envMask: true,
  envAutoHide: true,
  envRedact: true,
  envShellSecrets: false,
};

function ensureDirs() {
  for (const d of [ROOT, HUB, HUB_SKILLS, LIBRARY, LIBRARY_ASSETS, BACKUPS]) fs.mkdirSync(d, { recursive: true });
  if (!fs.existsSync(HUB_MCP)) fs.writeFileSync(HUB_MCP, JSON.stringify({ mcpServers: {} }, null, 2));
  if (!fs.existsSync(HUB_ENV))
    fs.writeFileSync(HUB_ENV, '# Shared by every terminal Euphoria opens (all accounts).\n# KEY=value, one per line.\n');
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Write via temp file + rename so a crash never leaves half a file. */
export function writeJsonAtomic(file: string, data: unknown) {
  const tmp = `${file}.euphoria-tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function writeTextAtomic(file: string, text: string) {
  const tmp = `${file}.euphoria-tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

let stamp = '';
/** Copy a file into backups/<session stamp>/<label>/ before Euphoria changes it. */
export function backupFile(file: string, label: string) {
  if (!fs.existsSync(file)) return;
  if (!stamp) stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(BACKUPS, stamp, label);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, path.basename(file));
  if (!fs.existsSync(dest)) fs.copyFileSync(file, dest);
}

export function backupDir(label: string) {
  if (!stamp) stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(BACKUPS, stamp, label);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

let state: EuphoriaState;

function migrateSettings(s: Settings): Settings {
  const t = s.theme as string;
  if (t === 'solarized-dark') s.theme = 'dark';
  else if (t === 'solarized-light') s.theme = 'solarized';
  else if (!['dark', 'light', 'solarized'].includes(t)) s.theme = 'dark';
  return s;
}

export function loadState(): EuphoriaState {
  ensureDirs();
  const s = readJson<Partial<EuphoriaState>>(STATE_FILE, {});
  state = {
    version: 1,
    accounts: s.accounts ?? [],
    settings: migrateSettings({ ...DEFAULT_SETTINGS, ...(s.settings ?? {}) }),
    tabs: s.tabs ?? [],
    activeTab: s.activeTab,
    recentDirs: s.recentDirs ?? [],
    skillMeta: s.skillMeta ?? {},
    mcpMeta: s.mcpMeta ?? {},
    managedMcp: s.managedMcp ?? {},
    importedOnce: s.importedOnce ?? false,
    secretVars: s.secretVars ?? [],
  };
  return state;
}

export function getState() {
  return state;
}

let saveTimer: NodeJS.Timeout | null = null;
export function saveState(now = false) {
  const write = () => {
    saveTimer = null;
    writeJsonAtomic(STATE_FILE, state);
  };
  if (now) {
    if (saveTimer) clearTimeout(saveTimer);
    write();
    return;
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(write, 200);
}

export function patchState(patch: Partial<EuphoriaState>) {
  Object.assign(state, patch);
  saveState();
}

/* ---------- secrets (DPAPI via Electron safeStorage) ---------- */

type Crypto = { encrypt(s: string): Buffer; decrypt(b: Buffer): string; available(): boolean };
let crypto: Crypto | null = null;
export function setCrypto(c: Crypto) {
  crypto = c;
}

function readSecrets(): Record<string, string> {
  if (!crypto || !fs.existsSync(SECRETS_FILE)) return {};
  try {
    return JSON.parse(crypto.decrypt(fs.readFileSync(SECRETS_FILE)));
  } catch {
    return {};
  }
}

export function getSecret(key: string): string | undefined {
  return readSecrets()[key];
}

export function setSecret(key: string, value: string | null) {
  if (!crypto || !crypto.available()) throw new Error('Secure storage is not available on this system.');
  const all = readSecrets();
  if (value) all[key] = value;
  else delete all[key];
  fs.writeFileSync(SECRETS_FILE, crypto.encrypt(JSON.stringify(all)));
}

export function hasSecret(key: string) {
  return !!readSecrets()[key];
}

/* ---------- .env parsing ---------- */

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      const q = v[0];
      v = v.slice(1, -1);
      if (q === '"') v = v.replace(/\\n/g, '\n').replace(/\\"/g, '"');
    } else {
      const hash = v.search(/\s#/);
      if (hash >= 0) v = v.slice(0, hash).trim();
    }
    out[m[1]] = v;
  }
  return out;
}

export function readHubEnv(): Record<string, string> {
  try {
    return parseEnv(fs.readFileSync(HUB_ENV, 'utf8'));
  } catch {
    return {};
  }
}
