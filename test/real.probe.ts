// Manual probe (not part of npm test): parse real local data read-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readMcpServers } from '../src/main/toml';
import { Watcher } from '../src/main/watcher';

const cfg = fs.readFileSync(path.join(os.homedir(), '.codex', 'config.toml'), 'utf8');
const m = readMcpServers(cfg);
console.log('codex mcp:', Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Object.keys(v)])));

const w = new Watcher(() => {});
const accs: any[] = [
  { id: 'c3', name: 'acc3', agent: 'claude', configDir: path.join(os.homedir(), '.claude-account3'), shareSkills: true, shareMcp: true, color: '', createdAt: 0 },
  { id: 'cx', name: 'codex', agent: 'codex', configDir: path.join(os.homedir(), '.codex'), shareSkills: true, shareMcp: true, color: '', createdAt: 0 },
];
w.setAccounts(accs);
setTimeout(() => {
  const s = w.summaries();
  console.log('sessions:', s.length);
  for (const x of s.slice(0, 6)) console.log(x.agent, x.title.slice(0, 50), '| ok', x.ok, 'fail', x.fail, 'run', x.running, '| tok', x.tokens, '| recent', x.recent.map((r) => r.label + ':' + r.status).slice(-4).join(' '));
  const cx = s.find((x) => x.agent === 'codex');
  if (cx) {
    const ss = w.session(cx.key)!;
    const t = ss.turns[ss.turns.length - 1];
    console.log('codex last turn:', t.prompt.slice(0, 60), t.nodes.length, 'nodes; steps', [...new Set(t.nodes.map((n) => n.step))].length);
    console.log(t.nodes.slice(0, 6).map((n) => `${n.kind}:${n.label}:${n.status}:${(n.detail ?? '').slice(0, 40)}`).join('\n'));
  }
  console.log('usage acc3', w.usageToday('c3'), 'codex', w.usageToday('cx'));
  w.stop();
  process.exit(0);
}, 6000);
