import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Icon } from './icons';
import type { WfNode, WfTurn } from '../../shared/types';
import { fmtDur } from '../store';

const W = 184;
const H = 50;
const GAP_X = 46;
const GAP_Y = 10;
const PAD = 18;

/*
 * Horizontal scrolling. Over a graph that is wider than its card the mouse wheel pans sideways; at either
 * end it falls through to the list, and while the list is being wheel-scrolled a graph sliding under the
 * pointer doesn't grab the wheel. Drag with the mouse to pan too; trackpads and Shift+wheel work natively.
 */
let lastPassthrough = 0;
export function markListScroll() {
  lastPassthrough = performance.now();
}

const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function layoutTurn(turn: WfTurn) {
  const cols: WfNode[][] = [];
  const prompt = turn.nodes.find((n) => n.kind === 'prompt');
  const reply = turn.nodes.find((n) => n.kind === 'reply');
  if (prompt) cols.push([prompt]);
  let cur: WfNode[] = [];
  let curStep: number | null = null;
  for (const n of turn.nodes) {
    if (n.kind !== 'tool') continue;
    if (curStep !== null && n.step !== curStep) {
      cols.push(cur);
      cur = [];
    }
    cur.push(n);
    curStep = n.step;
  }
  if (cur.length) cols.push(cur);
  if (reply) cols.push([reply]);
  const maxRows = Math.max(1, ...cols.map((c) => c.length));
  const height = PAD * 2 + maxRows * H + (maxRows - 1) * GAP_Y;
  const width = PAD * 2 + cols.length * W + Math.max(0, cols.length - 1) * GAP_X;
  const pos = new Map<string, { x: number; y: number; col: number }>();
  cols.forEach((c, ci) => {
    const colH = c.length * H + (c.length - 1) * GAP_Y;
    const y0 = (height - colH) / 2;
    c.forEach((n, ri) => pos.set(n.id, { x: PAD + ci * (W + GAP_X), y: y0 + ri * (H + GAP_Y), col: ci }));
  });
  return { cols, pos, width, height };
}

function StatusMark({ n, x, y }: { n: WfNode; x: number; y: number }) {
  if (n.kind === 'prompt') return null;
  if (n.status === 'running')
    return (
      <g transform={`translate(${x},${y})`}>
        <circle r="5.5" className="spin-track" />
        <path d="M0,-5.5 A5.5,5.5 0 0 1 5.5,0" className="spin-arc" />
      </g>
    );
  if (n.kind === 'reply') return <circle cx={x} cy={y} r="3.5" style={{ fill: 'var(--reply)' }} />;
  return n.status === 'ok' ? (
    <path d={`M${x - 4},${y} l3,3 l5,-6`} className="mark-ok" />
  ) : (
    <path d={`M${x - 3.5},${y - 3.5} l7,7 M${x + 3.5},${y - 3.5} l-7,7`} className="mark-fail" />
  );
}

