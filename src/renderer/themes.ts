import type { ITheme } from '@xterm/xterm';
import type { ThemeId } from '../shared/types';

export interface Theme {
  id: ThemeId;
  label: string;
  dark: boolean;
  vars: Record<string, string>;
  term: ITheme;
  titlebar: string;
  swatch: string[];
}

const ansiDark = {
  black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510', blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
  brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#e5e5e5',
};
const ansiLight = {
  black: '#000000', red: '#cd3131', green: '#00bc00', yellow: '#949800', blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
  brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14', brightYellow: '#b5ba00', brightBlue: '#0451a5', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#a5a5a5',
};
const sol = {
  base03: '#002b36', base02: '#073642', base01: '#586e75', base00: '#657b83', base0: '#839496', base1: '#93a1a1', base2: '#eee8d5', base3: '#fdf6e3',
  yellow: '#b58900', orange: '#cb4b16', red: '#dc322f', magenta: '#d33682', violet: '#6c71c4', blue: '#268bd2', cyan: '#2aa198', green: '#859900',
};
const ansiSol = {
  black: sol.base02, red: sol.red, green: sol.green, yellow: sol.yellow, blue: sol.blue, magenta: sol.magenta, cyan: sol.cyan, white: sol.base2,
  brightBlack: sol.base03, brightRed: sol.orange, brightGreen: sol.base01, brightYellow: sol.base00, brightBlue: sol.base0, brightMagenta: sol.violet, brightCyan: sol.base1, brightWhite: sol.base3,
};

const T = 'rgba(0,0,0,0)';

export const THEMES: Record<ThemeId, Theme> = {
  dark: {
    id: 'dark',
    label: 'Dark',
    dark: true,
    titlebar: '#101012',
    swatch: ['#101012', '#1a1a1e', '#d6d6d6', '#a5b4fc'],
    vars: {
      '--bg': '#0d0d0f', '--bg-rgb': '13,13,15',
      '--panel': 'rgba(22,22,25,0.80)', '--panel-solid': '#16161a', '--raised': 'rgba(32,32,37,0.86)', '--raised-solid': '#202025',
      '--term-bg': 'rgba(12,12,14,0.93)',
      '--line': 'rgba(255,255,255,0.075)', '--line-strong': 'rgba(255,255,255,0.14)',
      '--text': '#d8d8dc', '--text-strong': '#f4f4f1', '--dim': '#8b8b93', '--faint': '#5d5d65',
      '--accent': '#a5b4fc', '--accent-ink': '#0d0d0f', '--accent-soft': 'rgba(165,180,252,0.13)',
      '--ok': '#4ade80', '--fail': '#f87171', '--run': '#fbbf24', '--reply': '#a5b4fc',
      '--glow': 'rgba(165,180,252,0.10)', '--shadow': '0 18px 50px rgba(0,0,0,0.55)',
      '--hover': 'rgba(255,255,255,0.045)', '--input': 'rgba(0,0,0,0.35)',
    },
    term: { ...ansiDark, background: T, foreground: '#d4d4d4', cursor: '#d8d8dc', cursorAccent: '#0d0d0f', selectionBackground: 'rgba(165,180,252,0.30)' },
  },
  light: {
    id: 'light',
    label: 'Light',
    dark: false,
    titlebar: '#efede8',
    swatch: ['#f4f2ee', '#ffffff', '#1f1f22', '#4f46e5'],
    vars: {
      '--bg': '#ecebe6', '--bg-rgb': '236,235,230',
      '--panel': 'rgba(250,249,246,0.82)', '--panel-solid': '#faf9f6', '--raised': 'rgba(255,255,255,0.92)', '--raised-solid': '#ffffff',
      '--term-bg': 'rgba(255,255,255,0.94)',
      '--line': 'rgba(0,0,0,0.08)', '--line-strong': 'rgba(0,0,0,0.16)',
      '--text': '#2a2a2e', '--text-strong': '#111113', '--dim': '#6b6b72', '--faint': '#a0a0a6',
      '--accent': '#4f46e5', '--accent-ink': '#ffffff', '--accent-soft': 'rgba(79,70,229,0.10)',
      '--ok': '#16a34a', '--fail': '#dc2626', '--run': '#d97706', '--reply': '#4f46e5',
      '--glow': 'rgba(79,70,229,0.07)', '--shadow': '0 18px 50px rgba(30,30,40,0.16)',
      '--hover': 'rgba(0,0,0,0.04)', '--input': 'rgba(255,255,255,0.8)',
    },
    term: { ...ansiLight, background: T, foreground: '#333333', cursor: '#333333', cursorAccent: '#ffffff', selectionBackground: 'rgba(79,70,229,0.22)' },
  },
  solarized: {
    id: 'solarized',
    label: 'Solarized',
    dark: false,
    titlebar: '#f3ecd7',
    swatch: [sol.base3, sol.base2, sol.base01, sol.blue],
    vars: {
      '--bg': '#efe8d2', '--bg-rgb': '239,232,210',
      '--panel': 'rgba(253,246,227,0.86)', '--panel-solid': sol.base3, '--raised': 'rgba(238,232,213,0.92)', '--raised-solid': sol.base2,
      '--term-bg': 'rgba(253,246,227,0.95)',
      '--line': 'rgba(88,110,117,0.14)', '--line-strong': 'rgba(88,110,117,0.26)',
      '--text': sol.base00, '--text-strong': '#073642', '--dim': sol.base1, '--faint': '#b9bfb6',
      '--accent': sol.blue, '--accent-ink': sol.base3, '--accent-soft': 'rgba(38,139,210,0.11)',
      '--ok': sol.green, '--fail': sol.red, '--run': sol.orange, '--reply': sol.violet,
      '--glow': 'rgba(181,137,0,0.08)', '--shadow': '0 18px 50px rgba(88,110,117,0.2)',
      '--hover': 'rgba(88,110,117,0.06)', '--input': 'rgba(253,246,227,0.85)',
    },
    term: { ...ansiSol, black: sol.base02, white: sol.base2, background: T, foreground: sol.base00, cursor: sol.base01, cursorAccent: sol.base3, selectionBackground: 'rgba(88,110,117,0.2)' },
  },
};

export function applyTheme(id: ThemeId) {
  const t = THEMES[id] ?? THEMES.dark;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
  root.dataset.theme = t.id;
  root.dataset.mode = t.dark ? 'dark' : 'light';
  return t;
}
