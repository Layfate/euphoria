// Integration probe: run with USERPROFILE pointing at a throwaway sandbox home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const H = os.homedir();
assert.ok(/scratchpad/i.test(H), 'refusing to run outside a sandbox home: ' + H);
const w = (p: string, s: string) => { fs.mkdirSync(path.dirname(path.join(H, p)), { recursive: true }); fs.writeFileSync(path.join(H, p), s); };
const skill = (n: string, d = 'desc') => `---\nname: ${n}\ndescription: ${d}\n---\nbody ${n}\n`;

// fake accounts
w('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'px@mk': true } }));
w('.claude/.credentials.json', '{}');
w('.claude.json', JSON.stringify({ oauthAccount: { emailAddress: 'main@example.com' }, mcpServers: { blender: { type: 'stdio', command: 'uvx', args: ['blender-mcp'], env: {} } }, other: 1 }));
w('.claude/skills/alpha/SKILL.md', skill('alpha'));
w('.claude/skills/shared/SKILL.md', skill('shared'));
w('.claude/skills/synced/x/SKILL.md', skill('cloud'));
w('.claude/plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'px@mk': [{ scope: 'user', installPath: path.join(H, '.claude/plugins/cache/mk/px/1.0'), version: '1.0' }] } }));
w('.claude/plugins/known_marketplaces.json', JSON.stringify({ mk: { source: { source: 'github', repo: 'a/b' }, installLocation: path.join(H, '.claude/plugins/marketplaces/mk') } }));
w('.claude-account2/settings.json', '{}');
w('.claude-account2/.claude.json', JSON.stringify({ mcpServers: { mobbin: { type: 'http', url: 'https://mobbin.example/mcp' }, blender: { type: 'stdio', command: 'uvx', args: ['blender-mcp'] } } }));
w('.claude-account2/skills/beta/SKILL.md', skill('beta'));
w('.claude-account2/skills/shared/SKILL.md', skill('shared'));
w('.claude-account2/skills/synced/y/SKILL.md', skill('cloud2'));
w('.codex/config.toml', 'model = "x"\n\n[mcp_servers.godot]\ncommand = "godot-mcp"\nargs = []\n\n[projects.\'c:\\\\x\']\ntrust_level = "trusted"\n');
w('.codex/auth.json', '{}');
w('.codex/skills/gamma/SKILL.md', skill('gamma'));
w('.codex/skills/.system/z/SKILL.md', skill('sys'));

process.env.EUPHORIA_HOME = path.join(H, '.euphoria');

(async () => {
  const store = await import('../src/main/store');
  const acc = await import('../src/main/accounts');
  const hub = await import('../src/main/hub');
  store.loadState();
  const det = acc.detectExisting();
  console.log('detected:', det.map((d) => `${path.basename(d.configDir)}${d.isDefault ? '(default)' : ''}${d.email ? ' ' + d.email : ''}`).join(', '));
  assert.equal(det.length, 3);
  for (const d of det) acc.addAccount({ name: d.suggestedName, agent: d.agent, configDir: d.configDir, isDefault: d.isDefault });
  const [main, a2, cx] = store.getState().accounts;
  assert.equal(acc.buildEnv(main).CLAUDE_CONFIG_DIR, undefined, 'default account must not set CLAUDE_CONFIG_DIR');
  assert.equal(acc.buildEnv(a2).CLAUDE_CONFIG_DIR, a2.configDir);
  assert.equal(acc.buildEnv(cx).CODEX_HOME, cx.configDir);

  // skills
  const loose = hub.looseSkills();
  console.log('loose skills:', loose.map((l) => `${l.name}@${path.basename(path.dirname(path.dirname(l.path)))}`).join(' '));
  assert.ok(!loose.some((l) => l.name === 'synced' || l.name.startsWith('.')));
  const rep = hub.collectSkills(loose.map((l) => ({ accountId: l.accountId, name: l.name })));
  console.log('collect:', JSON.stringify(rep));
  const s = hub.syncAll();
  console.log('sync:', JSON.stringify(s));
  const hs = hub.listHubSkills();
  console.log('hub skills:', hs.map((h) => `${h.name}[${Object.values(h.links).join(',')}]`).join(' '));
  assert.deepEqual(hs.map((h) => h.name), ['alpha', 'beta', 'gamma', 'shared']);
  for (const h of hs) for (const v of Object.values(h.links)) assert.equal(v, 'linked', `${h.name} not linked everywhere`);
  assert.ok(fs.existsSync(path.join(H, '.claude/skills/synced/x/SKILL.md')), 'synced folder untouched');
  assert.ok(fs.existsSync(path.join(H, '.codex/skills/.system/z/SKILL.md')), '.system untouched');
  assert.equal(fs.readFileSync(path.join(H, '.codex/skills/beta/SKILL.md'), 'utf8'), skill('beta'), 'codex reads beta through junction');
  // exclude + disable
  hub.setSkillMeta('beta', { excluded: [cx.id] });
  hub.setSkillMeta('alpha', { disabled: true });
  hub.syncAll();
  assert.ok(!fs.existsSync(path.join(H, '.codex/skills/beta')), 'excluded link removed');
  assert.ok(!fs.existsSync(path.join(H, '.claude-account2/skills/alpha')), 'disabled link removed');
  assert.ok(fs.existsSync(path.join(store.HUB_SKILLS, 'alpha/SKILL.md')), 'hub copy kept');
  hub.setSkillMeta('alpha', { disabled: false });
  hub.syncAll();
  assert.ok(fs.existsSync(path.join(H, '.claude-account2/skills/alpha/SKILL.md')));

  // mcp
  const lm = hub.looseMcp();
  console.log('loose mcp:', lm.map((l) => `${l.name}@${l.accountId === cx.id ? 'codex' : l.accountId === a2.id ? 'a2' : 'main'}`).join(' '));
  const firsts = new Set<string>();
  const pick = lm.filter((l) => (firsts.has(l.name) ? false : (firsts.add(l.name), true)));
  console.log('collect mcp:', JSON.stringify(hub.collectMcp(pick.map((l) => ({ accountId: l.accountId, name: l.name })))));
  const ms = hub.syncAll();
  console.log('mcp sync:', JSON.stringify(ms));
  const mainJson = JSON.parse(fs.readFileSync(path.join(H, '.claude.json'), 'utf8'));
  console.log('main mcp:', Object.keys(mainJson.mcpServers).sort().join(','));
  assert.deepEqual(Object.keys(mainJson.mcpServers).sort(), ['blender', 'godot', 'mobbin']);
  assert.equal(mainJson.other, 1, 'other keys preserved');
  assert.equal(mainJson.oauthAccount.emailAddress, 'main@example.com');
  const toml = fs.readFileSync(path.join(H, '.codex/config.toml'), 'utf8');
  console.log('--- codex config.toml ---\n' + toml + '---');
  assert.equal((toml.match(/\[mcp_servers\.godot\]/g) ?? []).length, 1, 'godot not duplicated');
  const tomlMod = await import('../src/main/toml');
  const parsed = tomlMod.readMcpServers(toml);
  assert.deepEqual(Object.keys(parsed).sort(), ['blender', 'godot', 'mobbin']);
  console.log('mcp status:', hub.listHubMcp().map((m) => `${m.name}[${Object.values(m.status).join(',')}]`).join(' '));
  // remove from hub -> removed where we added it, kept where user owns it
  hub.deleteHubMcp('godot');
  hub.syncAll();
  const a2Json = JSON.parse(fs.readFileSync(path.join(a2.configDir!, '.claude.json'), 'utf8'));
  assert.ok(!('godot' in a2Json.mcpServers), 'godot removed from a2');
  assert.ok(fs.readFileSync(path.join(H, '.codex/config.toml'), 'utf8').includes('[mcp_servers.godot]'), 'codex user-owned godot kept');
  // second sync is a no-op
  const again = hub.syncAll();
  assert.equal(again.linked + again.unlinked + again.mcpWritten, 0, 'second sync must be a no-op: ' + JSON.stringify(again));

  // plugins
  console.log('plugins:', JSON.stringify(hub.listPlugins().map((r) => [r.key, r.accounts])));
  console.log('share:', JSON.stringify(hub.sharePlugin('px@mk')));
  const a2Settings = JSON.parse(fs.readFileSync(path.join(a2.configDir!, 'settings.json'), 'utf8'));
  assert.equal(a2Settings.enabledPlugins['px@mk'], true);
  const a2Inst = JSON.parse(fs.readFileSync(path.join(a2.configDir!, 'plugins/installed_plugins.json'), 'utf8'));
  assert.ok(a2Inst.plugins['px@mk'][0].installPath.includes('.claude'));

  // remove a hub skill -> links gone, folder in backups
  hub.removeHubSkill('gamma');
  hub.syncAll();
  assert.ok(!fs.existsSync(path.join(H, '.codex/skills/gamma')));
  assert.ok(!fs.existsSync(path.join(store.HUB_SKILLS, 'gamma')));
  console.log('backups:', fs.readdirSync(store.BACKUPS).length, 'session(s)');
  console.log('\nALL INTEGRATION CHECKS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
