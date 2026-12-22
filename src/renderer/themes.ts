import type { ITheme } from '@xterm/xterm';
import type { ThemeId } from '../shared/types';

export interface Theme {
  id: ThemeId;
  label: string;
  dark: boolean;
  vars: Record<string, string>;
  term: ITheme;
  /** Minimum contrast xterm enforces between CLI text and its background. */
  contrast: number;
  titlebar: string;
  swatch: string[];
}

/*
 * Every text colour below is at least 4.5:1 (WCAG AA) on every surface it is used on: page, panel,
 * raised card, dialog, terminal, selected and hovered rows. Terminal colours meet the same bar on
 * the terminal background, and `contrast` makes xterm hold CLI output (24-bit colours too) to it.
 */
/* The normal colours double as badge backgrounds, so they are also dark enough to carry white text. */
const ansiDark = {
  black: '#1b1b1f', red: '#e5534b', green: '#2fa05c', yellow: '#cfa133', blue: '#5288f2', magenta: '#b76ce2', cyan: '#2099ad', white: '#d8d8dc',
  brightBlack: '#85858f', brightRed: '#ff8f94', brightGreen: '#86e5aa', brightYellow: '#f5d67f', brightBlue: '#a0bcff', brightMagenta: '#deadff', brightCyan: '#8bdeed', brightWhite: '#ffffff',
};
const ansiLight = {
  black: '#1f1f23', red: '#c0262d', green: '#1a7437', yellow: '#855a00', blue: '#1d56c9', magenta: '#a0309f', cyan: '#0b6e80', white: '#5c5c64',
  brightBlack: '#6a6a72', brightRed: '#d02f36', brightGreen: '#1e7f3d', brightYellow: '#946400', brightBlue: '#2f66dd', brightMagenta: '#b03ab0', brightCyan: '#0d788c', brightWhite: '#ffffff',
};
const sol = {
  base03: '#002b36', base02: '#073642', base01: '#586e75', base2: '#eee8d5', base3: '#fdf6e3', blue: '#268bd2',
};
/* Solarized's accents are tuned to sit at ~3:1; these keep each hue and darken it until it reads as text. */
const solInk = {
  yellow: '#7d5e00', orange: '#a83c10', red: '#b92522', magenta: '#ad2668', violet: '#5257a8', blue: '#1a659c', cyan: '#19695f', green: '#586400',
};
const ansiSol = {
  black: sol.base02, red: solInk.red, green: solInk.green, yellow: solInk.yellow, blue: solInk.blue, magenta: solInk.magenta, cyan: solInk.cyan, white: '#566a71',
  brightBlack: '#5f7279', brightRed: solInk.orange, brightGreen: '#66740a', brightYellow: '#8c6a00', brightBlue: '#1f73b1', brightMagenta: solInk.violet, brightCyan: '#1f786e', brightWhite: sol.base3,
};