export const WorkflowGraph = memo(function WorkflowGraph({ turn, selected, onSelect, live }: { turn: WfTurn; selected?: string; onSelect: (n: WfNode) => void; live: boolean }) {
  const { cols, pos, width, height } = useMemo(() => layoutTurn(turn), [turn]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const drag = useRef<{ x: number; left: number; moved: boolean; id: number } | null>(null);
  const [edge, setEdge] = useState({ l: false, r: false });
  const [dragging, setDragging] = useState(false);

  const measure = () => {
    const el = scroller.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const l = el.scrollLeft > 2;
    const r = el.scrollLeft < max - 2;
    setEdge((e) => (e.l === l && e.r === r ? e : { l, r }));
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && live && stick.current) el.scrollLeft = el.scrollWidth;
    measure();
  }, [width, live]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 1) return;
      const now = performance.now();
      if (now - lastPassthrough < 260) {
        lastPassthrough = now;
        return;
      }
      const d = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * el.clientWidth : e.deltaY;
      if ((d < 0 && el.scrollLeft <= 0) || (d > 0 && el.scrollLeft >= max - 1)) {
        lastPassthrough = now;
        return;
      }
      e.preventDefault();
      el.scrollLeft += d;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, []);

  const nudge = (dir: -1 | 1) => {
    const el = scroller.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.7, behavior: 'smooth' });
  };

  const edges: ReactElement[] = [];
  for (let ci = 0; ci < cols.length - 1; ci++) {
    const a = cols[ci];
    const b = cols[ci + 1];
    const ax = PAD + ci * (W + GAP_X) + W;
    const jx = ax + GAP_X / 2;
    const jy = height / 2;
    const anyRun = b.some((n) => n.status === 'running');
    for (const n of a) {
      const p = pos.get(n.id)!;
      const y = p.y + H / 2;
      edges.push(<path key={`a${n.id}`} d={`M${ax},${y} C${ax + GAP_X / 3},${y} ${jx - GAP_X / 6},${jy} ${jx},${jy}`} className={`edge${anyRun ? ' run' : ''}`} />);
    }
    for (const n of b) {
      const p = pos.get(n.id)!;
      const y = p.y + H / 2;
      const bx = p.x;
      edges.push(<path key={`b${n.id}`} d={`M${jx},${jy} C${jx + GAP_X / 6},${jy} ${bx - GAP_X / 3},${y} ${bx},${y}`} className={`edge s-${n.status}${n.status === 'running' ? ' run' : ''}`} />);
    }
  }

  return (
    <div className={`wf-graph${edge.l ? ' can-l' : ''}${edge.r ? ' can-r' : ''}`}>
    <div
      className={`wf-scroll${edge.l || edge.r ? ' pannable' : ''}${dragging ? ' dragging' : ''}`}
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 40;
        measure();
      }}
      onPointerDown={(e) => {
        const el = scroller.current;
        if (e.button !== 0 || !el || el.scrollWidth <= el.clientWidth) return;
        drag.current = { x: e.clientX, left: el.scrollLeft, moved: false, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        const el = scroller.current;
        if (!d || !el) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) > 4) {
          d.moved = true;
          setDragging(true);
          el.setPointerCapture(d.id);
        }
        if (d.moved) el.scrollLeft = d.left - dx;
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d?.moved) {
          setDragging(false);
          // swallow the click that ends a drag so it doesn't select a node
          const stop = (ev: MouseEvent) => {
            ev.stopPropagation();
            ev.preventDefault();
          };
          window.addEventListener('click', stop, { capture: true, once: true });
          setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
      }}
    >
      <svg width={width} height={height} className="wf-svg">
        <g>{edges}</g>
        {turn.nodes.map((n) => {
          const p = pos.get(n.id);
          if (!p) return null;
          const dur = n.end && n.start && n.kind === 'tool' ? fmtDur(n.end - n.start) : n.status === 'running' ? '' : '';
          return (
            <g key={n.id} transform={`translate(${p.x},${p.y})`} className={`node k-${n.kind} s-${n.status}${selected === n.id ? ' sel' : ''}${n.sidechain ? ' side' : ''}`} onClick={() => onSelect(n)}>
              <title>{`${n.label}${n.detail ? '\n' + n.detail : ''}`}</title>
              <rect width={W} height={H} rx={7} className="node-box" />
              <rect x={0} y={0} width={3} height={H} rx={1.5} className="node-bar" />
              <text x={13} y={20} className="node-label">
                {trunc(n.kind === 'prompt' ? 'Prompt' : n.kind === 'reply' ? 'Reply' : n.label, 21)}
              </text>
              <text x={13} y={37} className="node-detail">
                {trunc(n.kind === 'tool' ? n.detail ?? '' : n.label, 27)}
              </text>
              {dur && (
                <text x={W - 10} y={37} className="node-dur" textAnchor="end">
                  {dur}
                </text>
              )}
              <StatusMark n={n} x={W - 14} y={17} />
              {n.sidechain && (
                <text x={W - 26} y={20} className="node-side" textAnchor="end">
                  agent
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
      {edge.l && (
        <button className="wf-nudge l" onClick={() => nudge(-1)} aria-label="Scroll left" title="Scroll left">
          <Icon name="chevron" size={14} style={{ transform: 'scaleX(-1)' }} />
        </button>
      )}
      {edge.r && (
        <button className="wf-nudge r" onClick={() => nudge(1)} aria-label="Scroll right" title="Scroll right">
          <Icon name="chevron" size={14} />
        </button>
      )}
    </div>
  );
});
