import fs from 'node:fs';
import path from 'node:path';
import type { Account, HubMcp, HubSkill, LooseMcp, LooseSkill, PluginRow, SyncReport } from '../shared/types';
import { claudeJsonPath, codexConfigPath, isClaudeLike, skillsDir } from './accounts';
import { BACKUPS, HUB_ENV, HUB_MCP, HUB_SKILLS, backupDir, backupFile, getState, readJson, saveState, writeJsonAtomic, writeTextAtomic } from './store';
import { claudeToCodex, readMcpServers, renderBlock, replaceBlock, userMcpNames } from './toml';

/* ---------- fs helpers ---------- */

function lstat(p: string) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

export function isLink(p: string) {
  return !!lstat(p)?.isSymbolicLink();
}

function norm(p: string) {
  return path.resolve(p.replace(/^\\\\\?\\/, '')).toLowerCase();
}

export function linkTarget(p: string): string | null {
  try {
    return path.resolve(fs.readlinkSync(p).replace(/^\\\\\?\\/, ''));
  } catch {
    return null;
  }
}

function pointsInto(p: string, dir: string) {
  const t = linkTarget(p);
  if (!t) return false;
  const nt = norm(t);
  const nd = norm(dir);
  return nt === nd || nt.startsWith(nd + path.sep);
}

function makeJunction(target: string, link: string) {
  fs.symlinkSync(target, link, 'junction');
}

function removeLink(p: string) {
  // Removes only the link itself (never the target's contents).
  fs.unlinkSync(p);
}

const IGNORED_SKILL_DIRS = new Set(['synced', 'node_modules']);
function isSkillFolderName(n: string) {
  return !n.startsWith('.') && !IGNORED_SKILL_DIRS.has(n.toLowerCase());
}

function readSkillMd(dir: string): string | null {
  for (const f of ['SKILL.md', 'skill.md', 'Skill.md']) {
    try {
      return fs.readFileSync(path.join(dir, f), 'utf8');
    } catch {}
  }
  return null;
}

export function frontmatter(md: string | null): { name?: string; description?: string } {
  if (!md) return {};
  const m = md.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v === '|' || v === '>' || v === '>-' || v === '|-') {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) block.push(lines[++i].trim());
      v = block.join(' ');
    }
    out[kv[1]] = v.replace(/^["']|["']$/g, '');
  }
  return out;
}

function skillAccounts(): Account[] {
  return getState().accounts.filter((a) => skillsDir(a) && (isClaudeLike(a) || a.agent === 'codex'));
}

/* ---------- skills ---------- */

function hubSkillNames(): string[] {
  try {
    return fs
      .readdirSync(HUB_SKILLS, { withFileTypes: true })
      .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && isSkillFolderName(d.name))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function skillWanted(name: string, a: Account) {
  const meta = getState().skillMeta[name] ?? {};
  return a.shareSkills && !meta.disabled && !(meta.excluded ?? []).includes(a.id);
}

export function listHubSkills(): HubSkill[] {
  const st = getState();
  const accs = skillAccounts();
  return hubSkillNames().map((name) => {
    const dir = path.join(HUB_SKILLS, name);
    const fm = frontmatter(readSkillMd(dir));
    const links: HubSkill['links'] = {};
    for (const a of accs) {
      const p = path.join(skillsDir(a)!, name);
      const s = lstat(p);
      if (!skillWanted(name, a)) links[a.id] = s?.isSymbolicLink() && pointsInto(p, HUB_SKILLS) ? 'linked' : 'off';
      else if (!s) links[a.id] = 'missing';
      else if (s.isSymbolicLink() && norm(linkTarget(p) ?? '') === norm(dir)) links[a.id] = 'linked';
      else links[a.id] = 'own';
    }
    return {
      name,
      title: fm.name || name,
      description: fm.description || '',
      path: dir,
      meta: st.skillMeta[name] ?? {},
      links,
    };
  });
}

export function looseSkills(): LooseSkill[] {
  const hub = new Set(hubSkillNames());
  const out: LooseSkill[] = [];
  for (const a of skillAccounts()) {
    const dir = skillsDir(a)!;
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (!e.isDirectory() || e.isSymbolicLink() || !isSkillFolderName(e.name)) continue;
      const p = path.join(dir, e.name);
      if (isLink(p)) continue;
      const md = readSkillMd(p);
      if (md === null) continue;
      const inHub = hub.has(e.name);
      const same = inHub && readSkillMd(path.join(HUB_SKILLS, e.name)) === md;
      out.push({ accountId: a.id, name: e.name, path: p, inHub, same });
    }
  }
  return out;
}

