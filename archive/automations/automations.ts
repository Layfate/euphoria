/**
 * General business automation: tasks that run headless on any account, on a schedule,
 * when files land in a folder, or on demand. Unlike the Workflow view these DO use the
 * account's normal usage (they are real CLI runs).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Account, Automation, AutomationRun, AutomationTemplate } from '../shared/types';
import { buildEnv, commandFor, newId, slugify } from './accounts';
import { ROOT, getState, readJson, writeJsonAtomic } from './store';

const FILE = path.join(ROOT, 'automations.json');
const OUT_ROOT = path.join(ROOT, 'automations', 'output');
const MAX_RUNS = 300;

interface Store {
  automations: Automation[];
  runs: AutomationRun[];
  seen: Record<string, string[]>; // automation id -> processed file names (folder triggers)
}

let db: Store = { automations: [], runs: [], seen: {} };
const procs = new Map<string, ChildProcess>();
const watchers = new Map<string, fs.FSWatcher>();
const pendingFiles = new Map<string, NodeJS.Timeout>();
let tickTimer: NodeJS.Timeout | null = null;
let emit: () => void = () => {};
let notify: (title: string, body: string) => void = () => {};

export const TEMPLATES: AutomationTemplate[] = [
  {
    id: 'daily-briefing',
    name: 'Daily briefing',
    description: 'Every weekday morning: what changed in a folder of notes, docs and tasks, what is due, and what needs a decision.',
    trigger: { kind: 'weekdays', time: '08:30' },
    access: 'read',
    prompt:
      'Today is {{date}}. Read the notes, documents and task files in this folder (and its subfolders) that changed in the last 24 hours.\n\nWrite a one-page briefing in markdown:\n1. What changed (by project)\n2. Due today / this week\n3. Decisions I need to make\n4. Risks or blockers\n\nBe concise. Quote file names so I can find things.',
  },
  {
    id: 'inbox-summarizer',
    name: 'Inbox summarizer',
    description: 'When a document lands in an inbox folder, summarize it and pull out dates, amounts, people and action items.',
    trigger: { kind: 'folder', pattern: '*.pdf, *.docx, *.txt, *.md' },
    access: 'read',
    prompt:
      'A new document arrived: {{file}}\n\nRead it and reply in markdown with:\n- A 5-bullet summary\n- Dates, deadlines and amounts (table)\n- People and organisations mentioned\n- Action items for me\n- A suggested file name and folder for it',
  },
  {
    id: 'invoice-extractor',
    name: 'Invoice & receipt extractor',
    description: 'When an invoice or receipt lands in a folder, extract the fields and append a row to invoices.csv.',
    trigger: { kind: 'folder', pattern: '*.pdf, *.png, *.jpg, *.jpeg' },
    access: 'edit',
    prompt:
      'Extract these fields from {{file}}: vendor, invoice_number, date (YYYY-MM-DD), due_date, currency, subtotal, tax, total, and a short description of the line items.\n\nAppend one row to invoices.csv in {{folder}} (create it with a header row if it does not exist; keep existing rows untouched). Then print the row you added and anything you were unsure about.',
  },
  {
    id: 'weekly-report',
    name: 'Weekly status report',
    description: 'Every Friday afternoon: a status report from the git history and changed files of a project.',
    trigger: { kind: 'weekly', day: 5, time: '16:00' },
    access: 'read',
    prompt:
      'Write a weekly status report for this project covering the last 7 days (today is {{date}}).\n\nUse `git log --since="7 days ago"` and the files that changed. Sections: Shipped, In progress, Next week, Risks. Write it for a non-technical stakeholder, under 300 words.',
  },
  {
    id: 'meeting-actions',
    name: 'Meeting notes → action items',
    description: 'When meeting notes or a transcript are saved, turn them into decisions, owners and due dates.',
    trigger: { kind: 'folder', pattern: '*.txt, *.md, *.vtt, *.docx' },
    access: 'read',
    prompt:
      'Turn the meeting notes / transcript in {{file}} into markdown:\n## Summary (3 sentences)\n## Decisions\n## Action items (table: owner | task | due)\n## Open questions',
  },
  {
    id: 'customer-replies',
    name: 'Customer reply drafts',
    description: 'When a customer email is saved into a folder, draft a short, friendly reply. Nothing is sent.',
    trigger: { kind: 'folder', pattern: '*.txt, *.eml, *.md' },
    access: 'read',
    prompt:
      'Draft a friendly, concise reply to the customer message in {{file}}.\nOnly use facts from the message. Put anything I must confirm in [brackets]. End with a one-line summary of what the customer wants.',
  },
  {
    id: 'csv-cleanup',
    name: 'Spreadsheet cleanup',
    description: 'On demand: clean the CSV files in a folder (trim, dedupe, normalise dates and emails) into *-clean.csv copies.',
    trigger: { kind: 'manual' },
    access: 'edit',
    prompt:
      'Clean every .csv file in this folder that does not already end in -clean.csv:\n- trim whitespace, normalise dates to YYYY-MM-DD, lowercase emails\n- remove exact duplicate rows\n- flag (do not guess) obviously broken values\nWrite each result as <name>-clean.csv next to the original and never modify the originals. Print a short change summary per file.',
  },
  {
    id: 'content-calendar',
    name: 'Weekly content calendar',
    description: 'Every Monday: draft next week of social posts from a brief.md in the folder.',
    trigger: { kind: 'weekly', day: 1, time: '09:00' },
    access: 'read',
    prompt:
      'Read brief.md in this folder. Draft 5 social posts for the coming week as a markdown table: day | hook | body (under 60 words) | call to action | hashtags. Match the tone described in the brief.',
  },
];

/* ---------- persistence ---------- */

