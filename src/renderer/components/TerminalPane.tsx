import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import type { TabState } from '../../shared/types';
import { api, on } from '../api';
import { OS } from '../platform';
import { THEMES } from '../themes';
import { getState, pendingResume, sessionForTab, setState, useStore, fmtTokens, go } from '../store';
import { Icon } from './icons';
import { AccMark, ShellLogo } from './logos';

interface Entry {
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
  spawned: boolean;
  spawning: boolean;
}

const registry = new Map<string, Entry>();
const FONT = "'JetBrains Mono Variable', 'Cascadia Mono', Consolas, monospace";

let wired = false;
function wireGlobal() {
  if (wired) return;
  wired = true;
  on('pty:data', (id: string, data: string) => registry.get(id)?.term.write(data));
  on('pty:exit', (id: string, code: number) => {
    const e = registry.get(id);
    if (!e) return;
    e.spawned = false;
    e.term.write(`\r\n\x1b[2m[process exited${code ? ` with code ${code}` : ''}]\x1b[0m\r\n`);
    setState((s) => ({ exited: { ...s.exited, [id]: true } }));
  });
}

function create(tabId: string): Entry {
  const st = getState();
  const term = new Terminal({
    allowProposedApi: true,
    allowTransparency: true,
    fontFamily: FONT,
    fontSize: st.settings.fontSize,
    lineHeight: 1.15,
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: 10000,
    theme: THEMES[st.settings.theme].term,
    ...(OS === 'windows' ? { windowsPty: { backend: 'conpty' as const } } : {}),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => api.openExternal(uri)));
  const host = document.createElement('div');
  host.className = 'xterm-host';
  term.open(host);
  term.onData((d) => api.write(tabId, d));
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const ctrl = ev.ctrlKey || ev.metaKey;
    if (ctrl && (ev.key === 'c' || ev.key === 'C') && (term.hasSelection() || ev.shiftKey)) {
      if (term.hasSelection()) navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      return false;
    }
    if (ctrl && (ev.key === 'v' || ev.key === 'V')) {
      ev.preventDefault();
      navigator.clipboard.readText().then((t) => {
        if (t) term.paste(t);
        else api.write(tabId, '\x16'); // no text: let the CLI read the image clipboard
      });
      return false;
    }
    if (ev.key === 'Enter' && ev.shiftKey && !ctrl && !ev.altKey) {
      api.write(tabId, '\x1b\r'); // newline in Claude Code / Codex prompts
      return false;
    }
    return true;
  });
  const e: Entry = { term, fit, host, spawned: false, spawning: false };
  registry.set(tabId, e);
  return e;
}

export function disposeTerm(tabId: string) {
  const e = registry.get(tabId);
  if (!e) return;
  e.term.dispose();
  e.host.remove();
  registry.delete(tabId);
}

export function applyTermSettings() {
  const st = getState();
  for (const e of registry.values()) {
    e.term.options.theme = THEMES[st.settings.theme].term;
    e.term.options.fontSize = st.settings.fontSize;
    try {
      e.fit.fit();
    } catch {}
  }
}

export function typeInto(tabId: string, text: string) {
  const e = registry.get(tabId);
  if (e) {
    e.term.paste(text);
    e.term.focus();
  }
}

export function focusTerm(tabId: string) {
  registry.get(tabId)?.term.focus();
}

export async function restartTab(tab: TabState, resume = false) {
  const e = registry.get(tab.id);
  if (!e || e.spawning) return;
  e.spawning = true;
  try {
    e.term.reset();
    const info = await api.spawn({ tabId: tab.id, accountId: tab.accountId, cwd: tab.cwd, cols: e.term.cols, rows: e.term.rows, resume });
    e.spawned = true;
    setState((s) => ({ tabStarted: { ...s.tabStarted, [tab.id]: info.startedAt }, exited: { ...s.exited, [tab.id]: false } }));
  } catch (err: any) {
    e.term.write(`\r\n\x1b[31mCould not start: ${err.message}\x1b[0m\r\n`);
  } finally {
    e.spawning = false;
  }
}

export function TerminalPane({ tab, active, visible, showStrip = true }: { tab: TabState; active: boolean; visible: boolean; showStrip?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const acc = useStore((s) => s.accounts.find((a) => a.id === tab.accountId));
  const exited = useStore((s) => !!s.exited[tab.id]);
  const session = useStore((s) => sessionForTab(s, tab));

  useEffect(() => {
    wireGlobal();
    const e = registry.get(tab.id) ?? create(tab.id);
    const el = ref.current!;
    el.appendChild(e.host);
    const doFit = () => {
      if (!el.offsetWidth || !el.offsetHeight) return;
      try {
        e.fit.fit();
      } catch {
        return;
      }
      if (e.spawned) api.resize(tab.id, e.term.cols, e.term.rows);
      else if (!e.spawning) {
        const resume = pendingResume.has(tab.id);
        pendingResume.delete(tab.id);
        restartTab(tab, resume);
      }
    };
    const ro = new ResizeObserver(() => requestAnimationFrame(doFit));
    ro.observe(el);
    requestAnimationFrame(doFit);
    return () => {
      ro.disconnect();
      if (e.host.parentElement === el) el.removeChild(e.host);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id]);

  useEffect(() => {
    if (active && visible) requestAnimationFrame(() => registry.get(tab.id)?.term.focus());
  }, [active, visible, tab.id]);

  return (
    <div className={`term-pane${active ? ' active' : ''}`} style={{ ['--acc' as any]: acc?.color ?? 'var(--dim)' }} onMouseDown={() => active || setState({ activeTab: tab.id })}>
      <div className="term-surface" ref={ref} />
      {exited && (
        <div className="term-exited">
          <button className="btn btn-line" onClick={() => restartTab(tab)}>
            <Icon name="refresh" size={14} /> <span>Restart</span>
          </button>
          {acc && (acc.agent === 'claude' || acc.agent === 'codex' || acc.agent === 'openrouter') && (
            <button className="btn btn-line" onClick={() => restartTab(tab, true)}>
              <Icon name="history" size={14} /> <span>Resume last session</span>
            </button>
          )}
        </div>
      )}
      {showStrip && (
        <div className="live-strip">
          {acc ? <AccMark agent={acc.agent} color={acc.color} size={13} /> : <ShellLogo shell={getState().settings.shell} size={13} />}
          <span className="ls-name">{acc?.name ?? 'Shell'}</span>
          {session ? (
            <>
              <span className="ls-sep" />
              <div className="ls-chips">
                {session.recent.map((r, i) => (
                  <span key={i} className={`ls-chip s-${r.status}`} title={`${r.label} · ${r.status}`}>
                    {r.label}
                  </span>
                ))}
                {!session.turnDone && session.running === 0 && <span className="ls-thinking">thinking…</span>}
              </div>
              <span className="ls-count">
                <b className="c-ok">{session.ok}</b> ok · <b className="c-fail">{session.fail}</b> fail · {fmtTokens(session.tokens)} tok
              </span>
              <button
                className="ls-open"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setState({ focusSession: session.key });
                  go('workflow');
                }}
              >
                Workflow <Icon name="chevron" size={11} />
              </button>
            </>
          ) : (
            <span className="ls-idle">{acc ? 'Waiting for the first prompt. Activity shows here (local logs, 0 tokens).' : 'Shell with the Hub .env loaded'}</span>
          )}
        </div>
      )}
    </div>
  );
}
