import fs from 'node:fs';
import path from 'node:path';
import * as pty from '@lydell/node-pty';
import type { Account } from '../shared/types';
import { buildEnv, commandFor } from './accounts';
import { getState, HOME } from './store';

export interface PtyInfo {
  tabId: string;
  accountId: string | null;
  cwd: string;
  startedAt: number;
  pid: number;
}

type Send = (channel: string, ...args: unknown[]) => void;

const procs = new Map<string, { p: pty.IPty; info: PtyInfo; buf: string; timer: NodeJS.Timeout | null }>();

function shellArgs(shell: string, cmd: string): string[] {
  const base = path.basename(shell).toLowerCase();
  if (base.startsWith('cmd')) return cmd ? ['/k', cmd] : [];
  if (base.startsWith('powershell') || base.startsWith('pwsh')) return cmd ? ['-NoLogo', '-NoExit', '-Command', cmd] : ['-NoLogo'];
  return cmd ? ['-l', '-c', `${cmd}; exec "${shell}" -l`] : ['-l'];
}

function resumeFlag(a: Account) {
  if (a.agent === 'claude' || a.agent === 'openrouter') return ' --continue';
  if (a.agent === 'codex') return ' resume --last';
  return '';
}

export function spawnTab(
  send: Send,
  opts: { tabId: string; accountId: string | null; cwd: string; cols: number; rows: number; resume?: boolean },
): PtyInfo {
  killTab(opts.tabId);
  const st = getState();
  const acc = opts.accountId ? st.accounts.find((a) => a.id === opts.accountId) ?? null : null;
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : HOME;
  let cmd = commandFor(acc);
  if (acc && cmd && opts.resume) cmd += resumeFlag(acc);
  const shell = st.settings.shell || 'powershell.exe';
  const p = pty.spawn(shell, shellArgs(shell, cmd), {
    name: 'xterm-256color',
    cols: Math.max(20, opts.cols | 0),
    rows: Math.max(5, opts.rows | 0),
    cwd,
    env: buildEnv(acc),
    useConpty: true,
  });
  const info: PtyInfo = { tabId: opts.tabId, accountId: opts.accountId, cwd, startedAt: Date.now(), pid: p.pid };
  const rec = { p, info, buf: '', timer: null as NodeJS.Timeout | null };
  procs.set(opts.tabId, rec);
  p.onData((d) => {
    rec.buf += d;
    if (!rec.timer)
      rec.timer = setTimeout(() => {
        rec.timer = null;
        const chunk = rec.buf;
        rec.buf = '';
        send('pty:data', opts.tabId, chunk);
      }, 6);
  });
  p.onExit(({ exitCode }) => {
    if (procs.get(opts.tabId)?.p !== p) return;
    if (rec.timer) {
      clearTimeout(rec.timer);
      if (rec.buf) send('pty:data', opts.tabId, rec.buf);
    }
    procs.delete(opts.tabId);
    send('pty:exit', opts.tabId, exitCode);
  });
  return info;
}

export function writeTab(tabId: string, data: string) {
  procs.get(tabId)?.p.write(data);
}

export function resizeTab(tabId: string, cols: number, rows: number) {
  const r = procs.get(tabId);
  if (!r) return;
  try {
    r.p.resize(Math.max(20, cols | 0), Math.max(5, rows | 0));
  } catch {}
}

export function killTab(tabId: string) {
  const r = procs.get(tabId);
  if (!r) return;
  procs.delete(tabId);
  try {
    r.p.kill();
  } catch {}
}

export function killAll() {
  for (const id of [...procs.keys()]) killTab(id);
}

export function liveTabs(): PtyInfo[] {
  return [...procs.values()].map((r) => r.info);
}