export function loadAutomations(onChange: () => void, onNotify: (t: string, b: string) => void) {
  emit = onChange;
  notify = onNotify;
  db = { automations: [], runs: [], seen: {}, ...readJson<Partial<Store>>(FILE, {}) } as Store;
  // runs that were in flight when the app closed
  for (const r of db.runs) if (r.status === 'running') Object.assign(r, { status: 'fail', error: 'Euphoria closed during the run', endedAt: r.endedAt ?? Date.now() });
  save();
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  refreshWatchers();
  if (!tickTimer) tickTimer = setInterval(tick, 30_000);
  setTimeout(tick, 5000);
}

function save() {
  if (db.runs.length > MAX_RUNS) db.runs = db.runs.slice(-MAX_RUNS);
  writeJsonAtomic(FILE, db);
}

export function listAutomations() {
  return {
    automations: db.automations.map((a) => ({ ...a, nextRun: nextRun(a), running: db.runs.some((r) => r.automationId === a.id && r.status === 'running') })),
    runs: [...db.runs].reverse().slice(0, 120),
    templates: TEMPLATES,
    outRoot: OUT_ROOT,
  };
}

export function saveAutomation(input: Partial<Automation> & { name: string }) {
  if (!input.accountId || !getState().accounts.some((a) => a.id === input.accountId)) throw new Error('Pick an account to run it with.');
  if (!input.prompt?.trim()) throw new Error('Write what the automation should do.');
  if (input.trigger?.kind === 'folder' && !input.trigger.folder) throw new Error('Pick the folder to watch.');
  if (input.cwd && !fs.existsSync(input.cwd)) throw new Error('The working folder does not exist.');
  let a = input.id ? db.automations.find((x) => x.id === input.id) : undefined;
  if (a) {
    const folderChanged = a.trigger.folder !== input.trigger?.folder;
    Object.assign(a, input);
    if (folderChanged) db.seen[a.id] = snapshot(a);
  } else {
    a = {
      id: newId(),
      name: input.name.trim() || 'Automation',
      description: input.description,
      accountId: input.accountId,
      cwd: input.cwd || getState().recentDirs[0] || '',
      prompt: input.prompt,
      trigger: input.trigger ?? { kind: 'manual' },
      access: input.access ?? 'read',
      outputDir: input.outputDir,
      notify: input.notify ?? true,
      timeoutMin: input.timeoutMin ?? 20,
      enabled: input.enabled ?? true,
      template: input.template,
      createdAt: Date.now(),
    };
    db.automations.push(a);
    db.seen[a.id] = snapshot(a);
  }
  save();
  refreshWatchers();
  emit();
  return a;
}

