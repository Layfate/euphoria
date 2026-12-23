import { useRef, useSyncExternalStore } from 'react';
import type { Account, AccountStatus, ActivityEvent, AgentKind, Settings, SyncReport, TabState, WfSessionSummary } from '../shared/types';
import { api, type AgentDef, type Boot, type BusyTab } from './api';
import { DEFAULT_SHELL, SEP } from './platform';

export type View = 'terminals' | 'agents' | 'workflow' | 'skills' | 'plugins' | 'mcp' | 'env' | 'library' | 'settings';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'error';
}

export interface AppState {
  ready: boolean;
  agents: Record<AgentKind, AgentDef>;
  palette: string[];
  home: string;
  root: string;
  hubDir: string;
  secureStorage: boolean;
  importedOnce: boolean;
  accounts: Account[];
  settings: Settings;
  tabs: TabState[];
  activeTab?: string;
  recentDirs: string[];
  statuses: Record<string, AccountStatus>;
  summaries: WfSessionSummary[];
  activity: ActivityEvent[];
  view: View;
  focusSession?: string;
  tabStarted: Record<string, number>;
  exited: Record<string, boolean>;
  /** Tabs whose agent finished while nobody was looking at them. */
  doneTabs: string[];
  toasts: Toast[];
  newTabOpen: boolean;
  newTabAccount?: string | null;
  /** Waiting for a yes before closing one tab, or the whole app when there's no tabId. */
  closeAsk?: { tabId?: string; busy: BusyTab[] };
  wfVersion: number;
  changedSessions: string[];
}

let state: AppState = {
  ready: false,
  agents: {} as any,
  palette: [],
  home: '',
  root: '',
  hubDir: '',
  secureStorage: true,
  importedOnce: true,
  accounts: [],
  settings: { theme: 'dark', texture: 'grain', grain: 0.35, shell: DEFAULT_SHELL, restoreTabs: true, layout: 'single', fontSize: 13, envMask: true, envAutoHide: true, envRedact: true, envShellSecrets: false, notify: true },
  tabs: [],
  recentDirs: [],
  statuses: {},
  summaries: [],
  activity: [],
  view: 'terminals',
  tabStarted: {},
  exited: {},
  doneTabs: [],
  toasts: [],
  newTabOpen: false,
  wfVersion: 0,
  changedSessions: [],
};

const subs = new Set<() => void>();
export function getState() {
  return state;
}
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  subs.forEach((f) => f());
}
function subscribe(f: () => void) {
  subs.add(f);
  return () => subs.delete(f);
}
export function useStore<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

/** Like useStore, but holds its last value while `on` is false, so a hidden panel doesn't re-render. */
export function useStoreWhile<T>(on: boolean, sel: (s: AppState) => T): T {
  const held = useRef<{ v: T } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    if (on || !held.current) held.current = { v: sel(state) };
    return held.current.v;
  });
}

/** Sessions working right now. */
export const isLive = (s: WfSessionSummary) => s.running > 0 || (!s.turnDone && Date.now() - s.updated < 60_000);

/* ---------- actions ---------- */

export function applyBoot(b: Boot) {
  setState({
    ready: true,
    agents: b.agents,
    palette: b.palette,
    home: b.home,
    root: b.root,
    hubDir: b.hub,
    secureStorage: b.secureStorage,
    importedOnce: b.state.importedOnce,
    accounts: b.state.accounts,
    settings: b.state.settings,
    tabs: b.state.settings.restoreTabs ? b.state.tabs : [],
    activeTab: b.state.settings.restoreTabs ? b.state.activeTab : undefined,
    recentDirs: b.state.recentDirs,
  });
}

export async function reloadAccounts() {
  const b = await api.boot();
  setState({ accounts: b.state.accounts, importedOnce: b.state.importedOnce });
  refreshStatuses();
}

export async function refreshStatuses() {
  try {
    const list = await api.statuses();
    setState({ statuses: Object.fromEntries(list.map((s) => [s.id, s])) });
  } catch {}
}

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info') {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts, { id, text, kind }].slice(-4) }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 3600);
}

export function reportToast(rep: SyncReport, prefix = 'Synced') {
  const bits: string[] = [];
  if (rep.linked) bits.push(`${rep.linked} linked`);
  if (rep.unlinked) bits.push(`${rep.unlinked} unlinked`);
  if (rep.mcpWritten) bits.push(`${rep.mcpWritten} MCP update${rep.mcpWritten > 1 ? 's' : ''}`);
  if (rep.errors.length) toast(`${prefix}: ${rep.errors[0]}${rep.errors.length > 1 ? ` (+${rep.errors.length - 1} more)` : ''}`, 'error');
  else toast(`${prefix}${bits.length ? ': ' + bits.join(' · ') : ': everything already up to date'}${rep.conflicts.length ? ` · ${rep.conflicts.length} need attention` : ''}`, 'ok');
}

