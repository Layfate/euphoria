import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { WfNode, WfSession, WfTurn } from '../../shared/types';
import { api } from '../api';
import { Icon } from '../components/icons';
import { AccMark } from '../components/logos';
import { Empty } from '../components/ui';
import { markListScroll, WorkflowGraph } from '../components/WorkflowGraph';
import { fmtAgo, fmtDur, fmtTokens, isLive, setState, shortPath, useStore, useStoreWhile } from '../store';

function turnStats(t: WfTurn) {
  let ok = 0, fail = 0, run = 0;
  for (const n of t.nodes) {
    if (n.kind !== 'tool') continue;
    if (n.status === 'ok') ok++;
    else if (n.status === 'fail') fail++;
    else run++;
  }
  return { ok, fail, run };
}

/** Keep the previous object for every turn that didn't change, so only the live graph is redrawn. */
function keepTurns(prev: WfSession | null, next: WfSession | null) {
  if (!prev || !next || prev.key !== next.key) return next;
  const old = new Map(prev.turns.map((t) => [t.id, t]));
  return { ...next, turns: next.turns.map((t) => { const o = old.get(t.id); return o && o.done && t.done && JSON.stringify(o) === JSON.stringify(t) ? o : t; }) };
}

export const WorkflowView = memo(function WorkflowView({ visible }: { visible: boolean }) {
  const summaries = useStoreWhile(visible, (s) => s.summaries);
  const accounts = useStore((s) => s.accounts);
  const activity = useStoreWhile(visible, (s) => s.activity);
  const focus = useStore((s) => s.focusSession);
  const changed = useStoreWhile(visible, (s) => s.changedSessions);
  const wfVersion = useStoreWhile(visible, (s) => s.wfVersion);
  const home = useStore((s) => s.home);
  const [filter, setFilter] = useState<string>('all');
  const [query, setQ] = useState('');
  const q = useDeferredValue(query);
  const [session, setSession] = useState<WfSession | null>(null);
  const [sel, setSel] = useState<WfNode | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [, tick] = useState(0);

  useEffect(() => {
    if (!visible) return;
    const t = setInterval(() => tick((x) => x + 1), 5000);
    return () => clearInterval(t);
  }, [visible]);

  const list = useMemo(
    () =>
      summaries.filter(
        (s) => (filter === 'all' || s.accountId === filter) && (!q || s.title.toLowerCase().includes(q.toLowerCase()) || s.cwd.toLowerCase().includes(q.toLowerCase())),
      ),
    [summaries, filter, q],
  );

  const key = focus && summaries.some((s) => s.key === focus) ? focus : list[0]?.key;

  const wanted = useRef(key);
  wanted.current = key;
  const loadSession = (k: string) => {
    api.wfSession(k).then((s) => wanted.current === k && setSession((prev) => keepTurns(prev, s)));
  };

  useEffect(() => {
    if (key && visible) loadSession(key);
  }, [key, visible]);

  useEffect(() => {
    if (key && visible && changed.includes(key)) loadSession(key);
  }, [wfVersion, key, visible, changed]);

  useEffect(() => {
    if (!sel || !session) return;
    for (const t of session.turns) {
      const n = t.nodes.find((x) => x.id === sel.id);
      if (n) {
        if (n !== sel) setSel(n);
        return;
      }
    }
  }, [session, sel]);

  const acc = (id: string) => accounts.find((a) => a.id === id);
  const turns = session ? [...session.turns].reverse() : [];
  const sum = summaries.find((s) => s.key === key);
  const totalDur = session && session.turns.length ? (session.turns[session.turns.length - 1].end ?? session.updated) - session.turns[0].start : 0;

  return (
    <div className="wf">
      <aside className="wf-list">
        <div className="wf-list-head">
          <div className="search">
            <Icon name="search" size={13} />
            <input placeholder="Search sessions" value={query} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="input slim" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="wf-sessions">
          {list.map((s) => {
            const a = acc(s.accountId);
            const live = isLive(s);
            return (
              <button key={s.key} className={`wf-item${s.key === key ? ' on' : ''}`} onClick={() => { setState({ focusSession: s.key }); setSel(null); }}>
                <div className="wf-item-top">
                  {a && <AccMark agent={a.agent} color={a.color} size={13} />}
                  <span className="wf-item-title">{s.title}</span>
                  {live ? <span className="live-dot" title="live" /> : <span className="wf-ago">{fmtAgo(s.updated)}</span>}
                </div>
                <div className="wf-item-meta">
                  <span>{shortPath(s.cwd, home).split(/[\\/]/).slice(-2).join('\\')}</span>
                  <span className="grow" />
                  <span className="c-ok">{s.ok}</span>
                  {s.fail > 0 && <span className="c-fail">{s.fail}</span>}
                  {s.running > 0 && <span className="c-run">{s.running}</span>}
                </div>
              </button>
            );
          })}
          {!list.length && <p className="dim pad">No sessions in the last 36 hours yet. Start a CLI and they show up here live.</p>}
        </div>
      </aside>

      <section className="wf-main">
        {!session || !sum ? (
          <Empty icon="workflow" title="Live workflow">
            <p>Every prompt, tool call, pass and failure from your Claude and Codex sessions is drawn here as it happens.</p>
            <p className="zero-badge"><Icon name="eye" size={12} /> Read from local logs · 0 tokens</p>
          </Empty>
        ) : (
          <>
            <div className="wf-head">
              <div className="wf-head-title">
                {acc(sum.accountId) && <AccMark agent={acc(sum.accountId)!.agent} color={acc(sum.accountId)!.color} size={18} />}
                <h2>{sum.title}</h2>
              </div>
              <div className="wf-head-meta">
                <span>{acc(sum.accountId)?.name}</span>
                <span>{shortPath(sum.cwd, home)}</span>
                <span className="zero-badge"><Icon name="eye" size={11} /> Local logs · 0 tokens</span>
              </div>
              <div className="wf-counters">
                <div><b className="c-ok">{sum.ok}</b><span>ok</span></div>
                <div><b className="c-fail">{sum.fail}</b><span>fail</span></div>
                <div><b className="c-run">{sum.running}</b><span>running</span></div>
                <div><b>{session.turns.length}</b><span>turns</span></div>
                <div><b>{fmtDur(totalDur)}</b><span>span</span></div>
                <div><b>{fmtTokens(sum.tokens)}</b><span>tokens used</span></div>
              </div>
            </div>
            <div className="wf-turns" onWheel={(e) => !(e.target as Element).closest?.('.wf-scroll') && markListScroll()}>
              {turns.map((t, i) => {
                const st = turnStats(t);
                const expanded = open[t.id] ?? i < 2;
                const live = !t.done && i === 0;
                return (
                  <div key={t.id} className={`turn${live ? ' live' : ''}`}>
                    <button className="turn-head" onClick={() => setOpen({ ...open, [t.id]: !expanded })}>
                      <Icon name={expanded ? 'down' : 'chevron'} size={12} />
                      <span className="turn-prompt">{t.prompt || '(prompt)'}</span>
                      <span className="turn-meta">
                        {live && <span className="live-dot" />}
                        <span className="c-ok">{st.ok} ok</span>
                        {st.fail > 0 && <span className="c-fail">{st.fail} fail</span>}
                        {st.run > 0 && <span className="c-run">{st.run} running</span>}
                        <span>{t.end ? fmtDur(t.end - t.start) : fmtAgo(t.start)}</span>
                      </span>
                    </button>
                    {expanded && <WorkflowGraph turn={t} live={live} selected={sel?.id} onSelect={setSel} />}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      <aside className="wf-side">
        {sel ? (
          <div className="node-detail-panel">
            <div className="ndp-head">
              <span className={`badge s-${sel.status}`}>{sel.kind === 'tool' ? sel.status : sel.kind}</span>
              <button className="icon-btn" onClick={() => setSel(null)} aria-label="Close">
                <Icon name="x" />
              </button>
            </div>
            <h3>{sel.kind === 'prompt' ? 'Prompt' : sel.kind === 'reply' ? 'Reply' : sel.label}</h3>
            {sel.sidechain && <p className="dim">Inside a sub-agent</p>}
            <div className="kv"><span>Started</span><code>{new Date(sel.start).toLocaleTimeString()}</code></div>
            {sel.end && sel.kind === 'tool' && <div className="kv"><span>Took</span><code>{fmtDur(sel.end - sel.start)}</code></div>}
            {sel.detail && (
              <>
                <div className="ndp-label">{sel.kind === 'tool' ? 'Input' : 'Text'}</div>
                <pre className="ndp-pre">{sel.detail}</pre>
              </>
            )}
            {sel.result && (
              <>
                <div className="ndp-label">Result</div>
                <pre className={`ndp-pre${sel.status === 'fail' ? ' fail' : ''}`}>{sel.result}</pre>
              </>
            )}
          </div>
        ) : (
          <div className="activity">
            <div className="activity-head">
              <Icon name="activity" size={13} /> Activity · all accounts
            </div>
            <div className="activity-list">
              {[...activity].reverse().slice(0, 120).map((e, i) => {
                const a = acc(e.accountId);
                return (
                  <button key={i} className={`act s-${e.status}`} onClick={() => setState({ focusSession: e.key })}>
                    <span className="act-bar" style={{ background: a?.color }} />
                    <span className="act-label">{e.label}</span>
                    <span className="act-ago">{fmtAgo(e.ts)}</span>
                  </button>
                );
              })}
              {!activity.length && <p className="dim pad">Quiet for now.</p>}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
});
