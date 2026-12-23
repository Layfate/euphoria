import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  Account, AccountStatus, AccountUsage, ActivityEvent, AgentKind, EuphoriaState, HubMcp, HubSkill, LibCollection, LibItem, Library,
  EnvVar, EnvVarInput, LooseMcp, LooseSkill, PastSession, PluginRow, Settings, SyncReport, TabState, WfSession, WfSessionSummary,
} from '../shared/types';

/* Events raised on this side (terminal output arrives on a per-terminal channel). */
const local = new Map<string, Set<(...a: any[]) => void>>();
const fire = (ch: string, ...args: unknown[]) => local.get(ch)?.forEach((f) => f(...args));

const asError = (e: unknown) => (e instanceof Error ? e : new Error(typeof e === 'string' ? e : (e as any)?.message ?? String(e)));
const call = <T,>(cmd: string, args: Record<string, unknown>) => invoke<T>(cmd, args).catch((e) => Promise.reject(asError(e)));
/** One request to the Rust back end; `undefined` arguments travel as null. */
const i = <T,>(ch: string, ...a: unknown[]) => call<T>('ipc', { channel: ch, args: a.map((x) => (x === undefined ? null : x)) });

export interface Detected { agent: AgentKind; configDir: string; isDefault: boolean; suggestedName: string; email?: string }
export interface AgentDef { label: string; command: string; color: string; usesDir: boolean; usesKey: boolean }
export interface Boot {
  state: EuphoriaState; agents: Record<AgentKind, AgentDef>; palette: string[]; home: string; root: string; hub: string; accountsRoot: string; secureStorage: boolean;
}
export interface OrganizeItem { id: string; name: string; agent: AgentKind; from: string; to: string; blocked?: string }
export interface PtyInfo { tabId: string; accountId: string | null; cwd: string; startedAt: number; pid: number }

export interface PluginPreview {
  marketplace: string; source: string; gitRef: string | null;
  plugins: { key: string; name: string; description: string; shared: boolean }[];
}

/** An agent terminal that closing would interrupt; `known` is false when there's no session log to tell from. */
export interface BusyTab { tabId: string; known: boolean }