export async function updateSettings(p: Partial<Settings>) {
  setState((s) => ({ settings: { ...s.settings, ...p } }));
  await api.setSettings(p);
}

function persistTabs() {
  const s = getState();
  api.saveTabs(s.tabs, s.activeTab);
}

const newTabId = () => 't' + Math.random().toString(36).slice(2, 9);

/** `resume`: true for the account's last session in that folder, or the id of one session. */
export function openTab(accountId: string | null, cwd: string, resume: boolean | string = false) {
  const s = getState();
  const acc = s.accounts.find((a) => a.id === accountId);
  const n = s.tabs.filter((t) => t.accountId === accountId).length + 1;
  const tab: TabState = {
    id: newTabId(),
    accountId,
    cwd,
    title: `${acc ? acc.name : 'Shell'}${n > 1 ? ` ${n}` : ''}`,
  };
  if (resume) pendingResume.set(tab.id, resume);
  setState({ tabs: [...s.tabs, tab], activeTab: tab.id, view: 'terminals', newTabOpen: false });
  persistTabs();
  api.addRecent(cwd).then((r) => setState({ recentDirs: r }));
}

/** tabs that should start by resuming a session */
export const pendingResume = new Map<string, boolean | string>();

export function closeTab(id: string) {
  api.kill(id);
  setState((s) => {
    const idx = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    let activeTab = s.activeTab;
    if (activeTab === id) activeTab = tabs[Math.max(0, idx - 1)]?.id;
    return { tabs, activeTab, doneTabs: s.doneTabs.filter((t) => t !== id) };
  });
  persistTabs();
}

export function setActiveTab(id: string) {
  setState({ activeTab: id });
  persistTabs();
}

export function renameTab(id: string, title: string) {
  setState((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }));
  persistTabs();
}

export function moveTab(from: number, to: number) {
  setState((s) => {
    const tabs = [...s.tabs];
    const [t] = tabs.splice(from, 1);
    tabs.splice(to, 0, t);
    return { tabs };
  });
  persistTabs();
}

export function go(view: View) {
  setState({ view });
}

/* ---------- helpers ---------- */

export const normPath = (p: string) => (p || '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();

/** The session a terminal tab started (same account + folder, active since the tab opened). */
export function sessionForTab(s: AppState, tab: TabState): WfSessionSummary | undefined {
  const started = s.tabStarted[tab.id];
  if (!started || !tab.accountId) return undefined;
  const cwd = normPath(tab.cwd);
  const candidates = s.summaries.filter((x) => x.accountId === tab.accountId && normPath(x.cwd) === cwd && x.updated >= started - 3000);
  if (!candidates.length) return undefined;
  // if several tabs share account+folder, give each tab the session that started closest after it
  const after = candidates.filter((x) => x.start >= started - 3000).sort((a, b) => a.start - b.start);
  const siblings = s.tabs
    .filter((t) => t.accountId === tab.accountId && normPath(t.cwd) === cwd && s.tabStarted[t.id])
    .sort((a, b) => s.tabStarted[a.id] - s.tabStarted[b.id]);
  const rank = siblings.findIndex((t) => t.id === tab.id);
  if (after.length && rank >= 0 && siblings.length > 1) return after[Math.min(rank, after.length - 1)];
  return candidates.sort((a, b) => b.updated - a.updated)[0];
}

export function fmtTokens(n: number) {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(n);
}

export function fmtAgo(ts: number) {
  const d = (Date.now() - ts) / 1000;
  if (d < 10) return 'now';
  if (d < 60) return `${Math.floor(d)}s`;
  if (d < 3600) return `${Math.floor(d / 60)}m`;
  if (d < 86400) return `${Math.floor(d / 3600)}h`;
  return `${Math.floor(d / 86400)}d`;
}

export function fmtDur(ms: number) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

export function shortPath(p: string, home: string) {
  if (!p) return '';
  const norm = (x: string) => x.replace(/\//g, '\\').toLowerCase();
  if (home && norm(p).startsWith(norm(home))) return '~' + p.slice(home.length).replace(/[\\/]/g, SEP);
  return p;
}
