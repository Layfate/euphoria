import { memo, useEffect, useMemo, useState } from 'react';
import type { LayoutId } from '../../shared/types';
import { api } from '../api';
import { Icon } from '../components/icons';
import { TerminalPane, disposeTerm, focusTerm } from '../components/TerminalPane';
import { AccMark, ShellLogo } from '../components/logos';
import { Btn, Confirm, Empty, Field, IconBtn, Modal } from '../components/ui';
import { closeTab, getState, moveTab, openTab, renameTab, setActiveTab, setState, shortPath, toast, updateSettings, useStore } from '../store';

function visibleTabs(ids: string[], active: string | undefined, layout: LayoutId) {
  const n = layout === 'grid' ? 4 : layout === 'split' ? 2 : 1;
  const idx = Math.max(0, ids.indexOf(active ?? ''));
  const page = Math.floor(idx / n);
  return ids.slice(page * n, page * n + n);
}

function closeNow(id: string) {
  closeTab(id);
  disposeTerm(id);
}

/** Close a tab, asking first when its agent is in the middle of something. */
async function doClose(id: string) {
  const busy = await api.busyTabs(id).catch(() => []);
  if (busy.length) setState({ closeAsk: { tabId: id, busy } });
  else closeNow(id);
}

/** "Still working" question for closing a tab or the app. */
export function CloseDialog() {
  const ask = useStore((s) => s.closeAsk);
  const tabs = useStore((s) => s.tabs);
  useEffect(() => {
    // take the keyboard from the terminal: Esc typed there would interrupt the agent
    if (ask) document.querySelector<HTMLElement>('.modal-foot .btn')?.focus();
  }, [ask]);
  if (!ask) return null;
  const { tabId, busy } = ask;
  const names = (known: boolean) => busy.filter((b) => b.known === known).map((b) => tabs.find((t) => t.id === b.tabId)?.title ?? 'A terminal').join(', ');
  const working = names(true);
  const unsure = names(false);
  return (
    <Confirm
      title={tabId ? 'Close this terminal?' : 'Quit Euphoria?'}
      danger
      confirm={tabId ? 'Close anyway' : 'Quit anyway'}
      body={
        <>
          {working && <p>Still working: <b>{working}</b>. Closing now stops the agent mid-task.</p>}
          {unsure && <p>Might be working: <b>{unsure}</b>. This agent keeps no log Euphoria can check.</p>}
        </>
      }
      onYes={() => (tabId ? closeNow(tabId) : api.quit().catch((e) => toast(e.message, 'error')))}
      onClose={() => {
        setState({ closeAsk: undefined });
        const active = getState().activeTab;
        if (active && getState().view === 'terminals') focusTerm(active);
      }}
    />
  );
}

