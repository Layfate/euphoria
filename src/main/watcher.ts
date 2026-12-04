/**
 * Live workflow from LOCAL session logs only. Nothing here calls an API,
 * so watching costs 0 tokens.
 *   Claude: <config>/projects/<project>/<session>.jsonl
 *   Codex : <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Account, ActivityEvent, NodeStatus, WfNode, WfSession, WfSessionSummary, WfTurn } from '../shared/types';
import { isClaudeLike, logsDir } from './accounts';

const MAX_TURNS = 80;
const WINDOW_MS = 36 * 3600_000;

interface FileState {
  key: string;
  account: Account;
  offset: number;
  partial: string;
  session: WfSession;
  pending: Map<string, WfNode>;
  stepKey: string;
  step: number;
  seenUsage: Set<string>;
  tokensToday: number;
  openCalls: Map<string, { node: WfNode; itemsSince: number }>;
  itemCounter: number;
}

const clip = (s: unknown, n: number) => {
  const t = typeof s === 'string' ? s : s == null ? '' : JSON.stringify(s);
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
};

const isToday = (ts: number) => {
  const d = new Date(ts);
  const n = new Date();
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
};

export function summarizeToolInput(name: string, input: any): string {
  if (!input || typeof input !== 'object') return clip(input, 160);
  const pick =
    input.file_path ?? input.path ?? input.notebook_path ?? input.command ?? input.pattern ?? input.query ?? input.url ?? input.description ?? input.prompt ?? input.skill;
  if (pick) {
    const base = typeof pick === 'string' && /[\\/]/.test(pick) && !/\s/.test(pick) && pick.length > 60 ? '…' + pick.slice(-58) : pick;
    return clip(base, 160);
  }
  return clip(input, 160);
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((c: any) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : ''))
      .filter(Boolean)
      .join('\n');
  return '';
}

function cleanPrompt(s: string) {
  return s
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/g, '$1 ')
    .replace(/<command-args>([\s\S]*?)<\/command-args>/g, '$1')
    .replace(/<local-command-std(out|err)>[\s\S]*?<\/local-command-std(out|err)>/g, '')
    .trim();
}

export class Watcher {
  private files = new Map<string, FileState>();
  private watchers: fs.FSWatcher[] = [];
  private dirty = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private activity: ActivityEvent[] = [];
  private accounts: Account[] = [];
  private reading = new Map<string, Promise<void>>();

  constructor(private emit: (changed: string[], summaries: WfSessionSummary[], activity: ActivityEvent[]) => void) {}

  setAccounts(accs: Account[]) {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    const keep = new Set(accs.map((a) => a.id));
    for (const [k, f] of this.files) if (!keep.has(f.account.id)) this.files.delete(k);
    this.accounts = accs.filter((a) => logsDir(a));
    for (const a of this.accounts) {
      const dir = logsDir(a)!;
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch {}
      try {
        const w = fs.watch(dir, { recursive: true }, (_ev, file) => {
          if (!file || !String(file).endsWith('.jsonl')) return;
          const full = path.join(dir, String(file));
          if (/[\\/]subagents[\\/]/i.test(full)) return;
          this.touch(a, full);
        });
        w.on('error', () => {});
        this.watchers.push(w);
      } catch {}
      this.scan(a);
    }
    if (!this.pollTimer) this.pollTimer = setInterval(() => this.poll(), 2000);
  }

  stop() {
    for (const w of this.watchers) w.close();
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  /** Initial / periodic sweep for recently modified logs (fs.watch can miss events). */
  private scan(a: Account) {
    const dir = logsDir(a)!;
    const cutoff = Date.now() - WINDOW_MS;
    const walk = (d: string, depth: number) => {
      let ents: fs.Dirent[] = [];
      try {
        ents = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          if (depth < 4 && e.name !== 'subagents' && e.name !== 'tool-results') walk(p, depth + 1);
        } else if (e.name.endsWith('.jsonl')) {
          try {
            const st = fs.statSync(p);
            if (st.mtimeMs >= cutoff) this.touch(a, p);
          } catch {}
        }
      }
    };
    walk(dir, 0);
  }

  private pollCount = 0;
  private poll() {
    // cheap: re-stat the files we know; full rescan every 30 s
    for (const f of this.files.values()) {
      try {
        const st = fs.statSync(f.key);
        if (st.size !== f.offset) this.touch(f.account, f.key);
      } catch {}
    }
    if (++this.pollCount % 15 === 0) for (const a of this.accounts) this.scan(a);
  }

  private touch(a: Account, file: string) {
    const prev = this.reading.get(file) ?? Promise.resolve();
    const next = prev.then(() => this.read(a, file)).catch(() => {});
    this.reading.set(file, next);
  }

  private async read(a: Account, file: string) {
    let fst = this.files.get(file);
    let size = 0;
    try {
      size = (await fs.promises.stat(file)).size;
    } catch {
      return;
    }
    if (!fst) {
      fst = {
        key: file,
        account: a,
        offset: 0,
        partial: '',
        pending: new Map(),
        stepKey: '',
        step: 0,
        seenUsage: new Set(),
        tokensToday: 0,
        openCalls: new Map(),
        itemCounter: 0,
        session: {
          key: file,
          sessionId: path.basename(file, '.jsonl'),
          accountId: a.id,
          agent: a.agent,
          cwd: '',
          title: '',
          start: 0,
          updated: 0,
          turns: [],
          tokens: 0,
        },
      };
      this.files.set(file, fst);
    }
    if (size < fst.offset) {
      // file was rewritten: start over
      this.files.delete(file);
      return this.read(a, file);
    }
    if (size === fst.offset) return;
    const fh = await fs.promises.open(file, 'r');
    try {
      const len = size - fst.offset;
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, fst.offset);
      fst.offset = size;
      const text = fst.partial + buf.toString('utf8');
      const lines = text.split('\n');
      fst.partial = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let d: any;
        try {
          d = JSON.parse(line);
        } catch {
          continue;
        }
        if (isClaudeLike(a)) this.claudeLine(fst, d);
        else if (a.agent === 'codex') this.codexLine(fst, d);
      }
    } finally {
      await fh.close();
    }
    const s = fst.session;
    if (s.turns.length > MAX_TURNS) s.turns.splice(0, s.turns.length - MAX_TURNS);
    if (!s.turns.length && !s.title) return; // nothing interesting yet
    this.dirty.add(file);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 150);
  }

  private flush() {
    this.flushTimer = null;
    const changed = [...this.dirty];
    this.dirty.clear();
    this.emit(changed, this.summaries(), this.activity.slice(-150));
  }

  private push(fst: FileState, label: string, status: ActivityEvent['status'], ts: number) {
    this.activity.push({ key: fst.key, accountId: fst.account.id, ts, label, status });
    if (this.activity.length > 400) this.activity.splice(0, this.activity.length - 300);
  }

  private curTurn(fst: FileState, ts: number, prompt = ''): WfTurn {
    const s = fst.session;
    let t = s.turns[s.turns.length - 1];
    if (!t) {
      t = { id: `${s.sessionId}:0`, prompt: prompt || '(continued session)', start: ts, nodes: [], done: false };
      t.nodes.push({ id: `${t.id}:p`, kind: 'prompt', label: clip(t.prompt, 90), detail: t.prompt.slice(0, 2000), status: 'ok', start: ts, end: ts, step: -1 });
      s.turns.push(t);
    }
    return t;
  }

  private newTurn(fst: FileState, ts: number, prompt: string) {
    const s = fst.session;
    const last = s.turns[s.turns.length - 1];
    if (last && !last.done) this.closeTurn(fst, last, ts);
    const t: WfTurn = { id: `${s.sessionId}:${s.turns.length}:${ts}`, prompt, start: ts, nodes: [], done: false };
    t.nodes.push({ id: `${t.id}:p`, kind: 'prompt', label: clip(prompt, 90), detail: prompt.slice(0, 2000), status: 'ok', start: ts, end: ts, step: -1 });
    s.turns.push(t);
    fst.step = 0;
    fst.stepKey = '';
    if (prompt) {
      if (!s.title) s.title = clip(prompt, 70);
      this.push(fst, clip(prompt, 80), 'prompt', ts);
    }
    return t;
  }

  private closeTurn(fst: FileState, t: WfTurn, ts: number) {
    t.done = true;
    t.end = ts;
    for (const n of t.nodes) if (n.status === 'running') n.status = 'ok';
    fst.pending.clear();
  }

  private setReply(fst: FileState, t: WfTurn, text: string, ts: number) {
    let r = t.nodes.find((n) => n.kind === 'reply');
    if (!r) {
      r = { id: `${t.id}:r`, kind: 'reply', label: '', status: 'ok', start: ts, step: 1e9 };
      t.nodes.push(r);
    } else {
      // keep the reply as the last node
      t.nodes.splice(t.nodes.indexOf(r), 1);
      t.nodes.push(r);
    }
    r.label = clip(text, 90);
    r.detail = text.slice(0, 2000);
    r.end = ts;
  }

  private addTool(fst: FileState, t: WfTurn, node: WfNode, ts: number) {
    t.nodes.push(node);
    // keep reply at the end
    const r = t.nodes.find((n) => n.kind === 'reply');
    if (r) {
      t.nodes.splice(t.nodes.indexOf(r), 1);
      t.nodes.push(r);
    }
    t.done = false;
    t.end = undefined;
    if (node.status !== 'running') this.push(fst, `${node.label} ${node.detail ?? ''}`.trim(), node.status, ts);
  }

  /* ---------- Claude ---------- */

  private claudeLine(fst: FileState, d: any) {
    const s = fst.session;
    const ts = d.timestamp ? Date.parse(d.timestamp) : Date.now();
    if (d.cwd && !s.cwd) s.cwd = d.cwd;
    if (d.sessionId && s.sessionId !== d.sessionId && !s.start) s.sessionId = d.sessionId;
    if (d.type === 'ai-title' || d.type === 'summary') {
      const t = d.aiTitle ?? d.title ?? d.summary;
      if (typeof t === 'string' && t.trim()) s.title = clip(t, 70);
      return;
    }
    if (d.type !== 'user' && d.type !== 'assistant') return;
    if (!s.start) s.start = ts;
    s.updated = Math.max(s.updated, ts);
    const m = d.message ?? {};
    const content = m.content;
    const side = !!d.isSidechain;

    if (d.type === 'user') {
      if (Array.isArray(content) && content.some((c: any) => c?.type === 'tool_result')) {
        for (const c of content) {
          if (c?.type !== 'tool_result') continue;
          const node = fst.pending.get(c.tool_use_id);
          if (!node) continue;
          fst.pending.delete(c.tool_use_id);
          node.status = c.is_error ? 'fail' : 'ok';
          node.end = ts;
          node.result = clip(toolResultText(c.content), 600);
          this.push(fst, `${node.label} ${node.detail ?? ''}`.trim(), node.status, ts);
        }
        return;
      }
      if (d.isMeta || side) return;
      const text = cleanPrompt(typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n') : '');
      if (!text) return;
      this.newTurn(fst, ts, text);
      return;
    }

    // assistant
    if (m.usage && m.id && !fst.seenUsage.has(m.id)) {
      fst.seenUsage.add(m.id);
      const u = m.usage;
      const n = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      s.tokens += n;
      if (isToday(ts)) fst.tokensToday += n;
    }
    if (!Array.isArray(content)) return;
    const t = this.curTurn(fst, ts);
    const key = m.id ?? d.uuid;
    if (key !== fst.stepKey) {
      fst.stepKey = key;
      fst.step++;
    }
    for (const c of content) {
      if (c?.type === 'tool_use') {
        const node: WfNode = {
          id: c.id,
          kind: 'tool',
          label: c.name?.startsWith('mcp__') ? c.name.split('__').slice(1).join(' · ') : c.name,
          detail: summarizeToolInput(c.name, c.input),
          status: 'running',
          start: ts,
          step: fst.step,
          sidechain: side,
        };
        fst.pending.set(c.id, node);
        this.addTool(fst, t, node, ts);
      } else if (c?.type === 'text' && !side && c.text?.trim()) {
        this.setReply(fst, t, c.text, ts);
      }
    }
    if (m.stop_reason === 'end_turn' && !side && fst.pending.size === 0) this.closeTurn(fst, t, ts);
  }

  /* ---------- Codex ---------- */

  private codexLine(fst: FileState, d: any) {
    const s = fst.session;
    const p = d.payload ?? {};
    const ts = d.timestamp ? Date.parse(d.timestamp) : Date.now();
    if (d.type === 'session_meta') {
      s.sessionId = p.id ?? p.session_id ?? s.sessionId;
      s.cwd = p.cwd ?? s.cwd;
      s.start = p.timestamp ? Date.parse(p.timestamp) : ts;
      s.updated = Math.max(s.updated, s.start);
      return;
    }
    if (d.type === 'turn_context') {
      if (p.cwd) s.cwd = p.cwd;
      return;
    }
    if (!s.start) s.start = ts;
    s.updated = Math.max(s.updated, ts);

    if (d.type === 'event_msg') {
      if (p.type === 'task_started') {
        this.newTurn(fst, ts, '');
        return;
      }
      if (p.type === 'task_complete' || p.type === 'turn_aborted') {
        const t = s.turns[s.turns.length - 1];
        if (t) {
          for (const oc of fst.openCalls.values()) this.dropPlaceholder(t, oc.node);
          fst.openCalls.clear();
          this.closeTurn(fst, t, ts);
          if (p.type === 'turn_aborted') t.nodes.forEach((n) => n.status === 'running' && (n.status = 'fail'));
        }
        return;
      }
      if (p.type === 'token_count') {
        const n = p.info?.last_token_usage?.total_tokens ?? 0;
        if (n) {
          s.tokens += n;
          if (isToday(ts)) fst.tokensToday += n;
        }
        return;
      }
      if (p.type === 'item_completed' && p.item) {
        this.codexItem(fst, p.item, p.started_at_ms ? Number(p.started_at_ms) : ts, p.completed_at_ms ? Number(p.completed_at_ms) : ts);
      }
      return;
    }

    if (d.type === 'response_item') {
      const t = s.turns[s.turns.length - 1] ?? this.curTurn(fst, ts);
      if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        if (!p.call_id) return;
        let args: any = p.arguments ?? p.input;
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch {}
        }
        fst.step++;
        const node: WfNode = {
          id: `call:${p.call_id}`,
          kind: 'tool',
          label: p.name ?? 'tool',
          detail: typeof args === 'string' ? clip(args.replace(/^\/\/.*\n/, ''), 160) : summarizeToolInput(p.name, args),
          status: 'running',
          start: ts,
          step: fst.step,
        };
        fst.openCalls.set(p.call_id, { node, itemsSince: fst.itemCounter });
        this.addTool(fst, t, node, ts);
        return;
      }
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const oc = fst.openCalls.get(p.call_id);
        if (!oc) return;
        fst.openCalls.delete(p.call_id);
        const out = typeof p.output === 'string' ? p.output : toolResultText(p.output?.content ?? p.output);
        if (fst.itemCounter > oc.itemsSince) {
          // its work already shows as item nodes: drop the placeholder
          this.dropPlaceholder(t, oc.node);
        } else {
          const failed = /exit(?:ed)? (?:with )?code:?\s*[1-9]|"success"\s*:\s*false|\berror\b:/i.test(out.slice(0, 400));
          oc.node.status = failed ? 'fail' : 'ok';
          oc.node.end = ts;
          oc.node.result = clip(out, 600);
          this.push(fst, `${oc.node.label} ${oc.node.detail ?? ''}`.trim(), oc.node.status, ts);
        }
      }
    }
  }

  private dropPlaceholder(t: WfTurn, node: WfNode) {
    const i = t.nodes.indexOf(node);
    if (i >= 0 && node.status === 'running') t.nodes.splice(i, 1);
  }

  private codexItem(fst: FileState, it: any, start: number, end: number) {
    const s = fst.session;
    const type = it.type;
    if (type === 'Reasoning') return;
    if (type === 'UserMessage') {
      const text = cleanPrompt(
        Array.isArray(it.content) ? it.content.map((c: any) => c?.text ?? '').join('\n') : typeof it.content === 'string' ? it.content : '',
      );
      if (!text) return;
      let t = s.turns[s.turns.length - 1];
      if (!t || t.done || (t.prompt && t.nodes.length > 1)) t = this.newTurn(fst, start, text);
      t.prompt = text;
      const pn = t.nodes[0];
      pn.label = clip(text, 90);
      pn.detail = text.slice(0, 2000);
      if (!s.title) s.title = clip(text, 70);
      this.push(fst, clip(text, 80), 'prompt', start);
      return;
    }
    const t = s.turns[s.turns.length - 1] ?? this.curTurn(fst, start);
    if (type === 'AgentMessage') {
      const text = Array.isArray(it.content) ? it.content.map((c: any) => c?.text ?? '').join('\n') : String(it.content ?? '');
      if (text.trim()) this.setReply(fst, t, text, end);
      return;
    }
    fst.itemCounter++;
    // the step of the call this item belongs to (parallel commands share a column)
    let step = fst.step;
    const open = [...fst.openCalls.values()];
    if (open.length) step = open[open.length - 1].node.step;
    let label = type;
    let detail = '';
    let status: NodeStatus = 'ok';
    if (type === 'CommandExecution') {
      const pc = Array.isArray(it.parsed_cmd) ? it.parsed_cmd[0] : null;
      label = pc?.type && pc.type !== 'unknown' ? `shell · ${pc.type}` : 'shell';
      detail = clip(pc?.cmd ?? (Array.isArray(it.command) ? it.command[it.command.length - 1] : it.command), 160);
      const code = Number(it.exit_code ?? 0);
      status = code !== 0 || it.status === 'failed' ? 'fail' : 'ok';
    } else if (type === 'Extension') {
      label = it.kind ?? 'extension';
      detail = clip(it.query ?? it.action?.query ?? '', 160);
    } else if (type === 'FileChange' || type === 'PatchApply') {
      label = 'edit';
      const ch = it.changes ?? it.files;
      detail = clip(Array.isArray(ch) ? ch.map((c: any) => c?.path ?? c).join(', ') : ch ? Object.keys(ch).join(', ') : '', 160);
      status = it.status === 'failed' ? 'fail' : 'ok';
    } else if (type === 'McpToolCall') {
      label = `${it.server ?? 'mcp'} · ${it.tool ?? ''}`;
      detail = clip(it.arguments ?? '', 160);
      status = it.status === 'failed' || it.error ? 'fail' : 'ok';
    } else {
      detail = clip(it.query ?? it.command ?? it.path ?? '', 160);
      if (it.status === 'failed' || it.error) status = 'fail';
    }
    const node: WfNode = {
      id: it.id ?? `item:${fst.itemCounter}`,
      kind: 'tool',
      label,
      detail,
      status,
      start,
      end,
      step,
      result: clip(it.aggregated_output ?? it.error ?? '', 600) || undefined,
    };
    this.addTool(fst, t, node, end);
  }

  /* ---------- queries ---------- */

  summaries(): WfSessionSummary[] {
    const out: WfSessionSummary[] = [];
    for (const f of this.files.values()) {
      const s = f.session;
      if (!s.turns.length) continue;
      let ok = 0,
        fail = 0,
        running = 0;
      for (const t of s.turns)
        for (const n of t.nodes) {
          if (n.kind !== 'tool') continue;
          if (n.status === 'ok') ok++;
          else if (n.status === 'fail') fail++;
          else running++;
        }
      const last = s.turns[s.turns.length - 1];
      const recent = last.nodes.filter((n) => n.kind === 'tool').slice(-10).map((n) => ({ label: n.label, status: n.status }));
      out.push({
        key: s.key,
        sessionId: s.sessionId,
        accountId: s.accountId,
        agent: s.agent,
        cwd: s.cwd,
        title: s.title || '(untitled)',
        start: s.start,
        updated: s.updated,
        ok,
        fail,
        running,
        tokens: s.tokens,
        recent,
        lastPrompt: clip(last.prompt, 120),
        turnDone: last.done,
      });
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  session(key: string): WfSession | null {
    return this.files.get(key)?.session ?? null;
  }

  activityLog() {
    return this.activity.slice(-150);
  }

  usageToday(accountId: string) {
    let tokens = 0,
      sessions = 0;
    for (const f of this.files.values()) {
      if (f.account.id !== accountId) continue;
      tokens += f.tokensToday;
      if (f.session.updated && isToday(f.session.updated) && f.session.turns.length) sessions++;
    }
    return { tokens, sessions };
  }
}
