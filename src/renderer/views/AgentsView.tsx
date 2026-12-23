import { useEffect, useState } from 'react';
import type { Account, AccountUsage, AgentKind } from '../../shared/types';
import { api, on, type Detected, type OrganizeItem } from '../api';
import { SECURE_STORE, SEP } from '../platform';
import { Icon } from '../components/icons';
import { AgentLogo } from '../components/logos';
import { Limits, UsageBars } from '../components/Usage';
import { AccDot, Btn, Confirm, Field, Modal, PageHead, Toggle } from '../components/ui';
import { fmtTokens, getState, openTab, refreshStatuses, reloadAccounts, setState, shortPath, toast, useStore } from '../store';

const AGENT_ORDER: AgentKind[] = ['claude', 'codex', 'grok', 'openrouter'];
const AGENT_HINT: Record<AgentKind, string> = {
  claude: 'Claude Code with its own config folder. You sign in on the first run and it stays signed in.',
  codex: 'OpenAI Codex CLI with its own CODEX_HOME. Run `codex login` once.',
  grok: 'xAI Grok with an API key (XAI_API_KEY / GROK_API_KEY). Default command: grok (npm i -g @vibe-kit/grok-cli).',
  openrouter: 'Claude Code routed through OpenRouter. Only needs an API key; pick any model.',
};

export function AgentGlyph({ agent, size = 18 }: { agent: AgentKind; size?: number }) {
  return <AgentLogo agent={agent} size={size} />;
}