export const api = {
  boot: () => i<Boot>('state:get'),
  ready: () => i('app:ready'),
  setSettings: (p: Partial<Settings>) => i<Settings>('settings:set', p),
  titlebar: (color: string, symbolColor: string) => i('window:titlebar', { color, symbolColor }),

  detect: () => i<Detected[]>('accounts:detect'),
  importAccounts: (l: { agent: AgentKind; configDir: string; isDefault: boolean; name: string }[]) => i<Account[]>('accounts:import', l),
  skipImport: () => i('accounts:skipImport'),
  addAccount: (a: { name: string; agent: AgentKind; color?: string; command?: string; model?: string; apiKey?: string; configDir?: string }) => i<Account>('accounts:add', a),
  updateAccount: (id: string, p: Partial<Account>) => i<Account>('accounts:update', id, p),
  reorderAccounts: (ids: string[]) => i('accounts:reorder', ids),
  removeAccount: (id: string) => i('accounts:remove', id),
  statuses: () => i<AccountStatus[]>('accounts:status'),
  setKey: (id: string, key: string) => i('accounts:setKey', id, key),
  organizePlan: () => i<{ root: string; items: OrganizeItem[] }>('accounts:organizePlan'),
  organize: (ids: string[]) => i<{ id: string; ok: boolean; to?: string; error?: string }[]>('accounts:organize', ids),

  saveTabs: (tabs: TabState[], active?: string) => i('tabs:save', tabs, active),
  addRecent: (dir: string) => i<string[]>('recent:add', dir),

  spawn: (o: { tabId: string; accountId: string | null; cwd: string; cols: number; rows: number; resume?: boolean; session?: string }) => {
    const ch = new Channel<ArrayBuffer | { exit: number }>();
    ch.onmessage = (m) => {
      if (m instanceof ArrayBuffer) fire('pty:data', o.tabId, new Uint8Array(m));
      else if (m && typeof m === 'object' && 'exit' in m) fire('pty:exit', o.tabId, m.exit);
    };
    return call<PtyInfo>('pty_spawn', { opts: o, onData: ch });
  },
  write: (id: string, d: string) => void invoke('pty_write', { id, data: d }).catch(() => {}),
  resize: (id: string, c: number, r: number) => void invoke('pty_resize', { id, cols: c, rows: r }).catch(() => {}),
  kill: (id: string) => i('pty:kill', id),
  busyTabs: (id?: string) => i<BusyTab[]>('pty:busy', id),
  quit: () => i('app:quit'),

  pickDir: (start?: string) => i<string | null>('dialog:pickDir', start),
  pickImages: () => i<string[]>('dialog:pickImages'),
  openExternal: (url: string) => i('shell:openExternal', url),
  openPath: (p: string) => i('shell:openPath', p),

  skills: () => i<{ hub: HubSkill[]; loose: LooseSkill[] }>('hub:skills'),
  collectSkills: (items: { accountId: string; name: string }[]) => i<SyncReport>('hub:collectSkills', items),
  sync: () => i<SyncReport>('hub:sync'),
  skillMeta: (name: string, patch: object) => i<SyncReport>('hub:skillMeta', name, patch),
  createSkill: (name: string, desc: string, body: string) => i<string>('hub:createSkill', name, desc, body),
  removeSkill: (name: string) => i('hub:removeSkill', name),
  mcp: () => i<{ hub: HubMcp[]; loose: LooseMcp[] }>('hub:mcp'),
  collectMcp: (items: { accountId: string; name: string }[]) => i<SyncReport>('hub:collectMcp', items),
  putMcp: (name: string, cfg: object, old?: string) => i<SyncReport>('hub:putMcp', name, cfg, old),
  deleteMcp: (name: string) => i<SyncReport>('hub:deleteMcp', name),
  mcpMeta: (name: string, patch: object) => i<SyncReport>('hub:mcpMeta', name, patch),
  plugins: () => i<PluginRow[]>('plugins:list'),
  previewPlugins: (source: string) => i<PluginPreview>('plugins:preview', source),
  addPlugins: (source: string, gitRef: string | null, keys: string[]) => i('plugins:add', source, gitRef, keys),
  sharePlugin: (key: string) => i('plugins:share', key),
  setPlugin: (key: string, acc: string, on: boolean) => i('plugins:set', key, acc, on),
  retryPlugin: (key: string) => i('plugins:retry', key),
  removePlugin: (key: string) => i('plugins:remove', key),
  getEnv: () => i<string>('hub:env:get'),
  setEnv: (t: string) => i<string[]>('hub:env:set', t),
  envList: () => i<{ vars: EnvVar[]; plaintextSecrets: string[]; secureStorage: boolean }>('env:list'),
  envReveal: (key: string, scope: string, secret: boolean) => i<string>('env:reveal', key, scope, secret),
  envPut: (v: EnvVarInput) => i('env:put', v),
  envDelete: (key: string, scope: string, secret: boolean) => i('env:delete', key, scope, secret),
  envMoveToSecure: (keys: string[]) => i<number>('env:moveToSecure', keys),
  envLooksSecret: (key: string) => i<boolean>('env:looksSecret', key),
  envImport: (scope: string, mode: 'auto' | 'all' | 'none') => i<{ added: number; updated: number } | null>('env:import', scope, mode),
  envExport: (scope: string, includeSecrets: boolean) => i<string | null>('env:export', scope, includeSecrets),

  wfSummaries: () => i<WfSessionSummary[]>('wf:summaries'),
  wfSession: (key: string) => i<WfSession | null>('wf:session', key),
  wfActivity: () => i<ActivityEvent[]>('wf:activity'),
  history: (query: string, account?: string) => i<{ sessions: PastSession[]; total: number; indexing: boolean }>('history:list', query, account),
  usage: () => i<{ accounts: Record<string, AccountUsage>; indexing: boolean }>('history:usage'),


  library: () => i<Library>('lib:get'),
  addCollection: (name: string, d?: string) => i<LibCollection>('lib:addCollection', name, d),
  updateCollection: (id: string, p: object) => i('lib:updateCollection', id, p),
  deleteCollection: (id: string) => i('lib:deleteCollection', id),
  addImages: (id: string, files: string[]) => i<LibItem[]>('lib:addImages', id, files),
  addImageData: (id: string, data: string, title?: string) => i<LibItem>('lib:addImageData', id, data, title),
  addItem: (id: string, item: object) => i<LibItem>('lib:addItem', id, item),
  updateItem: (id: string, itemId: string, p: object) => i('lib:updateItem', id, itemId, p),
  deleteItem: (id: string, itemId: string) => i('lib:deleteItem', id, itemId),
  moveItem: (from: string, to: string, itemId: string) => i('lib:moveItem', from, to, itemId),
  setRef: (id: string, on: boolean) => i<SyncReport>('lib:setRef', id, on),
  refPaths: (id: string) => i<string[]>('lib:refPaths', id),
};

/** Listen for a back-end or terminal event; returns the unsubscribe function. */
export function on(ch: string, cb: (...a: any[]) => void): () => void {
  if (ch.startsWith('pty:')) {
    if (!local.has(ch)) local.set(ch, new Set());
    local.get(ch)!.add(cb);
    return () => local.get(ch)?.delete(cb);
  }
  let off: (() => void) | null = null;
  let gone = false;
  listen<unknown[]>(ch, (e) => cb(...(Array.isArray(e.payload) ? e.payload : [e.payload]))).then((f) => (gone ? f() : (off = f)));
  return () => {
    gone = true;
    off?.();
  };
}

export const assetUrl = (file: string) => convertFileSrc(file, 'eu-asset');
