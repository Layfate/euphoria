import { useEffect, useRef, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { useStore } from '../store';

export function Modal({ title, onClose, children, footer, width = 520 }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width }} role="dialog" aria-modal>
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Btn({
  children, icon, onClick, kind = 'ghost', disabled, title, small, type = 'button',
}: { children?: ReactNode; icon?: IconName; onClick?: () => void; kind?: 'primary' | 'ghost' | 'danger' | 'line'; disabled?: boolean; title?: string; small?: boolean; type?: 'button' | 'submit' }) {
  return (
    <button type={type} className={`btn btn-${kind}${small ? ' btn-sm' : ''}`} onClick={onClick} disabled={disabled} title={title}>
      {icon && <Icon name={icon} size={small ? 13 : 15} />}
      {children && <span>{children}</span>}
    </button>
  );
}

export function IconBtn({ icon, onClick, title, active, size = 15 }: { icon: IconName; onClick?: () => void; title: string; active?: boolean; size?: number }) {
  return (
    <button className={`icon-btn${active ? ' active' : ''}`} onClick={onClick} title={title} aria-label={title}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <label className={`toggle${on ? ' on' : ''}${disabled ? ' disabled' : ''}`}>
      <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
        <span />
      </button>
      {label && <span className="toggle-label">{label}</span>}
    </label>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      <div className="page-actions">{children}</div>
    </div>
  );
}

export function AccDot({ color, size = 8 }: { color: string; size?: number }) {
  return <span className="acc-dot" style={{ background: color, width: size, height: size }} />;
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'ok' ? 'check' : 'dot'} size={14} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/** Faint drifting particle dust for empty states (from the texture reference). */
export function Dust({ count = 40 }: { count?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    let raf = 0;
    const dpr = window.devicePixelRatio || 1;
    const pts = Array.from({ length: count }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.4 + 0.4, v: Math.random() * 0.00025 + 0.00005, a: Math.random() * 0.5 + 0.15 }));
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0, h = 0, seen = false;
    const draw = () => {
      raf = 0;
      if (!seen || !w || !h) return;
      const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
      if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = document.documentElement.style.getPropertyValue('--text') || '#fff';
      for (const p of pts) {
        if (!reduced) { p.y -= p.v; p.x += Math.sin((p.y + p.r) * 12) * 0.00008; if (p.y < -0.02) p.y = 1.02; }
        ctx.globalAlpha = p.a * 0.5;
        ctx.beginPath(); ctx.arc(p.x * w, p.y * h, p.r, 0, Math.PI * 2); ctx.fill();
      }
      if (!reduced) raf = requestAnimationFrame(draw);
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
    // panels stay mounted while hidden, so only animate what is on screen
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; kick(); });
    const ro = new ResizeObserver(() => { w = c.clientWidth; h = c.clientHeight; kick(); });
    io.observe(c);
    ro.observe(c);
    return () => { io.disconnect(); ro.disconnect(); cancelAnimationFrame(raf); };
  }, [count]);
  return <canvas ref={ref} className="dust" />;
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Dust />
      <div className="empty-inner">
        <div className="empty-icon"><Icon name={icon} size={22} /></div>
        <div className="empty-title">{title}</div>
        {children && <div className="empty-body">{children}</div>}
      </div>
    </div>
  );
}

export function Confirm({ title, body, confirm = 'Confirm', danger, onYes, onClose }: { title: string; body: ReactNode; confirm?: string; danger?: boolean; onYes: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} width={440} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind={danger ? 'danger' : 'primary'} onClick={() => { onYes(); onClose(); }}>{confirm}</Btn></>}>
      <div className="confirm-body">{body}</div>
    </Modal>
  );
}

export interface MenuEntry {
  label?: string;
  icon?: IconName;
  danger?: boolean;
  hint?: string;
  onClick?: () => void;
  sep?: boolean;
}

/** Right-click menu at the pointer. Closes on outside click, Escape, scroll, resize or window blur. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) {
      // keep it inside the window
      const r = el.getBoundingClientRect();
      el.style.left = `${Math.max(6, Math.min(x, window.innerWidth - r.width - 6))}px`;
      el.style.top = `${Math.max(6, Math.min(y, window.innerHeight - r.height - 6))}px`;
      el.style.visibility = 'visible';
      el.querySelector<HTMLButtonElement>('button')?.focus();
    }
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus();
    };
    const close = () => onClose();
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('wheel', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('wheel', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [x, y, onClose]);
  return (
    <div ref={ref} className="ctx-menu" role="menu" style={{ left: x, top: y, visibility: 'hidden' }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it.sep ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <button key={i} role="menuitem" className={`ctx-item${it.danger ? ' danger' : ''}`} onClick={() => { onClose(); it.onClick?.(); }}>
            {it.icon ? <Icon name={it.icon} size={14} /> : <span className="ctx-noicon" />}
            <span className="ctx-label">{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

/** Text field that replaces a label while renaming. Enter or blur saves, Escape cancels. */
export function InlineRename({ value, onDone, className = '' }: { value: string; onDone: (v: string | null) => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    const t = v?.trim();
    onDone(t && t !== value ? t : null);
  };
  return (
    <input
      ref={ref}
      className={`inline-rename ${className}`}
      defaultValue={value}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
