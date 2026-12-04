import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const SB = process.env.EUPHORIA_USER_HOME!;
assert.ok(/scratchpad/i.test(SB));
process.env.EUPHORIA_HOME = path.join(SB, '.euphoria-auto');
const bin = path.join(SB, 'bin');
fs.mkdirSync(bin, { recursive: true });
// stand-in CLI: prints its args and echoes the prompt from stdin
fs.writeFileSync(path.join(bin, 'fakeclaude.cmd'), '@echo off\r\necho ARGS: %*\r\nmore\r\n');
fs.writeFileSync(path.join(bin, 'slowclaude.cmd'), '@echo off\r\nping -n 30 127.0.0.1 > nul\r\necho done\r\n');
const inbox = path.join(SB, 'inbox');
fs.mkdirSync(inbox, { recursive: true });
fs.writeFileSync(path.join(inbox, 'old.pdf'), 'old');

(async () => {
  const store = await import('../src/main/store');
  const acc = await import('../src/main/accounts');
  const auto = await import('../src/main/automations');
  store.loadState();
  const a = acc.addAccount({ name: 'Fake', agent: 'claude', configDir: path.join(SB, '.claude-fake'), command: path.join(bin, 'fakeclaude.cmd') });
  const slow = acc.addAccount({ name: 'Slow', agent: 'claude', configDir: path.join(SB, '.claude-slow'), command: path.join(bin, 'slowclaude.cmd') });
  let updates = 0;
  const notes: string[] = [];
  auto.loadAutomations(() => updates++, (t, b) => notes.push(`${t}: ${b}`));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // manual run
  const m = auto.saveAutomation({ name: 'Manual one', accountId: a.id, cwd: SB, prompt: 'Hello on {{date}} in {{folder}}', trigger: { kind: 'manual' }, access: 'edit' } as any);
  await auto.runAutomation(m.id, 'manual');
  let L = auto.listAutomations();
  let run = L.runs.find((r) => r.automationId === m.id)!;
  console.log('manual:', run.status, '|', run.excerpt?.slice(0, 120));
  assert.equal(run.status, 'ok');
  assert.match(run.excerpt!, /ARGS: -p --output-format text --permission-mode acceptEdits/);
  assert.match(run.excerpt!, /Hello on \d{4}-\d\d-\d\d/);
  assert.ok(fs.readFileSync(run.outputFile!, 'utf8').includes('Hello on'));

  // folder trigger: existing file skipped, new file processed once
  const f = auto.saveAutomation({ name: 'Inbox', accountId: a.id, cwd: SB, prompt: 'New file: {{file}}', trigger: { kind: 'folder', folder: inbox, pattern: '*.pdf' }, access: 'read' } as any);
  await wait(500);
  fs.writeFileSync(path.join(inbox, 'invoice-42.pdf'), 'x');
  fs.writeFileSync(path.join(inbox, 'notes.txt'), 'ignored by pattern');
  for (let i = 0; i < 40 && !auto.listAutomations().runs.some((r) => r.automationId === f.id && r.status !== 'running'); i++) await wait(250);
  L = auto.listAutomations();
  const fr = L.runs.filter((r) => r.automationId === f.id);
  console.log('folder runs:', fr.map((r) => `${r.trigger}:${r.status}`).join(', '));
  assert.equal(fr.length, 1);
  assert.equal(fr[0].trigger, 'file: invoice-42.pdf');
  assert.match(fr[0].excerpt!, /New file: .*invoice-42\.pdf/);
  assert.match(fr[0].excerpt!, /ARGS: -p --output-format text\s*$|ARGS: -p --output-format text /);

  // cancel
  const s = auto.saveAutomation({ name: 'Slow', accountId: slow.id, cwd: SB, prompt: 'x', trigger: { kind: 'manual' }, access: 'read' } as any);
  const p = auto.runAutomation(s.id, 'manual');
  await wait(1500);
  const live = auto.listAutomations().runs.find((r) => r.automationId === s.id && r.status === 'running')!;
  assert.ok(live, 'slow run is live');
  auto.cancelRun(live.id);
  await p;
  const sr = auto.listAutomations().runs.find((r) => r.id === live.id)!;
  console.log('cancel:', sr.status, fmt(sr));
  assert.equal(sr.status, 'cancelled');

  // schedules
  const d = auto.saveAutomation({ name: 'Daily', accountId: a.id, cwd: SB, prompt: 'x', trigger: { kind: 'weekly', day: 1, time: '09:00' }, access: 'read' } as any);
  const nr = auto.listAutomations().automations.find((x) => x.id === d.id)!.nextRun!;
  console.log('weekly next:', new Date(nr).toString());
  assert.equal(new Date(nr).getDay(), 1);
  assert.equal(new Date(nr).getHours(), 9);
  console.log('notifications:', notes.length, '| updates:', updates);
  auto.stopAutomations();
  console.log('\nAUTOMATION CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
function fmt(r: any) { return r.endedAt ? `${r.endedAt - r.startedAt}ms` : ''; }