export function deleteAutomation(id: string) {
  for (const r of db.runs) if (r.automationId === id && r.status === 'running') cancelRun(r.id);
  db.automations = db.automations.filter((a) => a.id !== id);
  delete db.seen[id];
  save();
  refreshWatchers();
  emit();
}

export function setEnabled(id: string, on: boolean) {
  const a = db.automations.find((x) => x.id === id);
  if (!a) return;
  a.enabled = on;
  if (on && a.trigger.kind === 'folder') db.seen[a.id] = snapshot(a); // don't process the backlog
  if (on && (a.trigger.kind === 'interval')) a.lastRunAt = Date.now();
  save();
  refreshWatchers();
  emit();
}

/* ---------- scheduling ---------- */

function at(time: string | undefined, base: Date) {
  const [h, m] = (time || '09:00').split(':').map((x) => parseInt(x, 10));
  const d = new Date(base);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}

/** The scheduled moment at or before `now` that should have run (or null). */
function dueSlot(a: Automation, now: Date): Date | null {
  const t = a.trigger;
  if (t.kind === 'daily' || t.kind === 'weekdays' || t.kind === 'weekly') {
    for (let back = 0; back < 8; back++) {
      const day = new Date(now);
      day.setDate(day.getDate() - back);
      const slot = at(t.time, day);
      if (slot > now) continue;
      const dow = slot.getDay();
      if (t.kind === 'weekdays' && (dow === 0 || dow === 6)) continue;
      if (t.kind === 'weekly' && dow !== (t.day ?? 1)) continue;
      // only catch up a missed slot from today (don't fire stale ones days later)
      return now.getTime() - slot.getTime() < 18 * 3600_000 ? slot : null;
    }
  }
  return null;
}

export function nextRun(a: Automation): number | null {
  if (!a.enabled) return null;
  const t = a.trigger;
  const now = new Date();
  if (t.kind === 'interval') return (a.lastRunAt ?? a.createdAt) + Math.max(5, t.minutes ?? 60) * 60_000;
  if (t.kind === 'daily' || t.kind === 'weekdays' || t.kind === 'weekly') {
    for (let fwd = 0; fwd < 9; fwd++) {
      const day = new Date(now);
      day.setDate(day.getDate() + fwd);
      const slot = at(t.time, day);
      if (slot <= now) continue;
      const dow = slot.getDay();
      if (t.kind === 'weekdays' && (dow === 0 || dow === 6)) continue;
      if (t.kind === 'weekly' && dow !== (t.day ?? 1)) continue;
      return slot.getTime();
    }
  }
  return null;
}

function tick() {
  const now = new Date();
  for (const a of db.automations) {
    if (!a.enabled) continue;
    if (db.runs.some((r) => r.automationId === a.id && r.status === 'running')) continue;
    const t = a.trigger;
    if (t.kind === 'interval') {
      if (now.getTime() >= (a.lastRunAt ?? a.createdAt) + Math.max(5, t.minutes ?? 60) * 60_000) runAutomation(a.id, 'schedule');
    } else if (t.kind === 'daily' || t.kind === 'weekdays' || t.kind === 'weekly') {
      const slot = dueSlot(a, now);
      if (slot && (a.lastRunAt ?? 0) < slot.getTime() && a.createdAt < slot.getTime()) runAutomation(a.id, 'schedule');
    }
  }
}

/* ---------- folder triggers ---------- */