export const THEMES: Record<ThemeId, Theme> = {
  dark: {
    id: 'dark',
    label: 'Dark',
    dark: true,
    titlebar: '#0d0d0f',
    contrast: 3,
    swatch: ['#0d0d0f', '#1c1c21', '#d8d8dc', '#a5b4fc'],
    vars: {
      '--bg': '#0d0d0f', '--bg-rgb': '13,13,15',
      '--panel': 'rgba(22,22,25,0.80)', '--panel-solid': '#16161a', '--raised': 'rgba(32,32,37,0.86)', '--raised-solid': '#202025',
      '--term-bg': '#0c0c0e',
      '--line': 'rgba(255,255,255,0.085)', '--line-strong': 'rgba(255,255,255,0.16)',
      '--text': '#dcdce0', '--text-strong': '#f6f6f3', '--dim': '#a3a3ac', '--faint': '#8f8f99',
      '--accent': '#a5b4fc', '--accent-ink': '#0d0d0f', '--accent-soft': 'rgba(165,180,252,0.13)', '--select': 'rgba(165,180,252,0.32)',
      '--ok': '#4ade80', '--fail': '#f98080', '--fail-ink': '#1d0a0a', '--run': '#fbbf24', '--reply': '#a5b4fc',
      '--glow': 'rgba(165,180,252,0.10)', '--shadow': '0 18px 50px rgba(0,0,0,0.55)', '--shadow-sm': '0 10px 30px rgba(0,0,0,0.42)', '--scrim': 'rgba(0,0,0,0.58)',
      '--hover': 'rgba(255,255,255,0.05)', '--input': 'rgba(0,0,0,0.35)', '--track': 'rgba(255,255,255,0.20)', '--knob': '#f4f4f1',
      '--logo-claude': '#d97757', '--logo-codex-1': '#b1a7ff', '--logo-codex-2': '#7a9dff', '--logo-codex-3': '#5560ff', '--logo-edge': 'rgba(255,255,255,0.34)', '--logo-filter': 'none',
    },
    term: { ...ansiDark, background: '#0c0c0e', foreground: '#dcdce0', cursor: '#a5b4fc', cursorAccent: '#0d0d0f', selectionBackground: 'rgba(165,180,252,0.30)' },
  },
  light: {
    id: 'light',
    label: 'Light',
    dark: false,
    titlebar: '#f1f0ec',
    contrast: 4.5,
    swatch: ['#f1f0ec', '#ffffff', '#26262a', '#4f46e5'],
    vars: {
      '--bg': '#f1f0ec', '--bg-rgb': '241,240,236',
      '--panel': 'rgba(251,250,248,0.86)', '--panel-solid': '#fbfaf8', '--raised': 'rgba(255,255,255,0.94)', '--raised-solid': '#ffffff',
      '--term-bg': '#ffffff',
      '--line': 'rgba(24,24,32,0.10)', '--line-strong': 'rgba(24,24,32,0.20)',
      '--text': '#26262a', '--text-strong': '#0f0f12', '--dim': '#55555d', '--faint': '#63636b',
      '--accent': '#4f46e5', '--accent-ink': '#ffffff', '--accent-soft': 'rgba(79,70,229,0.10)', '--select': 'rgba(79,70,229,0.22)',
      '--ok': '#136c34', '--fail': '#be1f1f', '--fail-ink': '#ffffff', '--run': '#944500', '--reply': '#4f46e5',
      '--glow': 'rgba(79,70,229,0.06)', '--shadow': '0 18px 50px rgba(30,30,45,0.18)', '--shadow-sm': '0 8px 26px rgba(30,30,45,0.15)', '--scrim': 'rgba(28,28,36,0.38)',
      '--hover': 'rgba(24,24,32,0.05)', '--input': 'rgba(255,255,255,0.9)', '--track': 'rgba(24,24,32,0.34)', '--knob': '#ffffff',
      '--logo-claude': '#c15f3c', '--logo-codex-1': '#7d70f5', '--logo-codex-2': '#4a72f0', '--logo-codex-3': '#2a32d8', '--logo-edge': 'transparent', '--logo-filter': 'invert(1) brightness(0.55)',
    },
    term: { ...ansiLight, background: '#ffffff', foreground: '#26262a', cursor: '#4f46e5', cursorAccent: '#ffffff', selectionBackground: 'rgba(79,70,229,0.20)' },
  },
  solarized: {
    id: 'solarized',
    label: 'Solarized',
    dark: false,
    titlebar: '#f3ecd8',
    contrast: 4.5,
    swatch: ['#f3ecd8', sol.base3, '#3a4f57', sol.blue],
    vars: {
      '--bg': '#f3ecd8', '--bg-rgb': '243,236,216',
      '--panel': 'rgba(253,246,227,0.86)', '--panel-solid': sol.base3, '--raised': 'rgba(255,251,240,0.94)', '--raised-solid': '#fffbf0',
      '--term-bg': sol.base3,
      '--line': 'rgba(7,54,66,0.13)', '--line-strong': 'rgba(7,54,66,0.26)',
      '--text': '#2f464f', '--text-strong': '#052f3a', '--dim': '#4a5f67', '--faint': '#556970',
      '--accent': solInk.blue, '--accent-ink': sol.base3, '--accent-soft': 'rgba(38,139,210,0.13)', '--select': 'rgba(38,139,210,0.26)',
      '--ok': '#525e00', '--fail': '#b02320', '--fail-ink': sol.base3, '--run': '#96350d', '--reply': '#4f54a3',
      '--glow': 'rgba(181,137,0,0.09)', '--shadow': '0 18px 50px rgba(70,60,20,0.20)', '--shadow-sm': '0 8px 26px rgba(70,60,20,0.17)', '--scrim': 'rgba(7,54,66,0.36)',
      '--hover': 'rgba(7,54,66,0.055)', '--input': 'rgba(255,251,240,0.92)', '--track': 'rgba(7,54,66,0.36)', '--knob': '#fffbf0',
      '--logo-claude': '#b9552f', '--logo-codex-1': '#7468dc', '--logo-codex-2': '#4568cf', '--logo-codex-3': '#2b36b8', '--logo-edge': 'transparent', '--logo-filter': 'invert(1) brightness(0.55) sepia(1) hue-rotate(150deg) saturate(1.6)',
    },
    term: { ...ansiSol, background: sol.base3, foreground: '#2f464f', cursor: solInk.blue, cursorAccent: sol.base3, selectionBackground: 'rgba(38,139,210,0.22)' },
  },
};

export function applyTheme(id: ThemeId) {
  const t = THEMES[id] ?? THEMES.dark;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
  root.dataset.theme = t.id;
  root.dataset.mode = t.dark ? 'dark' : 'light';
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  return t;
}
