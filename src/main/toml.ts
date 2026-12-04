/**
 * Just enough TOML for Codex `[mcp_servers.*]` tables: read them, and write a
 * managed block without ever duplicating a table the user already has.
 */

export const BLOCK_START = '# >>> euphoria managed mcp (edit in Euphoria, not here) >>>';
export const BLOCK_END = '# <<< euphoria managed mcp <<<';

type Val = string | number | boolean | Val[] | { [k: string]: Val };

function parseValue(src: string): Val {
  let i = 0;
  const ws = () => {
    while (i < src.length && /[\s]/.test(src[i])) i++;
    // skip comments inside multi-line arrays
    if (src[i] === '#') {
      while (i < src.length && src[i] !== '\n') i++;
      ws();
    }
  };
  const val = (): Val => {
    ws();
    const c = src[i];
    if (c === '"') {
      if (src.startsWith('"""', i)) {
        const end = src.indexOf('"""', i + 3);
        const s = src.slice(i + 3, end);
        i = end + 3;
        return s.replace(/^\r?\n/, '');
      }
      i++;
      let out = '';
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') {
          const n = src[i + 1];
          const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' };
          if (n === 'u' || n === 'U') {
            const len = n === 'u' ? 4 : 8;
            out += String.fromCodePoint(parseInt(src.slice(i + 2, i + 2 + len), 16));
            i += 2 + len;
            continue;
          }
          out += map[n] ?? n;
          i += 2;
          continue;
        }
        out += src[i++];
      }
      i++;
      return out;
    }
    if (c === "'") {
      if (src.startsWith("'''", i)) {
        const end = src.indexOf("'''", i + 3);
        const s = src.slice(i + 3, end);
        i = end + 3;
        return s.replace(/^\r?\n/, '');
      }
      const end = src.indexOf("'", i + 1);
      const s = src.slice(i + 1, end);
      i = end + 1;
      return s;
    }
    if (c === '[') {
      i++;
      const arr: Val[] = [];
      ws();
      while (src[i] !== ']' && i < src.length) {
        arr.push(val());
        ws();
        if (src[i] === ',') i++;
        ws();
      }
      i++;
      return arr;
    }
    if (c === '{') {
      i++;
      const obj: Record<string, Val> = {};
      ws();
      while (src[i] !== '}' && i < src.length) {
        const k = key();
        ws();
        i++; // =
        obj[k] = val();
        ws();
        if (src[i] === ',') i++;
        ws();
      }
      i++;
      return obj;
    }
    const m = src.slice(i).match(/^[^,\]}\s#]+/);
    const tok = m ? m[0] : '';
    i += tok.length;
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    const n = Number(tok.replace(/_/g, ''));
    return Number.isNaN(n) ? tok : n;
  };
  const key = (): string => {
    ws();
    if (src[i] === '"' || src[i] === "'") return String(val());
    const m = src.slice(i).match(/^[A-Za-z0-9_\-]+/);
    const k = m ? m[0] : '';
    i += k.length;
    return k;
  };
  return val();
}

