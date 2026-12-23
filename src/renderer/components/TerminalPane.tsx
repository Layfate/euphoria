import { memo, useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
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
  gl?: WebglAddon;
  /** Size the pty was last told about. */
  size?: string;
}

const registry = new Map<string, Entry>();
const FONT = "'JetBrains Mono Variable', 'Cascadia Mono', Consolas, monospace";

/** Load the terminal font up front: xterm measures its cells from it, and the GPU renderer caches the glyphs. */
export function loadTermFont(): Promise<unknown> {
  const load = Promise.all(['400', '700'].map((w) => document.fonts.load(`${w} 13px 'JetBrains Mono Variable'`))).catch(() => {});
  return Promise.race([load, new Promise((r) => setTimeout(r, 1500))]);
}

/*
 * Terminals draw on the GPU (WebGL), which keeps typing and heavy output smooth; without a real GPU
 * xterm's DOM renderer stays in place. Browsers allow about 16 WebGL contexts per page and drop the
 * oldest beyond that, so only the most recently shown terminals hold one.
 */
const MAX_GL = 8;
const glOrder: Entry[] = [];
let glOk: boolean | undefined;

function hasGpu() {
  if (glOk === undefined) {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    glOk = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return glOk;
}

function dropGl(e: Entry) {
  const i = glOrder.indexOf(e);
  if (i >= 0) glOrder.splice(i, 1);
  const gl = e.gl;
  e.gl = undefined;
  try {
    gl?.dispose();
  } catch {}
}

function attachGl(e: Entry) {
  if (!hasGpu()) return;
  if (e.gl) {
    glOrder.push(...glOrder.splice(glOrder.indexOf(e), 1));
    return;
  }
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => dropGl(e));
    e.term.loadAddon(gl);
    e.gl = gl;
    glOrder.push(e);
    if (glOrder.length > MAX_GL) dropGl(glOrder[0]);
  } catch {
    glOk = false;
  }
}

/**
 * The GPU renderer floors cells to whole pixels (7.8 becomes 7), which crams the letters together.
 * Give the pixel back when the font is nearer the wider cell.
 */
const ruler = document.createElement('canvas').getContext('2d');
function fixSpacing(e: Entry) {
  let spacing = 0;
  if (e.gl && ruler) {
    ruler.font = `${e.term.options.fontSize}px ${FONT}`;
    spacing = (ruler.measureText('W').width * devicePixelRatio) % 1 >= 0.5 ? 1 : 0;
  }
  if (e.term.options.letterSpacing !== spacing) e.term.options.letterSpacing = spacing;
}

let wired = false;
function wireGlobal() {
  if (wired) return;
  wired = true;
  // a font file that arrives late (Cyrillic, Greek...) replaces glyphs already cached for the GPU
  document.fonts.addEventListener('loadingdone', () => glOrder.forEach((e) => e.gl?.clearTextureAtlas()));
  // moved to a monitor with another scale: cells round differently there
  const watchScale = () =>
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      registry.forEach((e, id) => fitTerm(id, e));
      watchScale();
    }, { once: true });
  watchScale();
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
    // opaque on purpose: glyphs blended onto a see-through canvas come out thin and washed out on light themes
    fontFamily: FONT,
    fontSize: st.settings.fontSize,
    lineHeight: 1.05,
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: 10000,
    smoothScrollDuration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 90,
    rescaleOverlappingGlyphs: true,
    theme: THEMES[st.settings.theme].term,
    minimumContrastRatio: THEMES[st.settings.theme].contrast,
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
  dropGl(e);
  e.term.dispose();
  e.host.remove();
  registry.delete(tabId);
}

/** Fit to the pane and tell the pty, but only when the size really changed: every resize makes the CLI redraw. */
function fitTerm(tabId: string, e: Entry) {
  if (!e.host.offsetWidth || !e.host.offsetHeight) return false;
  try {
    fixSpacing(e);
    e.fit.fit();
  } catch {
    return false;
  }
  const size = `${e.term.cols}x${e.term.rows}`;
  if (e.spawned && size !== e.size) {
    e.size = size;
    api.resize(tabId, e.term.cols, e.term.rows);
  }
  return true;
}

export function applyTermSettings() {
  const { theme, fontSize } = getState().settings;
  const t = THEMES[theme];
  for (const [id, e] of registry) {
    if (e.term.options.minimumContrastRatio !== t.contrast) e.term.options.minimumContrastRatio = t.contrast;
    e.term.options.theme = t.term;
    if (e.term.options.fontSize === fontSize) continue;
    e.term.options.fontSize = fontSize;
    fitTerm(id, e);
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

export async function restartTab(tab: TabState, resume: boolean | string = false) {
  const e = registry.get(tab.id);
  if (!e || e.spawning) return;
  e.spawning = true;
  try {
    e.term.reset();
    e.size = `${e.term.cols}x${e.term.rows}`;
    const info = await api.spawn({ tabId: tab.id, accountId: tab.accountId, cwd: tab.cwd, cols: e.term.cols, rows: e.term.rows, resume: !!resume, session: typeof resume === 'string' ? resume : undefined });
    e.spawned = true;
    fitTerm(tab.id, e); // the pane may have been resized while it started
    setState((s) => ({ tabStarted: { ...s.tabStarted, [tab.id]: info.startedAt }, exited: { ...s.exited, [tab.id]: false } }));
  } catch (err: any) {
    e.term.write(`\r\n\x1b[31mCould not start: ${err.message}\x1b[0m\r\n`);
  } finally {
    e.spawning = false;
  }
}

export const TerminalPane = memo(function TerminalPane({ tab, active, visible, showStrip = true }: { tab: TabState; active: boolean; visible: boolean; showStrip?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const acc = useStore((s) => s.accounts.find((a) => a.id === tab.accountId));
  const exited = useStore((s) => !!s.exited[tab.id]);

  useEffect(() => {
    wireGlobal();
    const e = registry.get(tab.id) ?? create(tab.id);
    const el = ref.current!;
    el.appendChild(e.host);
    attachGl(e);
    const doFit = () => {
      if (!fitTerm(tab.id, e)) return;
      if (!e.spawned && !e.spawning && !getState().exited[tab.id]) {
        const resume = pendingResume.get(tab.id);
        pendingResume.delete(tab.id);
        restartTab(tab, resume);
      }
    };
    // while the window is dragged wider, refit at most every 60 ms and once more when it stops
    let timer = 0;
    let last = 0;
    const ro = new ResizeObserver(() => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        last = performance.now();
        doFit();
      }, Math.max(0, 60 - (performance.now() - last)));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(timer);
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
      {showStrip && <LiveStrip tab={tab} />}
    </div>
  );
});

/** The session line under a terminal. On its own, so log updates redraw this row and not the pane. */
const LiveStrip = memo(function LiveStrip({ tab }: { tab: TabState }) {
  const acc = useStore((s) => s.accounts.find((a) => a.id === tab.accountId));
  const shell = useStore((s) => s.settings.shell);
  const session = useStore((s) => sessionForTab(s, tab));
  return (
    <div className="live-strip">
      {acc ? <AccMark agent={acc.agent} color={acc.color} size={13} /> : <ShellLogo shell={shell} size={13} />}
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
  );
});