export const TerminalsView = memo(function TerminalsView({ visible }: { visible: boolean }) {
  const tabs = useStore((s) => s.tabs);
  const active = useStore((s) => s.activeTab);
  const layout = useStore((s) => s.settings.layout);
  const accounts = useStore((s) => s.accounts);
  const newTabOpen = useStore((s) => s.newTabOpen);
  const shell = useStore((s) => s.settings.shell);
  const done = useStore((s) => s.doneTabs);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);

  const shown = useMemo(() => visibleTabs(tabs.map((t) => t.id), active, layout), [tabs, active, layout]);

  useEffect(() => {
    if (tabs.length && !tabs.some((t) => t.id === active)) setActiveTab(tabs[0].id);
  }, [tabs, active]);

  // a finished tab keeps its mark until it's on screen in a focused window
  useEffect(() => {
    const seen = () => {
      if (visible && document.hasFocus() && getState().doneTabs.some((id) => shown.includes(id))) setState((s) => ({ doneTabs: s.doneTabs.filter((id) => !shown.includes(id)) }));
    };
    seen();
    window.addEventListener('focus', seen);
    return () => window.removeEventListener('focus', seen);
  }, [visible, shown, done]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!visible) return;
      const s = getState();
      if (e.ctrlKey && e.shiftKey && (e.key === 'T' || e.key === 't')) {
        e.preventDefault();
        setState({ newTabOpen: true, newTabAccount: undefined });
      } else if (e.ctrlKey && e.shiftKey && (e.key === 'W' || e.key === 'w') && s.activeTab) {
        e.preventDefault();
        doClose(s.activeTab);
      } else if (e.ctrlKey && e.key === 'Tab' && s.tabs.length > 1) {
        e.preventDefault();
        const i = s.tabs.findIndex((t) => t.id === s.activeTab);
        const next = s.tabs[(i + (e.shiftKey ? -1 : 1) + s.tabs.length) % s.tabs.length];
        setActiveTab(next.id);
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [visible]);

  return (
    <div className="terminals">
      <div className="tabbar">
        <div className="tabs" onDragOver={(e) => e.preventDefault()}>
          {tabs.map((t, i) => {
            const acc = accounts.find((a) => a.id === t.accountId);
            return (
              <div
                key={t.id}
                className={`tab${t.id === active ? ' active' : ''}${shown.includes(t.id) ? ' shown' : ''}`}
                style={{ ['--acc' as any]: acc?.color ?? 'var(--dim)' }}
                draggable
                onDragStart={() => setDrag(i)}
                onDrop={() => {
                  if (drag !== null && drag !== i) moveTab(drag, i);
                  setDrag(null);
                }}
                onClick={() => {
                  setActiveTab(t.id);
                  focusTerm(t.id);
                }}
                onAuxClick={(e) => e.button === 1 && doClose(t.id)}
                onDoubleClick={() => setRenaming(t.id)}
                title={`${acc?.name ?? 'Shell'} · ${shortPath(t.cwd, getState().home)}`}
              >
                {acc ? <AccMark agent={acc.agent} color={acc.color} size={14} /> : <ShellLogo shell={shell} size={14} />}
                {done.includes(t.id) && <span className="done-dot" role="img" aria-label="Finished" title="Finished" />}
                {renaming === t.id ? (
                  <input
                    className="tab-rename"
                    autoFocus
                    defaultValue={t.title}
                    onBlur={(e) => {
                      renameTab(t.id, e.currentTarget.value.trim() || t.title);
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="tab-title">{t.title}</span>
                )}
                <button
                  className="tab-x"
                  onClick={(e) => {
                    e.stopPropagation();
                    doClose(t.id);
                  }}
                  aria-label="Close tab"
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            );
          })}
          <button className="tab-add" onClick={() => setState({ newTabOpen: true, newTabAccount: undefined })} title="New terminal (Ctrl+Shift+T)">
            <Icon name="plus" size={14} />
          </button>
        </div>
        <div className="tabbar-right">
          <IconBtn icon="single" title="Single" active={layout === 'single'} onClick={() => updateSettings({ layout: 'single' })} />
          <IconBtn icon="split" title="Split" active={layout === 'split'} onClick={() => updateSettings({ layout: 'split' })} />
          <IconBtn icon="grid" title="2×2 grid" active={layout === 'grid'} onClick={() => updateSettings({ layout: 'grid' })} />
        </div>
      </div>

      {tabs.length === 0 ? (
        <Empty icon="terminal" title="No terminals open">
          <p>Open a CLI on any account. Every tab is its own process, so you can run as many as you like on one account.</p>
          <div className="quick-launch">
            {accounts.map((a) => (
              <button key={a.id} className="ql" style={{ ['--acc' as any]: a.color }} onClick={() => setState({ newTabOpen: true, newTabAccount: a.id })}>
                <AccMark agent={a.agent} color={a.color} size={14} /> {a.name}
              </button>
            ))}
            <button className="ql" onClick={() => setState({ newTabOpen: true, newTabAccount: null })}>
              <ShellLogo shell={shell} size={14} /> Shell
            </button>
          </div>
        </Empty>
      ) : (
        <div className={`panes layout-${layout} n-${shown.length}`}>
          {shown.map((id) => {
            const t = tabs.find((x) => x.id === id)!;
            return <TerminalPane key={id} tab={t} active={id === active} visible={visible} />;
          })}
        </div>
      )}
      {newTabOpen && <NewTabDialog />}
    </div>
  );
});

function NewTabDialog() {
  const accounts = useStore((s) => s.accounts);
  const agents = useStore((s) => s.agents);
  const statuses = useStore((s) => s.statuses);
  const recent = useStore((s) => s.recentDirs);
  const home = useStore((s) => s.home);
  const preset = useStore((s) => s.newTabAccount);
  const shell = useStore((s) => s.settings.shell);
  const lastTab = useStore((s) => s.tabs.find((t) => t.id === s.activeTab));
  const [acc, setAcc] = useState<string | null>(preset !== undefined ? preset : (lastTab?.accountId ?? accounts[0]?.id ?? null));
  const [cwd, setCwd] = useState(lastTab?.cwd || recent[0] || home);
  const [resume, setResume] = useState(false);
  const close = () => setState({ newTabOpen: false });
  const a = accounts.find((x) => x.id === acc);
  const canResume = a && (a.agent === 'claude' || a.agent === 'codex' || a.agent === 'openrouter');

  return (
    <Modal
      title="New terminal"
      onClose={close}
      width={560}
      footer={
        <>
          {canResume && (
            <label className="check">
              <input type="checkbox" checked={resume} onChange={(e) => setResume(e.target.checked)} /> Resume last session
            </label>
          )}
          <span className="grow" />
          <Btn onClick={close}>Cancel</Btn>
          <Btn kind="primary" icon="play" onClick={() => openTab(acc, cwd, !!(resume && canResume))}>
            Open
          </Btn>
        </>
      }
    >
      <div className="pick-list">
        {accounts.map((x) => {
          const st = statuses[x.id];
          return (
            <button key={x.id} className={`pick${acc === x.id ? ' on' : ''}`} style={{ ['--acc' as any]: x.color }} onClick={() => setAcc(x.id)} onDoubleClick={() => openTab(x.id, cwd, resume)}>
              <AccMark agent={x.agent} color={x.color} size={18} />
              <span className="pick-name">{x.name}</span>
              <span className="pick-meta">{agents[x.agent]?.label}</span>
              <span className="pick-meta dim">{st?.email ?? (st?.signedIn ? 'signed in' : x.agent === 'grok' || x.agent === 'openrouter' ? (st?.hasKey ? 'key set' : 'no key') : 'sign in on first run')}</span>
            </button>
          );
        })}
        <button className={`pick${acc === null ? ' on' : ''}`} onClick={() => setAcc(null)}>
          <ShellLogo shell={shell} size={18} />
          <span className="pick-name">Plain shell</span>
          <span className="pick-meta dim">Hub .env loaded, no agent</span>
        </button>
      </div>
      <Field label="Folder">
        <div className="row">
          <input className="input grow" value={cwd} onChange={(e) => setCwd(e.target.value)} spellCheck={false} />
          <Btn
            kind="line"
            icon="folder"
            onClick={async () => {
              const d = await api.pickDir(cwd);
              if (d) setCwd(d);
            }}
          >
            Browse
          </Btn>
        </div>
      </Field>
      {recent.length > 0 && (
        <div className="recent">
          {recent.slice(0, 8).map((d) => (
            <button key={d} className={`chip${d === cwd ? ' on' : ''}`} onClick={() => setCwd(d)} title={d}>
              {shortPath(d, home).split(/[\\/]/).slice(-2).join('\\') || d}
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