/** Move real skill folders into the hub (backing them up) and leave links behind. */
export function collectSkills(items: { accountId: string; name: string }[]): SyncReport {
  const rep: SyncReport = { linked: 0, unlinked: 0, mcpWritten: 0, conflicts: [], errors: [] };
  const st = getState();
  for (const it of items) {
    const a = st.accounts.find((x) => x.id === it.accountId);
    if (!a || !skillsDir(a)) continue;
    const src = path.join(skillsDir(a)!, it.name);
    const dst = path.join(HUB_SKILLS, it.name);
    try {
      if (isLink(src) || !fs.existsSync(src)) continue;
      if (fs.existsSync(dst)) {
        if (readSkillMd(dst) !== readSkillMd(src)) {
          rep.conflicts.push(`${it.name}: a different version is already in the Hub (kept ${a.name}'s copy where it is)`);
          continue;
        }
      } else {
        fs.cpSync(src, dst, { recursive: true, errorOnExist: false, verbatimSymlinks: true });
      }
      const bdir = backupDir(path.join('skills', a.name.replace(/[^\w.-]+/g, '_')));
      const bdest = path.join(bdir, it.name);
      try {
        fs.renameSync(src, bdest);
      } catch {
        fs.cpSync(src, bdest, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(src, { recursive: true, force: true });
      }
      if (skillWanted(it.name, a)) {
        makeJunction(dst, src);
        rep.linked++;
      }
    } catch (e: any) {
      rep.errors.push(`${it.name} (${a.name}): ${e.message}`);
    }
  }
  return rep;
}

export function syncSkills(rep: SyncReport) {
  const names = hubSkillNames();
  for (const a of skillAccounts()) {
    const dir = skillsDir(a)!;
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e: any) {
      rep.errors.push(`${a.name}: ${e.message}`);
      continue;
    }
    // 1. drop our own links that are stale or no longer wanted
    let ents: string[] = [];
    try {
      ents = fs.readdirSync(dir);
    } catch {}
    for (const n of ents) {
      const p = path.join(dir, n);
      if (!isLink(p) || !pointsInto(p, HUB_SKILLS)) continue;
      const target = linkTarget(p)!;
      const ok = names.includes(n) && norm(target) === norm(path.join(HUB_SKILLS, n)) && skillWanted(n, a);
      if (!ok) {
        try {
          removeLink(p);
          rep.unlinked++;
        } catch (e: any) {
          rep.errors.push(`${a.name}/${n}: ${e.message}`);
        }
      }
    }
    // 2. add links for wanted hub skills
    for (const n of names) {
      if (!skillWanted(n, a)) continue;
      const p = path.join(dir, n);
      const s = lstat(p);
      if (!s) {
        try {
          makeJunction(path.join(HUB_SKILLS, n), p);
          rep.linked++;
        } catch (e: any) {
          rep.errors.push(`${a.name}/${n}: ${e.message}`);
        }
      } else if (!(s.isSymbolicLink() && norm(linkTarget(p) ?? '') === norm(path.join(HUB_SKILLS, n)))) {
        rep.conflicts.push(`${a.name} has its own "${n}" skill. Collect it to merge.`);
      }
    }
  }
}

export function setSkillMeta(name: string, patch: Partial<import('../shared/types').SkillMeta>) {
  const st = getState();
  st.skillMeta[name] = { ...(st.skillMeta[name] ?? {}), ...patch };
  saveState();
}

