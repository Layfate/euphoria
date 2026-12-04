import type {
  Account, AccountStatus, ActivityEvent, AgentKind, EuphoriaState, HubMcp, HubSkill, LibCollection, LibItem, Library,
  EnvVar, EnvVarInput, LooseMcp, LooseSkill, PluginRow, Settings, SyncReport, TabState, WfSession, WfSessionSummary,
} from '../shared/types';

declare global {
  interface Window {
    eu: {
      invoke: (channel: string, ...args: unknown[]) => Promise<any>;
      send: (channel: string, ...args: unknown[]) => void;
      on: (channel: string, cb: (...args: any[]) => void) => () => void;
      pathForFile: (f: File) => string;
    };
  }
}

const i = <T,>(ch: string, ...a: unknown[]) => window.eu.invoke(ch, ...a) as Promise<T>;

export interface Detected { agent: AgentKind; configDir: string; isDefault: boolean; suggestedName: string; email?: string }
export interface AgentDef { label: string; command: string; color: string; usesDir: boolean; usesKey: boolean }
export interface Boot {
  state: EuphoriaState; agents: Record<AgentKind, AgentDef>; palette: string[]; home: string; root: string; hub: string; accountsRoot: string; secureStorage: boolean;
}
export interface OrganizeItem { id: string; name: string; agent: AgentKind; from: string; to: string; blocked?: string }
export interface PtyInfo { tabId: string; accountId: string | null; cwd: string; startedAt: number; pid: number }

export const api = {
  boot: () => i<Boot>('state:get'),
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

  spawn: (o: { tabId: string; accountId: string | null; cwd: string; cols: number; rows: number; resume?: boolean }) => i<PtyInfo>('pty:spawn', o),
  write: (id: string, d: string) => window.eu.send('pty:write', id, d),
  resize: (id: string, c: number, r: number) => window.eu.send('pty:resize', id, c, r),
  kill: (id: string) => i('pty:kill', id),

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
  plugins: () => i<PluginRow[]>('hub:plugins'),
  sharePlugin: (key: string, targets?: string[]) => i<SyncReport>('hub:sharePlugin', key, targets),
  pluginEnabled: (key: string, acc: string, on: boolean) => i('hub:pluginEnabled', key, acc, on),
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

export const on = (ch: string, cb: (...a: any[]) => void) => window.eu.on(ch, cb);
export const assetUrl = (file: string) => `eu-asset://lib/${encodeURIComponent(file)}`;