export function AgentsView() {
  const accounts = useStore((s) => s.accounts);
  const statuses = useStore((s) => s.statuses);
  const agents = useStore((s) => s.agents);
  const home = useStore((s) => s.home);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [importing, setImporting] = useState(false);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [plan, setPlan] = useState<{ root: string; items: OrganizeItem[] } | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [usage, setUsage] = useState<Record<string, AccountUsage>>({});
  const movable = plan?.items.filter((x) => !x.blocked) ?? [];

  useEffect(() => {
    const load = () => api.usage().then((u) => setUsage(u.accounts)).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    const off = on('history:changed', load);
    return () => {
      clearInterval(t);
      off();
    };
  }, [accounts]);

  useEffect(() => {
    api.organizePlan().then(setPlan);
  }, [accounts]);

  useEffect(() => {
    refreshStatuses();
    const t = setInterval(refreshStatuses, 15000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="page">
      <PageHead title="AI Agents" sub="Every account keeps its own sign-in and shares the Hub's skills, MCP servers, plugins and .env.">
        <Btn kind="line" icon="download" onClick={() => setImporting(true)}>
          Import existing
        </Btn>
        <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>
          Add account
        </Btn>
      </PageHead>

      {movable.length > 0 && (
        <div className="org-banner">
          <Icon name="folder" size={16} />
          <div className="grow">
            <b>
              {movable.length} account folder{movable.length === 1 ? '' : 's'} still live{movable.length === 1 ? 's' : ''} loose in your user folder.
            </b>{' '}
            Move {movable.length === 1 ? 'it' : 'them'} into <code>{shortPath(plan!.root, home)}</code> so every account sits in one place, by agent.
          </div>
          <Btn kind="line" small onClick={() => setOrganizing(true)}>Review & organize</Btn>
        </div>
      )}

      <div className="acc-grid">
        {accounts.map((a) => {
          const st = statuses[a.id];
          return (
            <div key={a.id} className="acc-card" style={{ ['--acc' as any]: a.color }}>
              <div className="acc-top">
                <AgentGlyph agent={a.agent} />
                <div className="acc-names">
                  <div className="acc-name">{a.name}</div>
                  <div className="acc-agent">
                    {agents[a.agent]?.label}
                    {a.model ? ` · ${a.model}` : ''}
                  </div>
                </div>
                <span className={`badge ${st?.signedIn ? 'b-ok' : 'b-warn'}`}>{st ? (st.signedIn ? (a.agent === 'grok' || a.agent === 'openrouter' ? 'key set' : 'signed in') : a.agent === 'grok' || a.agent === 'openrouter' ? 'no key' : 'not signed in') : '…'}</span>
              </div>
              <div className="acc-info">
                {st?.email && <div className="acc-line"><Icon name="dot" size={10} />{st.email}</div>}
                {a.configDir && (
                  <button className="acc-line link" onClick={() => api.openPath(a.configDir!)} title="Open folder">
                    <Icon name="folder" size={12} />
                    {shortPath(a.configDir, home)}
                    {a.isDefault ? ' (default)' : ''}
                  </button>
                )}
                {st && !st.commandFound && (
                  <div className="acc-line warn">
                    <Icon name="alert" size={12} /> “{(a.command || agents[a.agent].command).split(' ')[0]}” isn't on PATH
                  </div>
                )}
              </div>
              <div className="acc-stats">
                <div><b>{st ? fmtTokens(st.tokensToday) : '–'}</b><span>tokens today</span></div>
                <div><b>{st?.sessionsToday ?? '–'}</b><span>sessions today</span></div>
                <div className="acc-share">
                  <span className={a.shareSkills ? 'on' : ''}>skills</span>
                  <span className={a.shareMcp ? 'on' : ''}>mcp</span>
                  <span className={a.sharePlugins ? 'on' : ''}>plugins</span>
                </div>
              </div>
              {usage[a.id] && <UsageBars usage={usage[a.id]} today={st?.tokensToday ?? 0} />}
              {usage[a.id] && <Limits usage={usage[a.id]} />}
              <div className="acc-actions">
                <Btn kind="primary" small icon="terminal" onClick={() => setState({ newTabOpen: true, newTabAccount: a.id, view: 'terminals' })}>
                  Open CLI
                </Btn>
                {(a.agent === 'claude' || a.agent === 'codex' || a.agent === 'openrouter') && (
                  <Btn small icon="history" onClick={() => openTab(a.id, useStoreSnapshotCwd(), true)} title="Resume the last session in the last folder">
                    Resume
                  </Btn>
                )}
                <span className="grow" />
                <Btn small icon="edit" onClick={() => setEditing(a)} title="Edit" />
                <Btn small icon="trash" onClick={() => setRemoving(a)} title="Remove from Euphoria" />
              </div>
            </div>
          );
        })}
        <button className="acc-card add" onClick={() => setAdding(true)}>
          <Icon name="plus" size={22} />
          <span>Add account</span>
          <small>Claude · Codex · Grok · OpenRouter</small>
        </button>
      </div>

      {adding && <AddAccountModal onClose={() => setAdding(false)} />}
      {editing && <EditAccountModal account={editing} onClose={() => setEditing(null)} />}
      {importing && <ImportModal onClose={() => setImporting(false)} />}
      {organizing && plan && <OrganizeModal plan={plan} onClose={() => setOrganizing(false)} />}
      {removing && (
        <Confirm
          title={`Remove ${removing.name}?`}
          danger
          confirm="Remove"
          body={
            <>
              Euphoria forgets this account and unlinks Hub skills and MCP servers from it. <b>The folder and its sign-in stay on disk</b>
              {removing.configDir ? ` (${shortPath(removing.configDir, home)})` : ''}, so you can import it again later.
            </>
          }
          onYes={async () => {
            await api.removeAccount(removing.id);
            await reloadAccounts();
            setState((s) => ({ tabs: s.tabs.filter((t) => t.accountId !== removing.id) }));
            toast(`Removed ${removing.name}`, 'ok');
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function useStoreSnapshotCwd() {
  // the most recent folder, or home
  const s = getState();
  return s.recentDirs[0] || s.home;
}

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const palette = useStore((s) => s.palette);
  return (
    <div className="colors">
      {palette.map((c) => (
        <button key={c} className={`color${c === value ? ' on' : ''}`} style={{ background: c }} onClick={() => onChange(c)} aria-label={c} />
      ))}
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} title="Custom color" />
    </div>
  );
}

function AddAccountModal({ onClose }: { onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const palette = useStore((s) => s.palette);
  const count = useStore((s) => s.accounts.length);
  const root = useStore((s) => s.root);
  const home = useStore((s) => s.home);
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [name, setName] = useState('');
  const [color, setColor] = useState(palette[count % palette.length] ?? '#a5b4fc');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [command, setCommand] = useState('');
  const [adv, setAdv] = useState(false);
  const [busy, setBusy] = useState(false);
  const def = agents[agent];

  const submit = async () => {
    if (!name.trim()) return toast('Give the account a name.', 'error');
    if (def.usesKey && !key.trim()) return toast('This agent needs an API key.', 'error');
    setBusy(true);
    try {
      const acc = await api.addAccount({ name: name.trim(), agent, color, apiKey: key.trim() || undefined, model: model.trim() || undefined, command: command.trim() || undefined });
      await reloadAccounts();
      toast(`Added ${acc.name}. Open a CLI to sign in.`, 'ok');
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Add account"
      onClose={onClose}
      width={600}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="plus" onClick={submit} disabled={busy}>
            Add {def?.label}
          </Btn>
        </>
      }
    >
      <div className="agent-tiles">
        {AGENT_ORDER.map((k) => (
          <button key={k} className={`agent-tile${agent === k ? ' on' : ''}`} onClick={() => setAgent(k)}>
            <AgentGlyph agent={k} size={22} />
            <span>{agents[k].label}</span>
          </button>
        ))}
      </div>
      <p className="hint">{AGENT_HINT[agent]}</p>
      <div className="row2">
        <Field label="Name">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={agent === 'claude' ? 'account5, School, Burner…' : 'Main'} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </Field>
        <Field label="Color">
          <ColorPicker value={color} onChange={setColor} />
        </Field>
      </div>
      {def.usesDir && (
        <p className="hint small" style={{ marginTop: -4, marginBottom: 12 }}>
          Folder: <code>{shortPath(root, home)}{SEP}accounts{SEP}{agent}{SEP}{(name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(new RegExp(`^${agent}-`), '') || 'name')}</code>
        </p>
      )}
      {def.usesKey && (
        <Field label="API key" hint={`Encrypted with ${SECURE_STORE}. Never written in plain text.`}>
          <input className="input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={agent === 'grok' ? 'xai-…' : 'sk-or-…'} />
        </Field>
      )}
      {(agent === 'openrouter' || agent === 'grok') && (
        <Field label="Model (optional)" hint={agent === 'openrouter' ? 'e.g. anthropic/claude-sonnet-5.5, openai/gpt-6.2, x-ai/grok-5' : 'e.g. grok-5'}>
          <input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} />
        </Field>
      )}
      <button className="adv-toggle" onClick={() => setAdv(!adv)}>
        <Icon name={adv ? 'down' : 'chevron'} size={12} /> Advanced
      </button>
      {adv && (
        <Field label="Command" hint={`Default: ${def.command}. The CLI is started inside your shell with this account's environment.`}>
          <input className="input mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder={def.command} />
        </Field>
      )}
    </Modal>
  );
}

function EditAccountModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const home = useStore((s) => s.home);
  const [a, setA] = useState<Account>({ ...account });
  const [envText, setEnvText] = useState(Object.entries(account.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'));
  const [key, setKey] = useState('');
  const def = agents[a.agent];
  const save = async () => {
    const env: Record<string, string> = {};
    for (const line of envText.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2];
    }
    try {
      await api.updateAccount(a.id, { name: a.name, color: a.color, command: a.command || undefined, model: a.model || undefined, env, shareSkills: a.shareSkills, shareMcp: a.shareMcp, sharePlugins: a.sharePlugins });
      if (key.trim()) await api.setKey(a.id, key.trim());
      await reloadAccounts();
      toast('Saved', 'ok');
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title={`Edit ${account.name}`} onClose={onClose} width={600} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={save}>Save</Btn></>}>
      <div className="row2">
        <Field label="Name">
          <input className="input" value={a.name} onChange={(e) => setA({ ...a, name: e.target.value })} />
        </Field>
        <Field label="Color">
          <ColorPicker value={a.color} onChange={(color) => setA({ ...a, color })} />
        </Field>
      </div>
      {a.configDir && <div className="kv"><span>Folder</span><code>{shortPath(a.configDir, home)}</code></div>}
      <Field label="Command" hint={`Default: ${def.command}`}>
        <input className="input mono" value={a.command ?? ''} placeholder={def.command} onChange={(e) => setA({ ...a, command: e.target.value })} />
      </Field>
      {(a.agent === 'openrouter' || a.agent === 'grok') && (
        <>
          <Field label="Model">
            <input className="input mono" value={a.model ?? ''} onChange={(e) => setA({ ...a, model: e.target.value })} />
          </Field>
          <Field label="Replace API key" hint="Leave empty to keep the current key.">
            <input className="input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
        </>
      )}
      <div className="row gap">
        <Toggle on={a.shareSkills} onChange={(v) => setA({ ...a, shareSkills: v })} label="Use Hub skills" />
        <Toggle on={a.shareMcp} onChange={(v) => setA({ ...a, shareMcp: v })} label="Use Hub MCP servers" />
        <Toggle on={a.sharePlugins} onChange={(v) => setA({ ...a, sharePlugins: v })} label="Use Hub plugins" />
      </div>
      <Field label="Extra environment (this account only)" hint="KEY=value per line. Added on top of the Hub .env.">
        <textarea className="input mono" rows={4} value={envText} onChange={(e) => setEnvText(e.target.value)} spellCheck={false} />
      </Field>
    </Modal>
  );
}

export function ImportModal({ onClose, firstRun }: { onClose: () => void; firstRun?: boolean }) {
  const [found, setFound] = useState<Detected[] | null>(null);
  const [pick, setPick] = useState<Record<string, { on: boolean; name: string }>>({});
  const home = useStore((s) => s.home);
  const agents = useStore((s) => s.agents);
  useEffect(() => {
    api.detect().then((d) => {
      setFound(d);
      setPick(Object.fromEntries(d.map((x) => [x.configDir, { on: true, name: x.suggestedName }])));
    });
  }, []);
  const go = async () => {
    const list = (found ?? []).filter((d) => pick[d.configDir]?.on).map((d) => ({ agent: d.agent, configDir: d.configDir, isDefault: d.isDefault, name: pick[d.configDir].name || d.suggestedName }));
    try {
      await api.importAccounts(list);
      await reloadAccounts();
      toast(`Imported ${list.length} account${list.length === 1 ? '' : 's'}`, 'ok');
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const skip = async () => {
    if (firstRun) await api.skipImport();
    await reloadAccounts();
    onClose();
  };
  return (
    <Modal
      title={firstRun ? 'Welcome to Euphoria' : 'Import existing accounts'}
      onClose={skip}
      width={620}
      footer={
        <>
          <Btn onClick={skip}>{firstRun ? 'Skip for now' : 'Cancel'}</Btn>
          <Btn kind="primary" icon="download" onClick={go} disabled={!found?.some((d) => pick[d.configDir]?.on)}>
            Import selected
          </Btn>
        </>
      }
    >
      {firstRun && <p className="hint">Euphoria found these agent folders on this computer. Import them and each one opens already signed in, as the right account.</p>}
      {found === null ? (
        <p className="dim">Scanning…</p>
      ) : found.length === 0 ? (
        <p className="dim">No new ~/.claude* or ~/.codex* folders found.</p>
      ) : (
        <div className="import-list">
          {found.map((d) => (
            <div key={d.configDir} className={`import-row${pick[d.configDir]?.on ? ' on' : ''}`}>
              <input type="checkbox" checked={!!pick[d.configDir]?.on} onChange={(e) => setPick({ ...pick, [d.configDir]: { ...pick[d.configDir], on: e.target.checked } })} />
              <AgentGlyph agent={d.agent} />
              <input className="input slim" value={pick[d.configDir]?.name ?? ''} onChange={(e) => setPick({ ...pick, [d.configDir]: { ...pick[d.configDir], name: e.target.value } })} />
              <div className="import-meta">
                <code>{shortPath(d.configDir, home)}</code>
                <span>{agents[d.agent]?.label}{d.isDefault ? ' · default' : ''}{d.email ? ` · ${d.email}` : ''}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="hint small">
        Nothing is moved or copied. Euphoria only remembers the folders and starts each CLI with <code>CLAUDE_CONFIG_DIR</code> / <code>CODEX_HOME</code> pointed at them.
      </p>
    </Modal>
  );
}


function OrganizeModal({ plan, onClose }: { plan: { root: string; items: OrganizeItem[] }; onClose: () => void }) {
  const home = useStore((s) => s.home);
  const accounts = useStore((s) => s.accounts);
  const tabs = useStore((s) => s.tabs);
  const [pick, setPick] = useState<Record<string, boolean>>(() => Object.fromEntries(plan.items.map((x) => [x.id, !x.blocked])));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const chosen = plan.items.filter((x) => pick[x.id] && !x.blocked);
  const openTabs = chosen.filter((x) => tabs.some((t) => t.accountId === x.id));
  const sep = plan.root.includes('\\') ? '\\' : '/';
  const leaf = (p: string) => p.split(/[\\/]/).pop();

  // the layout once the chosen accounts are moved
  const tree: Record<string, string[]> = {};
  for (const a of accounts) {
    if (!a.configDir) continue;
    const it = plan.items.find((x) => x.id === a.id);
    const dir = it ? (pick[it.id] && !it.blocked ? it.to : null) : a.configDir;
    if (!dir) continue;
    const agent = dir.slice(plan.root.length + 1).split(/[\\/]/)[0];
    (tree[agent] ??= []).push(`${leaf(dir)}  (${a.name})`);
  }

  const go = async () => {
    setBusy(true);
    try {
      const res = await api.organize(chosen.map((x) => x.id));
      const bad = Object.fromEntries(res.filter((r) => !r.ok).map((r) => [r.id, r.error ?? 'failed']));
      setErrors(bad);
      await reloadAccounts();
      const ok = res.filter((r) => r.ok).length;
      if (ok) toast(`Moved ${ok} account${ok === 1 ? '' : 's'} into ${shortPath(plan.root, home)}`, 'ok');
      if (!Object.keys(bad).length) onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Organize accounts"
      onClose={onClose}
      width={680}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" icon="folder" onClick={go} disabled={busy || !chosen.length || openTabs.length > 0}>
            {busy ? 'Moving…' : `Move ${chosen.length} account${chosen.length === 1 ? '' : 's'}`}
          </Btn>
        </>
      }
    >
      <p className="hint">
        Each account gets its own folder in <code>{shortPath(plan.root, home)}{sep}&lt;agent&gt;{sep}&lt;name&gt;</code>. The folder is renamed, not copied, and a link is left at the old path,
        so sign-ins, plugins and anything outside Euphoria that still uses the old path keep working.
      </p>
      <div className="org-list">
        {plan.items.map((x) => (
          <label key={x.id} className={`org-row${x.blocked ? ' blocked' : ''}${pick[x.id] && !x.blocked ? ' on' : ''}`}>
            <input type="checkbox" disabled={!!x.blocked} checked={!!pick[x.id] && !x.blocked} onChange={(e) => setPick({ ...pick, [x.id]: e.target.checked })} />
            <AgentLogo agent={x.agent} size={16} />
            <div className="org-meta">
              <div className="org-name">{x.name}</div>
              <div className="org-paths">
                <code>{shortPath(x.from, home)}</code>
                {!x.blocked && (
                  <>
                    <Icon name="chevron" size={11} />
                    <code>{shortPath(x.to, home)}</code>
                  </>
                )}
              </div>
              {x.blocked && <div className="org-note">{x.blocked}</div>}
              {errors[x.id] && <div className="org-note c-fail">{errors[x.id]}</div>}
            </div>
          </label>
        ))}
      </div>
      <div className="org-tree mono">
        <div>{shortPath(plan.root, home)}{sep}</div>
        {Object.entries(tree)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([agent, dirs], i, arr) => (
            <div key={agent}>
              <div>{i === arr.length - 1 ? '└─' : '├─'} {agent}{sep}</div>
              {dirs.map((d, j) => (
                <div key={d}>
                  {i === arr.length - 1 ? '   ' : '│  '}
                  {j === dirs.length - 1 ? '└─' : '├─'} {d}
                </div>
              ))}
            </div>
          ))}
      </div>
      {openTabs.length > 0 ? (
        <p className="hint small c-fail">Close the open terminals of {openTabs.map((x) => x.name).join(', ')} first.</p>
      ) : (
        <p className="hint small">Close any {chosen.some((x) => x.agent === 'codex') ? 'Claude or Codex' : 'Claude'} windows using these accounts outside Euphoria too; a folder that's in use can't be moved, and nothing changes for it.</p>
      )}
    </Modal>
  );
}
