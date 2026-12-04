// Sandbox probe: Env & Secrets storage + moving accounts into ~/.euphoria/accounts.
// Run with EUPHORIA_USER_HOME pointing at an empty scratch folder; refuses anything else.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const H = process.env.EUPHORIA_USER_HOME ?? '';
assert.ok(H && /scratch|temp|tmp/i.test(H), 'refusing to run outside a sandbox home: ' + H);
assert.equal(fs.readdirSync(H).length, 0, 'sandbox home must start empty');
process.env.EUPHORIA_HOME = path.join(H, '.euphoria');

const w = (p: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(H, p)), { recursive: true });
  fs.writeFileSync(path.join(H, p), s);
};
w('.claude/settings.json', '{}');
w('.claude.json', '{}');
w('.claude-account2/settings.json', '{}');
w('.claude-account2/.claude.json', JSON.stringify({ oauthAccount: { emailAddress: 'two@example.com' } }));
const oldPlugin = path.join(H, '.claude-account2', 'plugins', 'cache', 'mk', 'px');
w('.claude-account2/plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'px@mk': [{ installPath: oldPlugin }] } }, null, 2));
w('.claude-account2/projects/x/s.jsonl', '');
w('.codex/config.toml', 'model = "x"\n');
w('.codex/auth.json', '{}');

(async () => {
  const store = await import('../src/main/store');
  const acc = await import('../src/main/accounts');
  const env = await import('../src/main/env');
  // stand-in for DPAPI: reversible, but proves values never reach .env / euphoria.json in clear
  store.setCrypto({ available: () => true, encrypt: (s) => Buffer.from(Buffer.from(s).toString('base64').split('').reverse().join('')), decrypt: (b) => Buffer.from(b.toString().split('').reverse().join(''), 'base64').toString() });
  store.loadState();

  /* ---- accounts ---- */
  const det = acc.detectExisting();
  assert.equal(det.length, 3, 'detects .claude, .claude-account2, .codex');
  for (const d of det) acc.addAccount({ name: d.suggestedName, agent: d.agent, configDir: d.configDir, isDefault: d.isDefault });
  const [main, a2, cx] = store.getState().accounts;

  const fresh = acc.addAccount({ name: 'School', agent: 'claude' });
  assert.equal(fresh.configDir, path.join(H, '.euphoria', 'accounts', 'claude', 'school'));
  const fresh2 = acc.addAccount({ name: 'School', agent: 'claude' });
  assert.equal(fresh2.configDir, path.join(H, '.euphoria', 'accounts', 'claude', 'school-2'), 'names never collide');

  const plan = acc.organizePlan();
  assert.deepEqual(plan.map((p) => p.name), ['Claude Main', 'account2', 'Codex Main']);
  assert.ok(plan[0].blocked, 'default ~/.claude is not moved');
  assert.equal(plan[1].to, path.join(H, '.euphoria', 'accounts', 'claude', 'account2'));
  assert.equal(plan[2].to, path.join(H, '.euphoria', 'accounts', 'codex', 'main'));

  assert.throws(() => acc.moveAccount(main.id, () => false), /stays put/);
  assert.throws(() => acc.moveAccount(a2.id, () => true), /Close account2/);

  const old2 = a2.configDir!;
  const to2 = acc.moveAccount(a2.id, () => false);
  assert.equal(to2, plan[1].to);
  assert.ok(fs.lstatSync(old2).isSymbolicLink(), 'a junction is left at the old path');
  assert.equal(fs.readFileSync(path.join(old2, '.claude.json'), 'utf8'), fs.readFileSync(path.join(to2, '.claude.json'), 'utf8'), 'old path still resolves');
  assert.equal(a2.configDir, to2);
  assert.equal(a2.legacyDir, old2);
  const plug = JSON.parse(fs.readFileSync(path.join(to2, 'plugins', 'installed_plugins.json'), 'utf8'));
  assert.equal(plug.plugins['px@mk'][0].installPath, path.join(to2, 'plugins', 'cache', 'mk', 'px'), 'plugin paths rewritten');
  assert.equal(acc.identity(a2).email, 'two@example.com', 'sign-in still read from the new folder');
  assert.equal(acc.buildEnv(a2).CLAUDE_CONFIG_DIR, to2);

  acc.moveAccount(cx.id, () => false);
  assert.equal(acc.buildEnv(cx).CODEX_HOME, path.join(H, '.euphoria', 'accounts', 'codex', 'main'));
  assert.ok(fs.lstatSync(path.join(H, '.codex')).isSymbolicLink());

  assert.equal(acc.detectExisting().length, 0, 'junctions left behind are not offered for import again');
  assert.deepEqual(acc.organizePlan().map((p) => p.name), ['Claude Main']);

  /* ---- env & secrets ---- */
  env.putVar({ key: 'DATABASE_URL', scope: 'global', secret: false, value: 'postgres://localhost/db' });
  env.putVar({ key: 'GITHUB_TOKEN', scope: 'global', secret: true, value: 'ghp_supersecretvalue123' });
  env.putVar({ key: 'FIGMA_API_KEY', scope: a2.id, secret: true, value: 'figd_accountonly_456' });
  env.putVar({ key: 'MODE', scope: a2.id, secret: false, value: 'school' });

  store.saveState(true);
  const envFile = fs.readFileSync(store.HUB_ENV, 'utf8');
  const stateFile = fs.readFileSync(path.join(H, '.euphoria', 'euphoria.json'), 'utf8');
  assert.ok(envFile.includes('DATABASE_URL=postgres://localhost/db'));
  for (const f of [envFile, stateFile]) assert.ok(!f.includes('ghp_supersecretvalue123') && !f.includes('figd_accountonly_456'), 'secret values never stored in clear');

  const list = env.listVars();
  assert.equal(list.find((v) => v.key === 'GITHUB_TOKEN')!.value, undefined, 'secret values not listed');
  assert.equal(env.revealVar('GITHUB_TOKEN', 'global', true), 'ghp_supersecretvalue123');

  const e2 = acc.buildEnv(a2);
  assert.equal(e2.GITHUB_TOKEN, 'ghp_supersecretvalue123');
  assert.equal(e2.FIGMA_API_KEY, 'figd_accountonly_456');
  assert.equal(e2.MODE, 'school');
  assert.equal(e2.DATABASE_URL, 'postgres://localhost/db');
  const eMain = acc.buildEnv(main);
  assert.equal(eMain.GITHUB_TOKEN, 'ghp_supersecretvalue123');
  assert.equal(eMain.FIGMA_API_KEY, undefined, 'account secret stays in its account');
  assert.equal(acc.buildEnv(null).GITHUB_TOKEN, undefined, 'plain shells get no secrets by default');
  store.getState().settings.envShellSecrets = true;
  assert.equal(acc.buildEnv(null).GITHUB_TOKEN, 'ghp_supersecretvalue123');
  store.getState().settings.envShellSecrets = false;

  assert.equal(env.redact('curl -H "Authorization: token ghp_supersecretvalue123"'), 'curl -H "Authorization: token [secret GITHUB_TOKEN]"');

  // rename + flip type keeps the value; clash is refused
  env.putVar({ key: 'GH_TOKEN', scope: 'global', secret: false, old: { key: 'GITHUB_TOKEN', scope: 'global', secret: true } });
  assert.equal(env.revealVar('GH_TOKEN', 'global', false), 'ghp_supersecretvalue123');
  assert.ok(!env.listVars().some((v) => v.key === 'GITHUB_TOKEN'));
  assert.deepEqual(env.plaintextSecrets(), ['GH_TOKEN']);
  assert.throws(() => env.putVar({ key: 'DATABASE_URL', scope: 'global', secret: false, value: 'x' }), /already exists/);

  assert.equal(env.moveToSecure(['GH_TOKEN']), 1);
  assert.ok(!fs.readFileSync(store.HUB_ENV, 'utf8').includes('ghp_'), 'moved out of .env');
  assert.equal(env.revealVar('GH_TOKEN', 'global', true), 'ghp_supersecretvalue123');

  const r = env.importText('OPENAI_API_KEY=sk-123456789\nPORT=3000\n# c\n', 'global', 'auto');
  assert.deepEqual(r, { added: 2, updated: 0 });
  assert.ok(env.listVars().find((v) => v.key === 'OPENAI_API_KEY')!.secret);
  assert.ok(!env.listVars().find((v) => v.key === 'PORT')!.secret);
  const out = env.exportText('global', false);
  assert.ok(out.includes('PORT=3000') && out.includes('# OPENAI_API_KEY=') && !out.includes('sk-123456789'));
  assert.ok(env.exportText('global', true).includes('OPENAI_API_KEY=sk-123456789'));

  env.deleteVar('FIGMA_API_KEY', a2.id, true);
  assert.equal(acc.buildEnv(a2).FIGMA_API_KEY, undefined);

  store.saveState(true);
  console.log('organize + env probe: all checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
