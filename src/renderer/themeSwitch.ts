import { flushSync } from 'react-dom';
import type { ThemeId } from '../shared/types';
import { applyTermSettings } from './components/TerminalPane';
import { setState, updateSettings } from './store';
import { applyTheme } from './themes';

export const THEME_ORDER: ThemeId[] = ['dark', 'light', 'solarized'];

export function nextTheme(t: ThemeId): ThemeId {
  return THEME_ORDER[(THEME_ORDER.indexOf(t) + 1) % THEME_ORDER.length];
}

/**
 * Switch theme with a circular reveal that grows from `origin` (the clicked control).
 * Uses the View Transitions API: the old UI is snapshotted, the new theme is applied synchronously,
 * and the new snapshot is clipped by an expanding circle. Falls back to a short colour cross-fade.
 */
export function switchTheme(theme: ThemeId, origin?: { x: number; y: number }) {
  const apply = () => {
    flushSync(() => setState((s) => ({ settings: { ...s.settings, theme } })));
    applyTheme(theme);
    applyTermSettings();
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };

  if (!doc.startViewTransition || reduced) {
    const root = document.documentElement;
    if (!reduced) {
      root.classList.add('theme-fading');
      setTimeout(() => root.classList.remove('theme-fading'), 420);
    }
    apply();
  } else {
    const x = origin?.x ?? innerWidth / 2;
    const y = origin?.y ?? innerHeight / 2;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const vt = doc.startViewTransition(apply);
    vt.ready
      .then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
          { duration: 700, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: '::view-transition-new(root)' },
        );
      })
      .catch(() => {});
  }
  updateSettings({ theme }).catch(() => {});
}

export function originOf(el: Element) {
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
}