function patterns(a: Automation): RegExp[] {
  const raw = (a.trigger.pattern || '*').split(/[,;\s]+/).filter(Boolean);
  return raw.map((g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'));
}

function matching(a: Automation): string[] {
  const dir = a.trigger.folder;
  if (!dir || !fs.existsSync(dir)) return [];
  const pats = patterns(a);
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('~$') && !e.name.startsWith('.') && pats.some((p) => p.test(e.name)))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function snapshot(a: Automation) {
  return a.trigger.kind === 'folder' ? matching(a) : [];
}

function refreshWatchers() {
  for (const [id, w] of watchers) {
    const a = db.automations.find((x) => x.id === id);
    if (!a || !a.enabled || a.trigger.kind !== 'folder') {
      w.close();
      watchers.delete(id);
    }
  }
  for (const a of db.automations) {
    if (!a.enabled || a.trigger.kind !== 'folder' || watchers.has(a.id) || !a.trigger.folder || !fs.existsSync(a.trigger.folder)) continue;
    try {
      const w = fs.watch(a.trigger.folder, () => scheduleScan(a.id));
      w.on('error', () => {});
      watchers.set(a.id, w);
    } catch {}
    scheduleScan(a.id); // catch files that arrived while Euphoria was closed
  }
}

function scheduleScan(id: string) {
  clearTimeout(pendingFiles.get(id));
  pendingFiles.set(
    id,
    setTimeout(() => scanFolder(id), 2500), // let copies finish
  );
}

async function scanFolder(id: string) {
  const a = db.automations.find((x) => x.id === id);
  if (!a || !a.enabled) return;
  const seen = new Set(db.seen[id] ?? []);
  const fresh = matching(a).filter((n) => !seen.has(n));
  for (const name of fresh) {
    const full = path.join(a.trigger.folder!, name);
    // wait until the file stops growing
    let last = -1;
    for (let i = 0; i < 10; i++) {
      let size = -2;
      try {
        size = fs.statSync(full).size;
      } catch {}
      if (size === last) break;
      last = size;
      await new Promise((r) => setTimeout(r, 800));
    }
    seen.add(name);
    db.seen[id] = [...seen].slice(-2000);
    save();
    await runAutomation(id, `file: ${name}`, full);
  }
}

/* ---------- running ---------- */

function fill(tpl: string, vars: Record<string, string>) {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

function headlessCommand(acc: Account, access: Automation['access']): string {
  const base = commandFor(acc).split(/\s+/)[0] || 'claude';
  if (acc.agent === 'codex') {
    const mode = access === 'full' ? '--dangerously-bypass-approvals-and-sandbox' : access === 'edit' ? '--full-auto' : '--sandbox read-only';
    return `${base} exec ${mode} --skip-git-repo-check -`;
  }
  if (acc.agent === 'grok') return `${base} --prompt -`;
  const mode = access === 'full' ? '--dangerously-skip-permissions' : access === 'edit' ? '--permission-mode acceptEdits' : '';
  return `${base} -p --output-format text ${mode}`.trim();
}

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Waits until a running automation finishes (used by the queue so runs don't overlap). */
const queues = new Map<string, Promise<void>>();

export function runAutomation(id: string, trigger = 'manual', file?: string): Promise<void> {
  const prev = queues.get(id) ?? Promise.resolve();
  const next = prev.then(() => execute(id, trigger, file)).catch(() => {});
  queues.set(id, next);
  return next;
}

function execute(id: string, trigger: string, file?: string): Promise<void> {
  return new Promise((resolve) => {
    const a = db.automations.find((x) => x.id === id);
    if (!a) return resolve();
    const acc = getState().accounts.find((x) => x.id === a.accountId);
    const run: AutomationRun = { id: newId(), automationId: a.id, name: a.name, startedAt: Date.now(), status: 'running', trigger };
    db.runs.push(run);
    a.lastRunAt = run.startedAt;
    save();
    emit();
    const finish = (status: AutomationRun['status'], extra: Partial<AutomationRun> = {}) => {
      Object.assign(run, { status, endedAt: Date.now() }, extra);
      procs.delete(run.id);
      save();
      emit();
      if (a.notify) notify(`${status === 'ok' ? '✓' : status === 'cancelled' ? '■' : '✕'} ${a.name}`, status === 'ok' ? run.excerpt?.slice(0, 120) || 'Done' : run.error || 'Failed');
      resolve();
    };
    if (!acc) return finish('fail', { error: 'Its account was removed.' });
    const cwd = a.cwd && fs.existsSync(a.cwd) ? a.cwd : getState().recentDirs[0] || process.cwd();
    const outDir = a.outputDir && a.outputDir.trim() ? a.outputDir : path.join(OUT_ROOT, slugify(a.name));
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, `${stamp()}${file ? '_' + path.basename(file).replace(/[^\w.-]+/g, '_') : ''}.md`);
    const now = new Date();
    const prompt = fill(a.prompt, {
      date: now.toISOString().slice(0, 10),
      time: now.toTimeString().slice(0, 5),
      file: file ?? '(no file: this run was not started by a new file)',
      filename: file ? path.basename(file) : '',
      folder: a.trigger.folder || cwd,
      cwd,
      output: outFile,
    });
    const cmd = headlessCommand(acc, a.access);
    let out = '';
    let err = '';
    let child: ChildProcess;
    try {
      child = spawn(cmd, { cwd, env: { ...buildEnv(acc), NO_COLOR: '1', FORCE_COLOR: '0' }, shell: true, windowsHide: true });
    } catch (e: any) {
      return finish('fail', { error: e.message });
    }
    procs.set(run.id, child);
    child.stdout?.on('data', (d) => (out += d.toString()));
    child.stderr?.on('data', (d) => (err += d.toString()));
    child.stdin?.on('error', () => {});
    child.stdin?.end(prompt);
    const timer = setTimeout(() => {
      run.error = `Timed out after ${a.timeoutMin ?? 20} min`;
      killTree(child);
    }, Math.max(1, a.timeoutMin ?? 20) * 60_000);
    child.on('error', (e) => {
      clearTimeout(timer);
      if (run.status === 'running') finish('fail', { error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (run.status !== 'running') return;
      const text = out.trim();
      const header = `<!-- Euphoria automation "${a.name}" · ${new Date(run.startedAt).toLocaleString()} · ${acc.name} · trigger: ${trigger} -->\n\n`;
      try {
        fs.writeFileSync(outFile, header + (text || '(no output)') + (err.trim() && code !== 0 ? `\n\n---\nstderr:\n${err.trim()}\n` : '') + '\n');
      } catch {}
      const cancelled = (run as any).cancelled;
      const excerpt = text.replace(/\s+/g, ' ').slice(0, 280);
      if (cancelled) finish('cancelled', { exitCode: code ?? undefined, outputFile: outFile, excerpt });
      else if (code === 0 && !run.error) finish('ok', { exitCode: 0, outputFile: outFile, excerpt });
      else finish('fail', { exitCode: code ?? undefined, outputFile: outFile, excerpt, error: run.error || err.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 300) || `Exited with code ${code}` });
    });
  });
}

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  } catch {
    child.kill();
  }
}

export function cancelRun(runId: string) {
  const r = db.runs.find((x) => x.id === runId);
  const child = procs.get(runId);
  if (r && child) {
    (r as any).cancelled = true;
    killTree(child);
  }
}

export function readOutput(runId: string) {
  const r = db.runs.find((x) => x.id === runId);
  if (!r?.outputFile) return '';
  try {
    return fs.readFileSync(r.outputFile, 'utf8');
  } catch {
    return '(output file was moved or deleted)';
  }
}

export function stopAutomations() {
  if (tickTimer) clearInterval(tickTimer);
  for (const w of watchers.values()) w.close();
  for (const c of procs.values()) killTree(c);
}

export const AUTOMATION_OUT_ROOT = OUT_ROOT;
