/*
 * Env & Secrets.
 *
 *   plain + Global   -> ~/.euphoria/hub/.env          (the Raw editor edits this file)
 *   plain + account  -> account.env in euphoria.json
 *   secret (any)     -> secrets.bin (Windows DPAPI), key "env:<scope>:<NAME>"; only the names are in euphoria.json
 *
 * Secret values never go to the renderer unless one is revealed on purpose.
 */
import fs from 'node:fs';
import type { Account, EnvVar, EnvVarInput } from '../shared/types';
import { HUB_ENV, getSecret, getState, parseEnv, saveState, setSecret, writeTextAtomic } from './store';

export const GLOBAL = 'global';
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const SECRETISH = /(KEY|TOKEN|SECRET|PASSW|PWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|_PAT$|^PAT_)/i;

export function looksSecret(key: string) {
  return SECRETISH.test(key);
}

const secretId = (scope: string, key: string) => `env:${scope}:${key}`;

function readText() {
  try {
    return fs.readFileSync(HUB_ENV, 'utf8');
  } catch {
    return '';
  }
}

function quote(v: string) {
  if (v === '' || /^[^\s#"'\\]+$/.test(v)) return v;
  return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"';
}

/** Set (or with null, remove) one KEY in .env text, keeping comments, order and other lines. */
export function setEnvLine(text: string, key: string, value: string | null): string {
  const lines = text.split(/\r?\n/);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const re = new RegExp(`^\\s*(?:export\\s+)?${key.replace(/[.]/g, '\\.')}\\s*=`);
  const out: string[] = [];
  let done = false;
  for (const l of lines) {
    if (re.test(l)) {
      if (value !== null && !done) out.push(`${key}=${quote(value)}`);
      done = true;
      continue;
    }
    out.push(l);
  }
  if (!done && value !== null) {
    while (out.length && out[out.length - 1] === '') out.pop();
    out.push(`${key}=${quote(value)}`, '');
  }
  return out.join(eol);
}

function writeGlobalPlain(key: string, value: string | null) {
  writeTextAtomic(HUB_ENV, setEnvLine(readText(), key, value));
}

function accountById(id: string): Account {
  const a = getState().accounts.find((x) => x.id === id);
  if (!a) throw new Error('That account no longer exists.');
  return a;
}

function scopeExists(scope: string) {
  return scope === GLOBAL || getState().accounts.some((a) => a.id === scope);
}

/* ---------- read ---------- */

export function listVars(): EnvVar[] {
  const st = getState();
  const out: EnvVar[] = [];
  for (const [key, value] of Object.entries(parseEnv(readText()))) out.push({ key, scope: GLOBAL, secret: false, value, length: value.length });
  for (const a of st.accounts) for (const [key, value] of Object.entries(a.env ?? {})) out.push({ key, scope: a.id, secret: false, value, length: value.length });
  for (const s of st.secretVars) {
    if (!scopeExists(s.scope)) continue;
    const v = getSecret(secretId(s.scope, s.key));
    out.push({ key: s.key, scope: s.scope, secret: true, length: v?.length ?? 0, updatedAt: s.updatedAt, missing: v === undefined });
  }
  return out;
}

export function revealVar(key: string, scope: string, secret: boolean): string {
  if (secret) return getSecret(secretId(scope, key)) ?? '';
  if (scope === GLOBAL) return parseEnv(readText())[key] ?? '';
  return accountById(scope).env?.[key] ?? '';
}

/* ---------- write ---------- */

function removeVar(key: string, scope: string, secret: boolean) {
  const st = getState();
  if (secret) {
    setSecret(secretId(scope, key), null);
    st.secretVars = st.secretVars.filter((s) => !(s.key === key && s.scope === scope));
  } else if (scope === GLOBAL) {
    writeGlobalPlain(key, null);
  } else {
    const a = accountById(scope);
    if (a.env) {
      delete a.env[key];
      if (!Object.keys(a.env).length) delete a.env;
    }
  }
}

function writeVar(key: string, scope: string, secret: boolean, value: string) {
  const st = getState();
  if (secret) {
    setSecret(secretId(scope, key), value);
    if (getSecret(secretId(scope, key)) !== value) throw new Error('Secure storage did not keep the value.');
    st.secretVars = [...st.secretVars.filter((s) => !(s.key === key && s.scope === scope)), { key, scope, updatedAt: Date.now() }];
  } else if (scope === GLOBAL) {
    writeGlobalPlain(key, value);
  } else {
    const a = accountById(scope);
    a.env = { ...(a.env ?? {}), [key]: value };
  }
}

export function putVar(input: EnvVarInput) {
  const key = input.key.trim();
  if (!KEY_RE.test(key)) throw new Error('Names use letters, digits and _ and cannot start with a digit.');
  if (!scopeExists(input.scope)) throw new Error('Pick a scope.');
  const old = input.old;
  const value = input.value ?? (old ? revealVar(old.key, old.scope, old.secret) : undefined);
  if (value === undefined) throw new Error('Give the variable a value.');
  const moving = old && (old.key !== key || old.scope !== input.scope || old.secret !== input.secret);
  if (!old || moving) {
    const clash = listVars().find((v) => v.key === key && v.scope === input.scope && !(old && v.key === old.key && v.scope === old.scope && v.secret === old.secret));
    if (clash) throw new Error(`${key} already exists in that scope.`);
  }
  // write the new copy first, then drop the old one, so a failure never loses the value
  writeVar(key, input.scope, input.secret, value);
  if (old && moving) removeVar(old.key, old.scope, old.secret);
  invalidate();
  saveState();
}

export function deleteVar(key: string, scope: string, secret: boolean) {
  removeVar(key, scope, secret);
  invalidate();
  saveState();
}

/** Global plain values whose names look like secrets: offered for a move into secure storage. */
export function plaintextSecrets(): string[] {
  return Object.entries(parseEnv(readText()))
    .filter(([k, v]) => v && looksSecret(k))
    .map(([k]) => k);
}

export function moveToSecure(keys: string[]) {
  const plain = parseEnv(readText());
  let n = 0;
  for (const k of keys) {
    if (!(k in plain)) continue;
    if (getState().secretVars.some((s) => s.key === k && s.scope === GLOBAL)) throw new Error(`${k} is already a secret.`);
    writeVar(k, GLOBAL, true, plain[k]); // verified read-back inside
    writeGlobalPlain(k, null);
    n++;
  }
  invalidate();
  saveState();
  return n;
}

/* ---------- import / export ---------- */

export function importText(text: string, scope: string, secretMode: 'auto' | 'all' | 'none') {
  if (!scopeExists(scope)) throw new Error('Pick a scope.');
  const vars = parseEnv(text);
  let added = 0;
  let updated = 0;
  for (const [key, value] of Object.entries(vars)) {
    const secret = secretMode === 'all' ? true : secretMode === 'none' ? false : looksSecret(key);
    const existing = listVars().find((v) => v.key === key && v.scope === scope);
    if (existing && existing.secret !== secret) removeVar(key, scope, existing.secret);
    writeVar(key, scope, secret, value);
    existing ? updated++ : added++;
  }
  invalidate();
  saveState();
  return { added, updated };
}

export function exportText(scope: string, includeSecrets: boolean) {
  const label = scope === GLOBAL ? 'Global' : accountById(scope).name;
  const lines = [`# Exported from Euphoria (${label}) ${new Date().toISOString()}`];
  for (const v of listVars().filter((x) => x.scope === scope)) {
    if (v.secret && !includeSecrets) lines.push(`# ${v.key}=  (secret, not exported)`);
    else lines.push(`${v.key}=${quote(v.secret ? revealVar(v.key, v.scope, true) : v.value ?? '')}`);
  }
  return lines.join('\n') + '\n';
}

/* ---------- injection & redaction ---------- */

/**
 * Secrets a spawned process gets. 'global': the Global ones (agents always, plain shells only if allowed);
 * 'account': the account's own, applied last so they win over everything else.
 */
export function secretsFor(a: Account | null, which: 'global' | 'account'): Record<string, string> {
  const st = getState();
  const out: Record<string, string> = {};
  for (const s of st.secretVars) {
    const take = which === 'global' ? s.scope === GLOBAL && (!!a || st.settings.envShellSecrets) : !!a && s.scope === a.id;
    if (take) {
      const v = getSecret(secretId(s.scope, s.key));
      if (v !== undefined) out[s.key] = v;
    }
  }
  return out;
}

let cache: { name: string; value: string }[] | null = null;
function invalidate() {
  cache = null;
}

function secretValues() {
  if (!cache) {
    cache = [];
    for (const s of getState().secretVars) {
      const v = getSecret(secretId(s.scope, s.key));
      if (v && v.length >= 6) cache.push({ name: s.key, value: v });
    }
    cache.sort((a, b) => b.value.length - a.value.length);
  }
  return cache;
}

/** Replace every stored secret value in text with [secret NAME]. */
export function redact(text: string): string;
export function redact(text: string | undefined): string | undefined;
export function redact(text: string | undefined) {
  if (!text || !getState().settings.envRedact) return text;
  let out = text;
  for (const { name, value } of secretValues()) if (out.includes(value)) out = out.split(value).join(`[secret ${name}]`);
  return out;
}
