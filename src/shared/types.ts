export type AgentKind = 'claude' | 'codex' | 'grok' | 'openrouter';

export interface Account {
  id: string;
  name: string;
  agent: AgentKind;
  color: string;
  /** Config dir (Claude: CLAUDE_CONFIG_DIR, Codex: CODEX_HOME, OpenRouter: its own Claude config dir). */
  configDir?: string;
  /** Where the folder used to be before Euphoria moved it into ~/.euphoria/accounts (a junction is left there). */
  legacyDir?: string;
  /** The stock ~/.claude account: CLAUDE_CONFIG_DIR stays unset, settings live in ~/.claude.json. */
  isDefault?: boolean;
  /** Command line that starts the CLI (default per agent). */
  command?: string;
  /** Extra env for this account only. */
  env?: Record<string, string>;
  /** OpenRouter: model id passed as ANTHROPIC_MODEL. */
  model?: string;
  shareSkills: boolean;
  shareMcp: boolean;
  sharePlugins: boolean;
  createdAt: number;
}

export interface AccountStatus {
  id: string;
  signedIn: boolean;
  email?: string;
  hasKey?: boolean;
  configExists: boolean;
  sessionsToday: number;
  tokensToday: number;
  commandFound: boolean;
}

export interface TabState {
  id: string;
  accountId: string | null; // null = plain shell with hub env
  cwd: string;
  title: string;
}

export type ThemeId = 'dark' | 'light' | 'solarized';
export type TextureId = 'grain' | 'stochastic' | 'dither' | 'none';
export type LayoutId = 'single' | 'split' | 'grid';

export interface Settings {
  theme: ThemeId;
  texture: TextureId;
  grain: number; // 0..1
  shell: string; // e.g. powershell.exe
  restoreTabs: boolean;
  layout: LayoutId;
  fontSize: number;
  /** Env & Secrets: mask plain values too until revealed */
  envMask: boolean;
  /** Env & Secrets: hide a revealed value again after 20 s */
  envAutoHide: boolean;
  /** Replace secret values with [secret NAME] in Workflow output */
  envRedact: boolean;
  /** Also give Global secrets to plain shell tabs (agents always get them) */
  envShellSecrets: boolean;
  /** Desktop notification when an agent finishes while Euphoria is in the background */
  notify: boolean;
  /** Ask GitHub for new versions; null until the user has answered */
  updateCheck?: boolean | null;
}

export interface SecretVarMeta {
  key: string;
  /** 'global' or an account id */
  scope: string;
  updatedAt: number;
}

export interface EnvVar {
  key: string;
  scope: string;
  secret: boolean;
  /** plain values only; secrets come through env:reveal */
  value?: string;
  length: number;
  updatedAt?: number;
  /** a secret whose encrypted value could not be read */
  missing?: boolean;
}

export interface EnvVarInput {
  key: string;
  scope: string;
  secret: boolean;
  /** undefined = keep the old value (rename / move / change type) */
  value?: string;
  old?: { key: string; scope: string; secret: boolean };
}

export interface SkillMeta {
  category?: string;
  disabled?: boolean;
  excluded?: string[]; // account ids
}

export interface McpMeta {
  disabled?: boolean;
  excluded?: string[];
}

export interface EuphoriaState {
  version: 1;
  accounts: Account[];
  settings: Settings;
  tabs: TabState[];
  activeTab?: string;
  recentDirs: string[];
  skillMeta: Record<string, SkillMeta>;
  mcpMeta: Record<string, McpMeta>;
  /** MCP server names Euphoria wrote into each account (so it only removes its own). */
  managedMcp: Record<string, string[]>;
  importedOnce: boolean;
  /** names + scopes of secrets; the values are in secrets.bin */
  secretVars: SecretVarMeta[];
}

export interface HubSkill {
  name: string;
  title: string;
  description: string;
  path: string;
  meta: SkillMeta;
  /** account id -> 'linked' | 'own' (a real folder with the same name) | 'missing' | 'off' */
  links: Record<string, 'linked' | 'own' | 'missing' | 'off'>;
}

export interface LooseSkill {
  accountId: string;
  name: string;
  path: string;
  inHub: boolean;
  same: boolean; // identical SKILL.md to the hub copy
}

export interface McpServer {
  name: string;
  config: Record<string, unknown>;
}

export interface HubMcp {
  name: string;
  config: Record<string, unknown>;
  meta: McpMeta;
  status: Record<string, 'synced' | 'own' | 'missing' | 'off' | 'conflict'>;
}

export interface LooseMcp {
  accountId: string;
  name: string;
  config: Record<string, unknown>;
  inHub: boolean;
  same: boolean;
}

export type PluginStateId = 'installed' | 'partial' | 'disabled' | 'own' | 'waiting' | 'installing' | 'removing' | 'failed' | 'off' | 'none';

export interface PluginRow {
  key: string; // name@marketplace
  name: string;
  marketplace: string;
  source: string;
  version?: string;
  /** chosen for every account */
  shared: boolean;
  accounts: Record<string, { state: PluginStateId; note?: string }>;
}

/** An older session, from the history index. */
export interface PastSession {
  key: string;
  sessionId: string;
  accountId: string;
  agent: AgentKind;
  cwd: string;
  title: string;
  start: number;
  updated: number;
  prompts: number;
  tokens: number;
}

export interface AccountUsage {
  /** oldest first; the last one is today */
  days: { day: string; tokens: number }[];
  limits: { usedPercent: number; windowMinutes: number; resetsAt: number }[];
  limitsAt: number | null;
}

export interface SyncReport {
  linked: number;
  unlinked: number;
  mcpWritten: number;
  conflicts: string[];
  errors: string[];
}

/* ---------- workflow ---------- */

export type NodeStatus = 'ok' | 'fail' | 'running';

export interface WfNode {
  id: string;
  kind: 'prompt' | 'tool' | 'reply';
  label: string;
  detail?: string;
  result?: string;
  status: NodeStatus;
  start: number;
  end?: number;
  /** tool calls issued in the same assistant step share a step index (parallel column) */
  step: number;
  sidechain?: boolean;
}

export interface WfTurn {
  id: string;
  prompt: string;
  start: number;
  end?: number;
  nodes: WfNode[];
  done: boolean;
}

export interface WfSession {
  key: string; // file path
  sessionId: string;
  accountId: string;
  agent: AgentKind;
  cwd: string;
  title: string;
  start: number;
  updated: number;
  turns: WfTurn[];
  tokens: number;
}

export interface WfSessionSummary {
  key: string;
  sessionId: string;
  accountId: string;
  agent: AgentKind;
  cwd: string;
  title: string;
  start: number;
  updated: number;
  ok: number;
  fail: number;
  running: number;
  tokens: number;
  /** last tool calls of the latest turn, for the terminal live strip */
  recent: { label: string; status: NodeStatus }[];
  lastPrompt: string;
  turnDone: boolean;
}

export interface ActivityEvent {
  key: string;
  accountId: string;
  ts: number;
  label: string;
  status: NodeStatus | 'prompt' | 'reply';
}

/* ---------- library ---------- */

export interface LibItem {
  id: string;
  type: 'image' | 'link' | 'note';
  title: string;
  file?: string; // file name inside library/assets
  url?: string;
  note?: string;
  tags: string[];
  addedAt: number;
  pinned?: boolean;
}

export interface LibCollection {
  id: string;
  name: string;
  description?: string;
  items: LibItem[];
  claudeRef: boolean;
  createdAt: number;
  pinned?: boolean;
}

export interface Library {
  version: 1;
  collections: LibCollection[];
}

