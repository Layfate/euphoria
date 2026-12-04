import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Account, AgentKind } from '../shared/types';
import { secretsFor } from './env';
import { ACCOUNTS, HOME, backupFile, getSecret, getState, readHubEnv, readJson, saveState } from './store';

export const AGENTS: Record<AgentKind, { label: string; command: string; color: string; usesDir: boolean; usesKey: boolean }> = {
  claude: { label: 'Claude', command: 'claude', color: '#d97757', usesDir: true, usesKey: false },
  codex: { label: 'Codex', command: 'codex', color: '#10a37f', usesDir: true, usesKey: false },
  grok: { label: 'Grok (xAI)', command: 'grok', color: '#9aa4b2', usesDir: false, usesKey: true },
  openrouter: { label: 'OpenRouter', command: 'claude', color: '#6467f2', usesDir: true, usesKey: true },
};

export const PALETTE = ['#d97757', '#10a37f', '#6467f2', '#e0a526', '#d33682', '#2aa198', '#859900', '#b58900', '#268bd2', '#cb4b16'];

export function slugify(s: string) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'account'
  );
}

export function newId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/* ---------- per-account paths ---------- */

export function isClaudeLike(a: Account) {
  return a.agent === 'claude' || a.agent === 'openrouter';
}

export function claudeJsonPath(a: Account) {
  // The stock ~/.claude keeps its settings next to the folder (~/.claude.json). Derive it from the
  // account's own folder, never from the process home, so a sandboxed state can't touch real files.
  return a.isDefault ? path.join(path.dirname(a.configDir!), '.claude.json') : path.join(a.configDir!, '.claude.json');
}

export function skillsDir(a: Account): string | null {
  if (!a.configDir) return null;
  if (isClaudeLike(a) || a.agent === 'codex') return path.join(a.configDir, 'skills');
  return null;
}

export function logsDir(a: Account): string | null {
  if (!a.configDir) return null;
  if (isClaudeLike(a)) return path.join(a.configDir, 'projects');
  if (a.agent === 'codex') return path.join(a.configDir, 'sessions');
  return null;
}

export function codexConfigPath(a: Account) {
  return path.join(a.configDir!, 'config.toml');
}

/* ---------- detection of existing accounts ---------- */

export interface Detected {
  agent: AgentKind;
  configDir: string;
  isDefault: boolean;
  suggestedName: string;
  email?: string;
}

function realLower(p: string) {
  try {
    return fs.realpathSync.native(p).toLowerCase();
  } catch {
    return path.resolve(p).toLowerCase();
  }
}

function looksLikeAccount(agent: AgentKind, dir: string) {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (agent === 'codex') return has('config.toml') || has('auth.json') || has('sessions');
  return has('settings.json') || has('.credentials.json') || has('projects') || has('.claude.json');
}

export function detectExisting(): Detected[] {
  const st = getState();
  const known = new Set<string>();
  for (const a of st.accounts) if (a.configDir) known.add(realLower(a.configDir));
  const out: Detected[] = [];

  // folders already in ~/.euphoria/accounts/<agent>/<name> that Euphoria doesn't know (e.g. after a reset)
  for (const agent of ['claude', 'codex', 'openrouter'] as AgentKind[]) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(path.join(ACCOUNTS, agent));
    } catch {}
    for (const n of names) {
      const full = path.join(ACCOUNTS, agent, n);
      if (known.has(realLower(full)) || !fs.statSync(full).isDirectory() || !looksLikeAccount(agent === 'codex' ? 'codex' : 'claude', full)) continue;
      out.push({ agent: agent === 'openrouter' ? 'claude' : agent, configDir: full, isDefault: false, suggestedName: n });
    }
  }

  let entries: string[] = [];
  try {
    entries = fs.readdirSync(HOME);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = path.join(HOME, name);
    // a link left behind by "Organize" resolves to a known account: skip it
    if (known.has(realLower(full))) continue;
    let isDir = false;
    try {
      isDir = fs.statSync(full).isDirectory();
    } catch {}
    if (!isDir) continue;
    const m = name.match(/^\.(claude|codex)(?:[-_.](.+))?$/i);
    if (!m) continue;
    const agent = m[1].toLowerCase() as AgentKind;
    const has = (f: string) => fs.existsSync(path.join(full, f));
    if (agent === 'claude' && !(has('settings.json') || has('.credentials.json') || has('projects') || has('.claude.json'))) continue;
    if (agent === 'codex' && !(has('config.toml') || has('auth.json') || has('sessions'))) continue;
    const isDefault = agent === 'claude' && !m[2];
    const suggestedName = m[2] ? m[2] : agent === 'claude' ? 'Claude Main' : 'Codex Main';
    const det: Detected = { agent, configDir: full, isDefault, suggestedName };
    if (agent === 'claude') {
      const cj = readJson<any>(isDefault ? path.join(path.dirname(full), '.claude.json') : path.join(full, '.claude.json'), {});
      det.email = cj?.oauthAccount?.emailAddress;
    }
    out.push(det);
  }
  out.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.configDir.localeCompare(b.configDir, undefined, { numeric: true }));
  return out;
}