function splitHeader(h: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (const ch of h) {
    if (q) {
      if (ch === q) q = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '.') {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  parts.push(cur.trim());
  return parts;
}

function bracketDepth(s: string) {
  let d = 0;
  let q: string | null = null;
  let comment = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (comment) {
      if (ch === '\n') comment = false;
      continue;
    }
    if (q) {
      if (ch === '\\' && q === '"') i++;
      else if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '#') comment = true;
    else if (ch === '[' || ch === '{') d++;
    else if (ch === ']' || ch === '}') d--;
  }
  return d;
}

/** Parse every [mcp_servers.<name>] (and its sub-tables) in a config.toml. */
export function readMcpServers(text: string, opts: { skipManaged?: boolean } = {}): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, any>> = {};
  const lines = text.split(/\r?\n/);
  let table: string[] | null = null;
  let inManaged = false;
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const t = line.trim();
    if (t === BLOCK_START) inManaged = true;
    if (t === BLOCK_END) {
      inManaged = false;
      continue;
    }
    if (opts.skipManaged && inManaged) {
      table = null;
      continue;
    }
    if (!t || t.startsWith('#')) continue;
    const h = t.match(/^\[([^\[\]]+)\]\s*(#.*)?$/);
    if (h) {
      const parts = splitHeader(h[1]);
      table = parts[0] === 'mcp_servers' && parts.length >= 2 ? parts : null;
      if (table) {
        out[table[1]] ??= {};
      }
      continue;
    }
    if (/^\[\[/.test(t)) {
      table = null;
      continue;
    }
    if (!table) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const k = line.slice(0, eq).trim().replace(/^["']|["']$/g, '');
    let rhs = line.slice(eq + 1);
    while (bracketDepth(rhs) > 0 && li + 1 < lines.length) rhs += '\n' + lines[++li];
    let v: Val;
    try {
      v = parseValue(rhs.trim());
    } catch {
      continue;
    }
    let target: Record<string, any> = out[table[1]];
    for (const sub of table.slice(2)) target = target[sub] ??= {};
    target[k] = v;
  }
  return out;
}

/** Names of [mcp_servers.X] tables defined OUTSIDE the managed block. */
export function userMcpNames(text: string) {
  return new Set(Object.keys(readMcpServers(text, { skipManaged: true })));
}

function tomlString(s: string) {
  return JSON.stringify(s); // JSON escapes are valid TOML basic-string escapes
}

function tomlKey(k: string) {
  return /^[A-Za-z0-9_\-]+$/.test(k) ? k : tomlString(k);
}

function tomlValue(v: unknown): string | null {
  if (typeof v === 'string') return tomlString(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    const parts = v.map(tomlValue).filter((x): x is string => x !== null);
    return `[${parts.join(', ')}]`;
  }
  if (v && typeof v === 'object') {
    const parts = Object.entries(v)
      .map(([k, x]) => {
        const tv = tomlValue(x);
        return tv === null ? null : `${tomlKey(k)} = ${tv}`;
      })
      .filter(Boolean);
    return `{ ${parts.join(', ')} }`;
  }
  return null;
}

/** Convert a Claude-style MCP config to Codex fields. Returns null when Codex can't run it. */
export function claudeToCodex(cfg: Record<string, any>): Record<string, unknown> | null {
  const type = cfg.type ?? (cfg.url ? 'http' : 'stdio');
  if (type === 'stdio' || cfg.command) {
    if (!cfg.command) return null;
    const out: Record<string, unknown> = { command: cfg.command };
    if (Array.isArray(cfg.args) && cfg.args.length) out.args = cfg.args;
    if (cfg.env && Object.keys(cfg.env).length) out.env = cfg.env;
    return out;
  }
  if (type === 'http' || type === 'streamable-http') {
    if (!cfg.url) return null;
    const out: Record<string, unknown> = { url: cfg.url };
    if (cfg.headers && Object.keys(cfg.headers).length) out.http_headers = cfg.headers;
    return out;
  }
  return null; // sse and others: not supported by Codex
}

export function renderBlock(servers: Record<string, Record<string, unknown>>): string {
  const names = Object.keys(servers).sort();
  if (!names.length) return '';
  const lines = [BLOCK_START];
  for (const n of names) {
    lines.push(`[mcp_servers.${tomlKey(n)}]`);
    for (const [k, v] of Object.entries(servers[n])) {
      const tv = tomlValue(v);
      if (tv !== null) lines.push(`${tomlKey(k)} = ${tv}`);
    }
    lines.push('');
  }
  lines.push(BLOCK_END);
  return lines.join('\n');
}

/** Replace (or append / remove) the managed block, leaving everything else byte-identical. */
export function replaceBlock(text: string, block: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const b = block.replace(/\n/g, eol);
  const s = text.indexOf(BLOCK_START);
  const e = text.indexOf(BLOCK_END);
  if (s >= 0 && e > s) {
    let before = text.slice(0, s);
    let after = text.slice(e + BLOCK_END.length);
    if (!b) {
      before = before.replace(/(\r?\n)+$/, eol);
      after = after.replace(/^(\r?\n)+/, '');
      return before + after;
    }
    return before + b + after;
  }
  if (!b) return text;
  const sep = text.length === 0 ? '' : text.endsWith(eol + eol) ? '' : text.endsWith(eol) ? eol : eol + eol;
  return text + sep + b + eol;
}
