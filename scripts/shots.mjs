// Dev only: scripted screenshots of every panel, against a sandbox home.
//   node scripts/shots.mjs --home <empty dir> --out <dir> [--exe <Euphoria.exe>] [--steps steps.json] [--keep]
// steps.json: [[name, js, waitMs?], ...]. Drives the page over WebView2's DevTools protocol.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const home = arg('home');
const out = path.resolve(arg('out', 'shots'));
const exe = path.resolve(arg('exe', 'src-tauri/target/debug/Euphoria.exe'));
if (!home) throw new Error('--home <sandbox dir> is required (never the real home)');
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(out, { recursive: true });

const nav = (label) => `[...document.querySelectorAll('.nav')].find(b => b.title === ${JSON.stringify(label)})?.click()`;
let steps = [
  ['01-welcome', '1'],
  ['02-agents', `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));${nav('AI Agents')}`],
  ['03-terminals-empty', nav('Terminals')],
  ['04-newtab', `[...document.querySelectorAll('.ql')].pop()?.click()`],
  ['05-terminal', `[...document.querySelectorAll('.modal-foot .btn-primary')].pop()?.click()`, 3500],
  ['06-workflow', nav('Workflow'), 1500],
  ['07-skills', nav('Skills')],
  ['08-plugins', nav('Plugins')],
  ['09-mcp', nav('MCP')],
  ['10-env', nav('Env & Secrets')],
  ['11-library', nav('UI Library'), 1500],
  ['12-settings', nav('Settings')],
];
if (arg('steps')) steps = JSON.parse(fs.readFileSync(arg('steps'), 'utf8'));

const port = 9300 + Math.floor(Math.random() * 600);
const child = spawn(exe, [], {
  env: {
    ...process.env,
    EUPHORIA_USER_HOME: home,
    EUPHORIA_HOME: path.join(home, '.euphoria'),
    EUPHORIA_SHOTS: '1',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(500);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    target = list.find((t) => t.type === 'page');
  } catch {}
}
if (!target) {
  child.kill();
  throw new Error('no DevTools target (did the app start?)');
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

await sleep(2500);
for (const [name, js, wait] of steps) {
  const r = await cdp('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) console.error('step failed', name, r.result.exceptionDetails.text);
  else if (r.result?.result?.value !== undefined && name.startsWith('eval')) console.log(name, JSON.stringify(r.result.result.value));
  await sleep(wait ?? 900);
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(shot.result.data, 'base64'));
}
ws.close();
if (!process.argv.includes('--keep')) child.kill();
console.log(`shots in ${out}`);