export function addAccount(input: {
  name: string;
  agent: AgentKind;
  color?: string;
  configDir?: string;
  isDefault?: boolean;
  command?: string;
  model?: string;
}): Account {
  const st = getState();
  const def = AGENTS[input.agent];
  let configDir = input.configDir;
  if (!configDir && def.usesDir) configDir = plannedDir(input.agent, input.name);
  if (configDir) fs.mkdirSync(configDir, { recursive: true });
  const acc: Account = {
    id: newId(),
    name: input.name.trim() || def.label,
    agent: input.agent,
    color: input.color || PALETTE[st.accounts.length % PALETTE.length],
    configDir,
    isDefault: !!input.isDefault,
    command: input.command || undefined,
    model: input.model || undefined,
    shareSkills: true,
    shareMcp: true,
    createdAt: Date.now(),
  };
  st.accounts.push(acc);
  saveState();
  return acc;
}

/* ---------- environment for a spawned CLI ---------- */

const STRIP = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CODEX_THREAD_ID', 'ELECTRON_RUN_AS_NODE'];
const STRIP_PREFIX = ['CLAUDE_CODE_SESSION', 'CODEX_SANDBOX', 'ELECTRON_', 'VITE_DEV'];

export function buildEnv(a: Account | null): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const K = k.toUpperCase();
    if (STRIP.includes(K) || STRIP_PREFIX.some((p) => K.startsWith(p))) continue;
    env[k] = v;
  }
  Object.assign(env, readHubEnv());
  Object.assign(env, secretsFor(a, 'global'));
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.FORCE_COLOR = '3';
  if (!a) return env;
  env.EUPHORIA_ACCOUNT = a.name;
  switch (a.agent) {
    case 'claude':
      if (!a.isDefault && a.configDir) env.CLAUDE_CONFIG_DIR = a.configDir;
      break;
    case 'codex':
      if (a.configDir) env.CODEX_HOME = a.configDir;
      break;
    case 'grok': {
      const key = getSecret(`key:${a.id}`);
      if (key) {
        env.XAI_API_KEY = key;
        env.GROK_API_KEY = key;
      }
      if (a.model) env.GROK_MODEL = a.model;
      break;
    }
    case 'openrouter': {
      if (a.configDir) env.CLAUDE_CONFIG_DIR = a.configDir;
      const key = getSecret(`key:${a.id}`);
      if (key) {
        env.OPENROUTER_API_KEY = key;
        env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api';
        env.ANTHROPIC_AUTH_TOKEN = key;
        env.ANTHROPIC_API_KEY = '';
      }
      if (a.model) env.ANTHROPIC_MODEL = a.model;
      break;
    }
  }
  if (a.env) Object.assign(env, a.env);
  Object.assign(env, secretsFor(a, 'account'));
  return env;
}

export function commandFor(a: Account | null) {
  if (!a) return '';
  return (a.command || AGENTS[a.agent].command).trim();
}

const whereCache = new Map<string, { ok: boolean; at: number }>();
export function commandExists(cmdline: string) {
  const exe = cmdline.trim().split(/\s+/)[0];
  if (!exe) return true;
  const hit = whereCache.get(exe);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  let ok = false;
  try {
    if (path.isAbsolute(exe)) ok = fs.existsSync(exe);
    else {
      execFileSync('where.exe', [exe], { stdio: 'ignore', windowsHide: true, timeout: 4000 });
      ok = true;
    }
  } catch {
    ok = false;
  }
  whereCache.set(exe, { ok, at: Date.now() });
  return ok;
}

/* ---------- identity ---------- */

export function identity(a: Account): { signedIn: boolean; email?: string; configExists: boolean; hasKey?: boolean } {
  const configExists = a.configDir ? fs.existsSync(a.configDir) : true;
  if (a.agent === 'claude') {
    const cj = readJson<any>(claudeJsonPath(a), {});
    const creds = fs.existsSync(path.join(a.configDir!, '.credentials.json'));
    const email = cj?.oauthAccount?.emailAddress as string | undefined;
    return { signedIn: creds || !!email, email, configExists };
  }
  if (a.agent === 'codex') {
    return { signedIn: fs.existsSync(path.join(a.configDir!, 'auth.json')), configExists };
  }
  const hasKey = !!getSecret(`key:${a.id}`);
  return { signedIn: hasKey, hasKey, configExists };
}

