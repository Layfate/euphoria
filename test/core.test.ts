import test from 'node:test';
import assert from 'node:assert/strict';
import { readMcpServers, renderBlock, replaceBlock, userMcpNames, claudeToCodex, BLOCK_START } from '../src/main/toml';
import { parseEnv } from '../src/main/store';
import { frontmatter } from '../src/main/hub';

const CFG = `model = "x"

[mcp_servers.blender]
command = "uvx"
args = ["blender-mcp", '--flag']

[mcp_servers.blender.env]
FOO = "bar"

[mcp_servers."my server"]
url = "https://example.com/mcp"
http_headers = { Authorization = "Bearer \\u0041" }

[projects.'c:\\users\\me']
trust_level = "trusted"

[mcp_servers.multi]
command = "node"
args = [
  "a", # comment
  "b",
]
`;

test('reads codex mcp tables', () => {
  const m = readMcpServers(CFG);
  assert.deepEqual(m.blender, { command: 'uvx', args: ['blender-mcp', '--flag'], env: { FOO: 'bar' } });
  assert.equal((m['my server'] as any).url, 'https://example.com/mcp');
  assert.deepEqual((m['my server'] as any).http_headers, { Authorization: 'Bearer A' });
  assert.deepEqual((m.multi as any).args, ['a', 'b']);
  assert.equal(Object.keys(m).length, 3);
});

test('managed block round trip never duplicates user tables', () => {
  const block = renderBlock({ supabase: claudeToCodex({ type: 'http', url: 'https://mcp.supabase.com/mcp' })!, x: claudeToCodex({ command: 'npx', args: ['-y', 'x'], env: { A: '1' } })! });
  const once = replaceBlock(CFG, block);
  assert.ok(once.startsWith(CFG));
  const twice = replaceBlock(once, block);
  assert.equal(once, twice);
  const all = readMcpServers(once);
  assert.deepEqual(all.x, { command: 'npx', args: ['-y', 'x'], env: { A: '1' } });
  assert.deepEqual([...userMcpNames(once)].sort(), ['blender', 'multi', 'my server']);
  const removed = replaceBlock(once, '');
  assert.ok(!removed.includes(BLOCK_START));
  assert.equal(removed.trimEnd(), CFG.trimEnd());
});

test('crlf files keep crlf', () => {
  const crlf = CFG.replace(/\n/g, '\r\n');
  const out = replaceBlock(crlf, renderBlock({ a: { command: 'a' } }));
  assert.ok(!/[^\r]\n/.test(out));
});

test('sse servers are skipped for codex', () => {
  assert.equal(claudeToCodex({ type: 'sse', url: 'http://x' }), null);
});

test('env parsing', () => {
  const e = parseEnv('# c\nA=1\nexport B="two words"\nC=x # trailing\nD=\'lit#eral\'\nbad line\n');
  assert.deepEqual(e, { A: '1', B: 'two words', C: 'x', D: 'lit#eral' });
});

test('skill frontmatter', () => {
  assert.deepEqual(frontmatter('---\nname: a\ndescription: >\n  multi\n  line\n---\nbody'), { name: 'a', description: 'multi line' });
});

/* ---------- Env & Secrets ---------- */
import { setEnvLine, looksSecret } from '../src/main/env';

test('setEnvLine replaces, appends, removes and keeps comments', () => {
  const src = '# shared\nA=1\nexport B=two # note\n\nC="x y"\n';
  assert.equal(setEnvLine(src, 'A', '9'), '# shared\nA=9\nexport B=two # note\n\nC="x y"\n');
  assert.equal(setEnvLine(src, 'B', null), '# shared\nA=1\n\nC="x y"\n');
  assert.equal(setEnvLine(src, 'D', 'has space'), '# shared\nA=1\nexport B=two # note\n\nC="x y"\nD="has space"\n');
  const crlf = setEnvLine('A=1\r\nB=2\r\n', 'B', 'q"uote');
  assert.equal(crlf, 'A=1\r\nB="q\\"uote"\r\n');
  assert.deepEqual(parseEnv(crlf), { A: '1', B: 'q"uote' });
  // a value with # or spaces survives a round trip
  assert.deepEqual(parseEnv(setEnvLine('', 'U', 'http://x/#frag')), { U: 'http://x/#frag' });
  // dots in names are literal, not regex wildcards
  assert.equal(setEnvLine('AxB=1\nA.B=2\n', 'A.B', null), 'AxB=1\n');
});

test('looksSecret flags credential-like names only', () => {
  for (const k of ['GITHUB_TOKEN', 'OPENROUTER_API_KEY', 'DB_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'FIGMA_PAT', 'SESSION_COOKIE']) assert.ok(looksSecret(k), k);
  for (const k of ['DATABASE_URL', 'NODE_ENV', 'PORT', 'EDITOR', 'PATH']) assert.ok(!looksSecret(k), k);
});
