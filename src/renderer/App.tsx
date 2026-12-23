import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { OS } from './platform';
import { api, on, type BusyTab } from './api';
import { Icon, type IconName } from './components/icons';
import { applyTermSettings, loadTermFont } from './components/TerminalPane';
import { Texture } from './components/Texture';
import { UpdateCard } from './components/UpdateCard';
import { AccMark } from './components/logos';
import { Toasts } from './components/ui';
import logo from './assets/logo.png';
import { applyTheme, THEMES } from './themes';
import { nextTheme, originOf, switchTheme } from './themeSwitch';
import type { ThemeId } from '../shared/types';
import { applyBoot, go, isLive, refreshStatuses, reportToast, setState, toast, updateSettings, useStore, type View } from './store';
import { AgentsView, ImportModal } from './views/AgentsView';
import { EnvView } from './views/EnvView';
import { McpView, SkillsView } from './views/HubViews';
import { LibraryView } from './views/LibraryView';
import { PluginsView } from './views/PluginsView';
import { SettingsView } from './views/SettingsView';
import { CloseDialog, TerminalsView } from './views/TerminalsView';
import { WorkflowView } from './views/WorkflowView';

const NAV: { id: View; label: string; icon: IconName; group?: string }[] = [
  { id: 'terminals', label: 'Terminals', icon: 'terminal' },
  { id: 'agents', label: 'AI Agents', icon: 'bot' },
  { id: 'workflow', label: 'Workflow', icon: 'workflow' },
  { id: 'skills', label: 'Skills', icon: 'sparkles', group: 'Hub' },
  { id: 'plugins', label: 'Plugins', icon: 'puzzle', group: 'Hub' },
  { id: 'mcp', label: 'MCP', icon: 'server', group: 'Hub' },
  { id: 'env', label: 'Env & Secrets', icon: 'key', group: 'Hub' },
  { id: 'library', label: 'UI Library', icon: 'images', group: 'Study' },
  { id: 'settings', label: 'Settings', icon: 'settings', group: 'end' },
];