export function createSkill(name: string, description: string, body: string) {
  const safe = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!safe) throw new Error('Give the skill a name.');
  const dir = path.join(HUB_SKILLS, safe);
  if (fs.existsSync(dir)) throw new Error(`A skill named "${safe}" already exists.`);
  fs.mkdirSync(dir, { recursive: true });
  const desc = description.replace(/\r?\n/g, ' ').trim();
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${safe}\ndescription: ${desc}\n---\n\n${body.trim()}\n`);
  return safe;
}

/** Delete a hub skill: links first, then move the folder into backups (never hard-deleted). */
export function removeHubSkill(name: string) {
  const dir = path.join(HUB_SKILLS, name);
  if (!fs.existsSync(dir)) return;
  for (const a of skillAccounts()) {
    const p = path.join(skillsDir(a)!, name);
    if (isLink(p) && pointsInto(p, HUB_SKILLS)) removeLink(p);
  }
  const b = backupDir('removed-skills');
  fs.renameSync(dir, path.join(b, name));
  delete getState().skillMeta[name];
  saveState();
}

/* ---------- MCP ---------- */

type McpMap = Record<string, Record<string, unknown>>;

export function readHubMcp(): McpMap {
  return readJson<{ mcpServers?: McpMap }>(HUB_MCP, {}).mcpServers ?? {};
}

export function writeHubMcp(servers: McpMap) {
  writeJsonAtomic(HUB_MCP, { mcpServers: servers });
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

function sameMcp(a: unknown, b: unknown) {
  const strip = (x: any) => {
    if (!x || typeof x !== 'object') return x;
    const c = { ...x };
    if (c.type === 'stdio') delete c.type;
    for (const k of Object.keys(c)) {
      const v = c[k];
      if (v == null || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) delete c[k];
    }
    return c;
  };
  return stable(strip(a)) === stable(strip(b));
}

function mcpAccounts(): Account[] {
  return getState().accounts.filter((a) => (isClaudeLike(a) || a.agent === 'codex') && a.configDir);
}

export function accountMcp(a: Account): McpMap {
  if (isClaudeLike(a)) return readJson<any>(claudeJsonPath(a), {})?.mcpServers ?? {};
  if (a.agent === 'codex') {
    try {
      return readMcpServers(fs.readFileSync(codexConfigPath(a), 'utf8')) as McpMap;
    } catch {
      return {};
    }
  }
  return {};
}

function mcpWanted(name: string, a: Account) {
  const meta = getState().mcpMeta[name] ?? {};
  return a.shareMcp && !meta.disabled && !(meta.excluded ?? []).includes(a.id);
}

function expected(a: Account, cfg: Record<string, unknown>) {
  return a.agent === 'codex' ? claudeToCodex(cfg as any) : cfg;
}

export function listHubMcp(): HubMcp[] {
  const st = getState();
  const hub = readHubMcp();
  const accs = mcpAccounts();
  const per = new Map(accs.map((a) => [a.id, accountMcp(a)]));
  return Object.keys(hub)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => {
      const status: HubMcp['status'] = {};
      for (const a of accs) {
        const mine = per.get(a.id)![name];
        const want = expected(a, hub[name]);
        if (!mcpWanted(name, a) || want === null) status[a.id] = 'off';
        else if (!mine) status[a.id] = 'missing';
        else if (sameMcp(mine, want)) status[a.id] = (st.managedMcp[a.id] ?? []).includes(name) ? 'synced' : 'own';
        else status[a.id] = 'conflict';
      }
      return { name, config: hub[name], meta: st.mcpMeta[name] ?? {}, status };
    });
}

export function looseMcp(): LooseMcp[] {
  const hub = readHubMcp();
  const st = getState();
  const out: LooseMcp[] = [];
  for (const a of mcpAccounts()) {
    const managed = new Set(st.managedMcp[a.id] ?? []);
    for (const [name, cfg] of Object.entries(accountMcp(a))) {
      if (managed.has(name)) continue;
      const inHub = name in hub;
      const want = inHub ? expected(a, hub[name]) : null;
      const same = inHub && want !== null && sameMcp(cfg, want);
      if (same) continue;
      out.push({ accountId: a.id, name, config: cfg, inHub, same });
    }
  }
  return out;
}

function codexToClaude(cfg: Record<string, any>): Record<string, unknown> {
  if (cfg.url) {
    const o: Record<string, unknown> = { type: 'http', url: cfg.url };
    if (cfg.http_headers) o.headers = cfg.http_headers;
    return o;
  }
  const o: Record<string, unknown> = { type: 'stdio', command: cfg.command };
  if (cfg.args) o.args = cfg.args;
  if (cfg.env) o.env = cfg.env;
  return o;
}

export function collectMcp(items: { accountId: string; name: string }[]): SyncReport {
  const rep: SyncReport = { linked: 0, unlinked: 0, mcpWritten: 0, conflicts: [], errors: [] };
  const hub = readHubMcp();
  const st = getState();
  for (const it of items) {
    const a = st.accounts.find((x) => x.id === it.accountId);
    if (!a) continue;
    const cfg = accountMcp(a)[it.name];
    if (!cfg) continue;
    const asClaude = a.agent === 'codex' ? codexToClaude(cfg as any) : cfg;
    if (hub[it.name] && !sameMcp(hub[it.name], asClaude)) {
      rep.conflicts.push(`${it.name}: the Hub already has a different "${it.name}" (kept the Hub one)`);
      continue;
    }
    hub[it.name] = asClaude;
    rep.mcpWritten++;
    // the account's own entry now matches the hub: hand it over to Euphoria
    if (sameMcp(expected(a, asClaude), cfg)) {
      const m = new Set(st.managedMcp[a.id] ?? []);
      if (isClaudeLike(a)) m.add(it.name); // Codex entries outside our block stay user-owned
      st.managedMcp[a.id] = [...m];
    }
  }
  writeHubMcp(hub);
  saveState();
  return rep;
}

export function syncMcp(rep: SyncReport) {
  const st = getState();
  const hub = readHubMcp();
  for (const a of mcpAccounts()) {
    const desired = Object.keys(hub).filter((n) => mcpWanted(n, a));
    try {
      if (isClaudeLike(a)) {
        const file = claudeJsonPath(a);
        if (!fs.existsSync(file) && !desired.length) continue;
        const json = readJson<any>(file, {});
        const servers: McpMap = { ...(json.mcpServers ?? {}) };
        const managed = new Set(st.managedMcp[a.id] ?? []);
        let changed = false;
        for (const n of [...managed]) {
          if (!desired.includes(n)) {
            if (n in servers) {
              delete servers[n];
              changed = true;
            }
            managed.delete(n);
          }
        }
        for (const n of desired) {
          const cur = servers[n];
          if (cur && !managed.has(n) && !sameMcp(cur, hub[n])) {
            rep.conflicts.push(`${a.name} has its own "${n}" MCP server with different settings (left as is)`);
            continue;
          }
          if (!cur || !sameMcp(cur, hub[n])) {
            servers[n] = hub[n];
            changed = true;
          }
          managed.add(n);
        }
        st.managedMcp[a.id] = [...managed];
        if (changed) {
          backupFile(file, `mcp/${a.name.replace(/[^\w.-]+/g, '_')}`);
          // re-read right before writing to minimise the race with a running CLI
          const fresh = readJson<any>(file, {});
          fresh.mcpServers = servers;
          writeJsonAtomic(file, fresh);
          rep.mcpWritten++;
        }
      } else if (a.agent === 'codex') {
        const file = codexConfigPath(a);
        const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        const userOwned = userMcpNames(text);
        const block: McpMap = {};
        const managed: string[] = [];
        for (const n of desired) {
          const c = claudeToCodex(hub[n] as any);
          if (!c) continue;
          if (userOwned.has(n)) {
            const mine = readMcpServers(text, { skipManaged: true })[n];
            if (!sameMcp(mine, c)) rep.conflicts.push(`${a.name} (Codex) has its own "${n}" MCP server (left as is)`);
            continue;
          }
          block[n] = c;
          managed.push(n);
        }
        const next = replaceBlock(text, renderBlock(block));
        st.managedMcp[a.id] = managed;
        if (next !== text) {
          backupFile(file, `mcp/${a.name.replace(/[^\w.-]+/g, '_')}`);
          writeTextAtomic(file, next);
          rep.mcpWritten++;
        }
      }
    } catch (e: any) {
      rep.errors.push(`${a.name}: ${e.message}`);
    }
  }
  saveState();
}

export function setMcpMeta(name: string, patch: Partial<import('../shared/types').McpMeta>) {
  const st = getState();
  st.mcpMeta[name] = { ...(st.mcpMeta[name] ?? {}), ...patch };
  saveState();
}

export function putHubMcp(name: string, config: Record<string, unknown>, oldName?: string) {
  const hub = readHubMcp();
  if (oldName && oldName !== name) delete hub[oldName];
  hub[name] = config;
  writeHubMcp(hub);
}

export function deleteHubMcp(name: string) {
  const hub = readHubMcp();
  delete hub[name];
  writeHubMcp(hub);
}

/* ---------- plugins (Claude) ---------- */

function pluginFiles(a: Account) {
  const p = path.join(a.configDir!, 'plugins');
  return {
    installed: path.join(p, 'installed_plugins.json'),
    markets: path.join(p, 'known_marketplaces.json'),
    settings: path.join(a.configDir!, 'settings.json'),
  };
}

export function listPlugins(): PluginRow[] {
  const accs = getState().accounts.filter((a) => isClaudeLike(a) && a.configDir);
  const rows = new Map<string, PluginRow>();
  for (const a of accs) {
    const f = pluginFiles(a);
    const inst = readJson<any>(f.installed, {})?.plugins ?? {};
    const enabled = readJson<any>(f.settings, {})?.enabledPlugins ?? {};
    for (const key of new Set([...Object.keys(inst), ...Object.keys(enabled)])) {
      const [name, marketplace = ''] = key.split('@');
      const row = rows.get(key) ?? { key, name, marketplace, accounts: {} };
      const entry = Array.isArray(inst[key]) ? inst[key][0] : undefined;
      if (entry?.version && !row.version) row.version = entry.version;
      row.accounts[a.id] = inst[key] ? (enabled[key] ? 'enabled' : 'installed') : 'none';
      rows.set(key, row);
    }
  }
  for (const r of rows.values()) for (const a of accs) r.accounts[a.id] ??= 'none';
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Install a plugin into other accounts by pointing them at the same installed copy. */
export function sharePlugin(key: string, targetIds?: string[]): SyncReport {
  const rep: SyncReport = { linked: 0, unlinked: 0, mcpWritten: 0, conflicts: [], errors: [] };
  const accs = getState().accounts.filter((a) => isClaudeLike(a) && a.configDir);
  const source = accs.find((a) => readJson<any>(pluginFiles(a).installed, {})?.plugins?.[key]);
  if (!source) {
    rep.errors.push(`No account has ${key} installed.`);
    return rep;
  }
  const sf = pluginFiles(source);
  const entry = readJson<any>(sf.installed, {}).plugins[key];
  const mkName = key.split('@')[1];
  const market = readJson<any>(sf.markets, {})?.[mkName];
  const sourceExtra = readJson<any>(sf.settings, {})?.extraKnownMarketplaces?.[mkName];
  for (const a of accs) {
    if (a.id === source.id || (targetIds && !targetIds.includes(a.id))) continue;
    const f = pluginFiles(a);
    try {
      fs.mkdirSync(path.dirname(f.installed), { recursive: true });
      const label = `plugins/${a.name.replace(/[^\w.-]+/g, '_')}`;
      const inst = readJson<any>(f.installed, { version: 2, plugins: {} });
      inst.plugins ??= {};
      if (!inst.plugins[key]) {
        backupFile(f.installed, label);
        inst.plugins[key] = entry;
        writeJsonAtomic(f.installed, inst);
      }
      if (market && mkName) {
        const mk = readJson<any>(f.markets, {});
        if (!mk[mkName]) {
          backupFile(f.markets, label);
          mk[mkName] = market;
          writeJsonAtomic(f.markets, mk);
        }
      }
      const settings = readJson<any>(f.settings, {});
      if (settings.enabledPlugins?.[key] !== true || (sourceExtra && !settings.extraKnownMarketplaces?.[mkName])) {
        backupFile(f.settings, label);
        settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [key]: true };
        if (sourceExtra) settings.extraKnownMarketplaces = { ...(settings.extraKnownMarketplaces ?? {}), [mkName]: sourceExtra };
        writeJsonAtomic(f.settings, settings);
      }
      rep.linked++;
    } catch (e: any) {
      rep.errors.push(`${a.name}: ${e.message}`);
    }
  }
  return rep;
}

export function setPluginEnabled(key: string, accountId: string, on: boolean) {
  const a = getState().accounts.find((x) => x.id === accountId);
  if (!a || !a.configDir) return;
  const f = pluginFiles(a);
  const settings = readJson<any>(f.settings, {});
  backupFile(f.settings, `plugins/${a.name.replace(/[^\w.-]+/g, '_')}`);
  settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [key]: on };
  writeJsonAtomic(f.settings, settings);
}

/* ---------- env ---------- */

export function readEnvText() {
  try {
    return fs.readFileSync(HUB_ENV, 'utf8');
  } catch {
    return '';
  }
}

export function writeEnvText(text: string) {
  backupFile(HUB_ENV, 'env');
  writeTextAtomic(HUB_ENV, text);
}

/* ---------- everything ---------- */

export function syncAll(): SyncReport {
  const rep: SyncReport = { linked: 0, unlinked: 0, mcpWritten: 0, conflicts: [], errors: [] };
  syncSkills(rep);
  syncMcp(rep);
  return rep;
}

export const BACKUPS_DIR = BACKUPS;