/* ---------- ~/.euphoria/accounts/<agent>/<name> ---------- */

function folderName(agent: AgentKind, name: string) {
  return slugify(name).replace(new RegExp(`^${agent}-`), '') || 'main';
}

/** A free folder for an account: ~/.euphoria/accounts/<agent>/<name>[-2]. */
export function plannedDir(agent: AgentKind, name: string, exceptId?: string) {
  const base = path.join(ACCOUNTS, agent, folderName(agent, name));
  const taken = (p: string) =>
    fs.existsSync(p) || getState().accounts.some((a) => a.id !== exceptId && a.configDir?.toLowerCase() === p.toLowerCase());
  let candidate = base;
  for (let i = 2; taken(candidate); i++) candidate = `${base}-${i}`;
  return candidate;
}

export function isOrganized(a: Account) {
  if (!a.configDir) return true;
  const rel = path.relative(ACCOUNTS, a.configDir);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export interface OrganizeItem {
  id: string;
  name: string;
  agent: AgentKind;
  from: string;
  to: string;
  /** why it can't be moved, if it can't */
  blocked?: string;
}

export function organizePlan(): OrganizeItem[] {
  return getState()
    .accounts.filter((a) => a.configDir && !isOrganized(a))
    .map((a) => ({
      id: a.id,
      name: a.name,
      agent: a.agent,
      from: a.configDir!,
      to: plannedDir(a.agent, a.name, a.id),
      blocked:
        a.agent === 'claude' && a.isDefault
          ? 'The default ~/.claude stays put: plain `claude` outside Euphoria and ~/.claude.json depend on it.'
          : !fs.existsSync(a.configDir!)
            ? 'Its folder is missing.'
            : undefined,
    }));
}

/** Rewrite absolute paths inside Claude's plugin registry so they point at the new folder. */
function rewritePluginPaths(a: Account, from: string, to: string) {
  for (const f of ['installed_plugins.json', 'known_marketplaces.json']) {
    const file = path.join(to, 'plugins', f);
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const esc = (p: string) => JSON.stringify(p).slice(1, -1);
    const re = new RegExp(esc(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const next = raw.replace(re, esc(to));
    if (next !== raw) {
      backupFile(file, `organize/${a.name.replace(/[^\w.-]+/g, '_')}`);
      fs.writeFileSync(file, next);
    }
  }
}

/**
 * Move one account's folder into ~/.euphoria/accounts/<agent>/<name> and leave a junction at the old path,
 * so anything outside Euphoria that still uses the old path keeps working. Nothing is copied or deleted:
 * it's a rename on the same drive, undone if the junction can't be made.
 */
export function moveAccount(id: string, busy: (accountId: string) => boolean): string {
  const st = getState();
  const a = st.accounts.find((x) => x.id === id);
  if (!a || !a.configDir) throw new Error('Account not found.');
  const plan = organizePlan().find((p) => p.id === id);
  if (!plan) return a.configDir;
  if (plan.blocked) throw new Error(plan.blocked);
  if (busy(id)) throw new Error(`Close ${a.name}'s terminals first.`);
  const from = a.configDir;
  if (fs.lstatSync(from).isSymbolicLink()) throw new Error(`${from} is already a link; Euphoria only moves real folders.`);
  const to = plan.to;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    // indexers and antivirus can hold a folder for a moment: retry a few times before giving up
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(from, to);
        break;
      } catch (e: any) {
        if (i >= 4 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
    }
  } catch (e: any) {
    if (e.code === 'EXDEV') throw new Error('Euphoria\'s folder is on another drive; move it there by hand.');
    if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES')
      throw new Error(`${path.basename(from)} is in use. Close every ${AGENTS[a.agent].label} window using it (also outside Euphoria) and try again.`);
    throw e;
  }
  try {
    fs.symlinkSync(to, from, 'junction');
  } catch (e: any) {
    fs.renameSync(to, from);
    throw new Error(`Couldn't leave a link at the old path, so nothing was moved (${e.message}).`);
  }
  try {
    if (isClaudeLike(a)) rewritePluginPaths(a, from, to);
  } catch {}
  a.configDir = to;
  a.legacyDir = from;
  saveState();
  return to;
}