export function App() {
  const ready = useStore((s) => s.ready);
  const view = useStore((s) => s.view);
  const theme = useStore((s) => s.settings.theme);
  const texture = useStore((s) => s.settings.texture);
  const grain = useStore((s) => s.settings.grain);
  const fontSize = useStore((s) => s.settings.fontSize);
  const importedOnce = useStore((s) => s.importedOnce);
  const accounts = useStore((s) => s.accounts);
  // a number, so the log updates that arrive several times a second don't re-render the whole app
  const live = useStore((s) => s.summaries.filter(isLive).length);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const done = useStore((s) => s.doneTabs.length);

  useEffect(() => {
    // the terminal measures its font once, so have it ready before the first one opens
    Promise.all([api.boot(), loadTermFont()]).then(([b]) => {
      applyBoot(b);
      // show the window once the first frame with the real theme is painted
      requestAnimationFrame(() => requestAnimationFrame(() => api.ready().catch(() => {})));
      refreshStatuses();
      api.wfSummaries().then((summaries) => setState({ summaries }));
      api.wfActivity().then((activity) => setState({ activity }));
    });
    const offs = [
      on('wf:update', (p: { changed: string[]; summaries: any[]; activity: any[] }) =>
        setState((s) => ({ summaries: p.summaries, activity: p.activity, changedSessions: p.changed, wfVersion: s.wfVersion + 1 })),
      ),
      on('nav', (v: View) => go(v)),
      on('app:confirmClose', (busy: BusyTab[]) => setState({ closeAsk: { busy } })),
      on('agent:done', (tabId: string) => setState((s) => (s.doneTabs.includes(tabId) ? {} : { doneTabs: [...s.doneTabs, tabId] }))),
      on('plugins:failed', (f: { plugin: string; account: string; error: string; removing: boolean }) =>
        toast(`Couldn't ${f.removing ? 'remove' : 'install'} ${f.plugin} on ${f.account}: ${f.error}`, 'error'),
      ),
      on('hub:report', (rep) => {
        if (rep.errors.length || rep.linked || rep.mcpWritten) reportToast(rep, 'Hub sync');
      }),
    ];
    const k = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const n = NAV[Number(e.key) - 1];
        if (n) {
          e.preventDefault();
          go(n.id);
        }
      }
    };
    window.addEventListener('keydown', k);
    return () => {
      offs.forEach((f) => f());
      window.removeEventListener('keydown', k);
    };
  }, []);

  useEffect(() => {
    const t = applyTheme(theme);
    api.titlebar(t.titlebar, t.vars['--text']).catch(() => {});
    applyTermSettings();
  }, [theme, fontSize]);

  if (!ready) return <div className="boot"><img src={logo} alt="" /></div>;

  const curTab = tabs.find((t) => t.id === activeTab);
  const curAcc = accounts.find((a) => a.id === curTab?.accountId);
  const dark = THEMES[theme].dark;

  let lastGroup: string | undefined;
  return (
    <>
    <Texture kind={texture} amount={grain} dark={dark} still={view === 'terminals'} />
    <div className="app">
      <header className="titlebar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <img src={logo} alt="Euphoria" title="Euphoria" className="logo" draggable={false} data-tauri-drag-region />
        </div>
        <div className="title-center" data-tauri-drag-region>
          {curAcc && view === 'terminals' && (
            <span className="title-pill" data-tauri-drag-region>
              <AccMark agent={curAcc.agent} color={curAcc.color} size={13} /> {curAcc.name} · {curTab?.title}
            </span>
          )}
        </div>
        <div className="title-right" data-tauri-drag-region>
          {live > 0 && (
            <button className="title-live" onClick={() => go('workflow')} title="Sessions working right now">
              <span className="live-dot" /> {live} live
            </button>
          )}
        </div>
        {OS !== 'mac' && <WindowControls />}
      </header>

      <nav className="sidebar">
        {NAV.map((n) => {
          const header = n.group && n.group !== lastGroup && n.group !== 'end' ? n.group : null;
          const spacer = n.group === 'end' && lastGroup !== 'end';
          lastGroup = n.group;
          return (
            <div key={n.id} className="nav-wrap">
              {spacer && <><div className="nav-spacer" /><UpdateCard /></>}
              {header && <div className="nav-group">{header}</div>}
              <div className={n.id === 'settings' ? 'nav-bottom' : 'nav-row'}>
                <button className={`nav${view === n.id ? ' on' : ''}`} onClick={() => go(n.id)} title={n.label}>
                  <Icon name={n.icon} size={17} />
                  <span>{n.label}</span>
                  {n.id === 'terminals' && done > 0 && <span className="done-dot" title={`${done} finished`} />}
                  {n.id === 'terminals' && tabs.length > 0 && <em>{tabs.length}</em>}
                  {n.id === 'agents' && <em>{accounts.length}</em>}
                  {n.id === 'workflow' && live > 0 && <span className="live-dot sm" />}
                </button>
                {n.id === 'settings' && <ThemeSwitch />}
              </div>
            </div>
          );
        })}
      </nav>

      <main className="content">
        <div className={`view${view === 'terminals' ? ' on' : ''}`}>
          <TerminalsView visible={view === 'terminals'} />
        </div>
        {view === 'agents' && <div className="view on scroll"><AgentsView /></div>}
        <div className={`view${view === 'workflow' ? ' on' : ''}`}>
          <WorkflowView visible={view === 'workflow'} />
        </div>
        {view === 'skills' && <div className="view on scroll"><SkillsView /></div>}
        {view === 'plugins' && <div className="view on scroll"><PluginsView /></div>}
        {view === 'mcp' && <div className="view on scroll"><McpView /></div>}
        {view === 'env' && <div className="view on scroll"><EnvView /></div>}
        {view === 'library' && <div className="view on"><LibraryView visible /></div>}
        {view === 'settings' && <div className="view on scroll"><SettingsView /></div>}
      </main>

      {!importedOnce && <ImportModal firstRun onClose={() => setState({ importedOnce: true })} />}
      <CloseDialog />
      <Toasts />
    </div>
    </>
  );
}


const THEME_ICON: Record<ThemeId, IconName> = { dark: 'moon', light: 'sun', solarized: 'solar' };

function ThemeSwitch() {
  const theme = useStore((s) => s.settings.theme);
  const next = nextTheme(theme);
  return (
    <button
      className={`theme-toggle t-${theme}`}
      title={`${THEMES[theme].label} theme · click for ${THEMES[next].label}`}
      aria-label={`Theme: ${THEMES[theme].label}. Switch to ${THEMES[next].label}`}
      onClick={(e) => switchTheme(next, originOf(e.currentTarget))}
    >
      <span key={theme} className="theme-toggle-icon">
        <Icon name={THEME_ICON[theme]} size={15} />
      </span>
    </button>
  );
}

/** Minimise / maximise / close, drawn by the page on Windows and Linux (macOS keeps its traffic lights). */
function WindowControls() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    const w = getCurrentWindow();
    const check = () => w.isMaximized().then(setMax).catch(() => {});
    check();
    let off: (() => void) | undefined;
    w.onResized(check).then((f) => (off = f));
    return () => off?.();
  }, []);
  const w = () => getCurrentWindow();
  return (
    <div className="winctl">
      <button title="Minimize" aria-label="Minimize" onClick={() => w().minimize()}>
        <svg viewBox="0 0 10 10"><path d="M0 5h10" /></svg>
      </button>
      <button title={max ? 'Restore' : 'Maximize'} aria-label={max ? 'Restore' : 'Maximize'} onClick={() => w().toggleMaximize()}>
        {max ? (
          <svg viewBox="0 0 10 10"><path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /></svg>
        ) : (
          <svg viewBox="0 0 10 10"><path d="M.5.5h9v9h-9z" /></svg>
        )}
      </button>
      <button className="close" title="Close" aria-label="Close" onClick={() => w().close()}>
        <svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </div>
  );
}
