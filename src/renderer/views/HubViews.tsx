import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import type { HubMcp, HubSkill, LooseMcp, LooseSkill, PluginRow } from '../../shared/types';
import { api } from '../api';
import { joinPath } from '../platform';
import { Icon } from '../components/icons';
import { AccMark } from '../components/logos';
import { AccDot, Btn, Confirm, Empty, Field, IconBtn, Modal, PageHead, Toggle } from '../components/ui';
import { reportToast, toast, useStore } from '../store';

const STATUS_LABEL: Record<string, string> = {
  linked: 'linked from Hub',
  synced: 'synced from Hub',
  own: 'has its own copy',
  missing: 'not linked yet (press Sync)',
  off: 'turned off for this account',
  conflict: 'has a different version',
  enabled: 'enabled',
  installed: 'installed, disabled',
  none: 'not installed',
};

function AccountChips({ status, onToggle }: { status: Record<string, string>; onToggle?: (accountId: string, currentlyOn: boolean) => void }) {
  const accounts = useStore((s) => s.accounts);
  return (
    <div className="acc-chips">
      {accounts
        .filter((a) => a.id in status)
        .map((a) => {
          const st = status[a.id];
          const on = st !== 'off';
          return (
            <button key={a.id} className={`acc-chip st-${st}`} style={{ ['--acc' as any]: a.color }} title={`${a.name}: ${STATUS_LABEL[st] ?? st}${onToggle ? ' · click to turn ' + (on ? 'off' : 'on') : ''}`} onClick={() => onToggle?.(a.id, on)} disabled={!onToggle}>
              <AccDot color={a.color} size={6} />
              {a.name}
              {st === 'own' && <Icon name="alert" size={10} />}
              {st === 'conflict' && <Icon name="alert" size={10} />}
            </button>
          );
        })}
    </div>
  );
}

/* ================= Skills ================= */

export function SkillsView() {
  const [hub, setHub] = useState<HubSkill[]>([]);
  const [loose, setLoose] = useState<LooseSkill[]>([]);
  const [query, setQ] = useState('');
  const q = useDeferredValue(query);
  const [cat, setCat] = useState<string>('all');
  const [collecting, setCollecting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<HubSkill | null>(null);
  const [busy, setBusy] = useState(false);
  const hubDir = useStore((s) => s.hubDir);

  const load = useCallback(async () => {
    const r = await api.skills();
    setHub(r.hub);
    setLoose(r.loose);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const cats = useMemo(() => [...new Set(hub.map((h) => h.meta.category || 'Uncategorized'))].sort(), [hub]);
  const shown = hub.filter((h) => (cat === 'all' || (h.meta.category || 'Uncategorized') === cat) && (!q || (h.name + h.description).toLowerCase().includes(q.toLowerCase())));
  const groups = useMemo(() => {
    const g = new Map<string, HubSkill[]>();
    for (const h of shown) {
      const c = h.meta.category || 'Uncategorized';
      g.set(c, [...(g.get(c) ?? []), h]);
    }
    return [...g.entries()].sort((a, b) => (a[0] === 'Uncategorized' ? 1 : b[0] === 'Uncategorized' ? -1 : a[0].localeCompare(b[0])));
  }, [shown]);

  const meta = async (name: string, patch: object) => {
    try {
      await api.skillMeta(name, patch);
      await load();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const sync = async () => {
    setBusy(true);
    try {
      reportToast(await api.sync());
      await load();
    } finally {
      setBusy(false);
    }
  };

  const fresh = loose.filter((l) => !l.inHub || l.same);

  return (
    <div className="page">
      <PageHead title="Skills" sub={<>One shared folder, linked into every account. <button className="link" onClick={() => api.openPath(joinPath(hubDir, 'skills'))}>Open Hub folder</button></>}>
        {loose.length > 0 && (
          <Btn kind="line" icon="download" onClick={() => setCollecting(true)}>
            Collect {fresh.length || loose.length} from accounts
          </Btn>
        )}
        <Btn kind="line" icon="plus" onClick={() => setCreating(true)}>
          New skill
        </Btn>
        <Btn kind="primary" icon="refresh" onClick={sync} disabled={busy}>
          Sync now
        </Btn>
      </PageHead>

      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={13} />
          <input placeholder="Search skills" value={query} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="chips">
          <button className={`chip${cat === 'all' ? ' on' : ''}`} onClick={() => setCat('all')}>
            All <b>{hub.length}</b>
          </button>
          {cats.map((c) => (
            <button key={c} className={`chip${cat === c ? ' on' : ''}`} onClick={() => setCat(c)}>
              {c} <b>{hub.filter((h) => (h.meta.category || 'Uncategorized') === c).length}</b>
            </button>
          ))}
        </div>
      </div>

      {hub.length === 0 ? (
        <Empty icon="sparkles" title="The Hub has no skills yet">
          <p>{loose.length ? `Euphoria found ${loose.length} skills spread across your accounts. Collect them once and every account gets all of them.` : 'Create a skill or collect the ones your accounts already have.'}</p>
          {loose.length > 0 && <Btn kind="primary" icon="download" onClick={() => setCollecting(true)}>Collect skills</Btn>}
        </Empty>
      ) : (
        <div className="skill-groups">
          {groups.map(([c, list]) => (
            <section key={c}>
              <h3 className="group-title">{c}</h3>
              <div className="skill-list">
                {list.map((h) => (
                  <div key={h.name} className={`skill${h.meta.disabled ? ' disabled' : ''}`}>
                    <div className="skill-main">
                      <div className="skill-name">
                        {h.name}
                        {h.name.startsWith('ui-ref-') && <span className="badge b-accent">UI Library</span>}
                      </div>
                      <div className="skill-desc">{h.description || <span className="dim">No description</span>}</div>
                      <AccountChips status={h.links} onToggle={(acc, on) => meta(h.name, { excluded: on ? [...(h.meta.excluded ?? []), acc] : (h.meta.excluded ?? []).filter((x) => x !== acc) })} />
                    </div>
                    <div className="skill-side">
                      <CategoryInput value={h.meta.category ?? ''} options={cats.filter((x) => x !== 'Uncategorized')} onChange={(v) => meta(h.name, { category: v || undefined })} />
                      <div className="row">
                        <Toggle on={!h.meta.disabled} onChange={(v) => meta(h.name, { disabled: !v })} />
                        <IconBtn icon="folder" title="Open folder" onClick={() => api.openPath(h.path)} />
                        {!h.name.startsWith('ui-ref-') && <IconBtn icon="trash" title="Remove from Hub" onClick={() => setRemoving(h)} />}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {collecting && <CollectSkills loose={loose} onClose={() => setCollecting(false)} onDone={load} />}
      {creating && <NewSkill onClose={() => setCreating(false)} onDone={load} />}
      {removing && (
        <Confirm
          title={`Remove ${removing.name}?`}
          danger
          confirm="Remove"
          body="Its links are removed from every account and the folder is moved to ~/.euphoria/backups, not deleted."
          onYes={async () => {
            await api.removeSkill(removing.name);
            await load();
            toast(`Removed ${removing.name}`, 'ok');
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function CategoryInput({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const id = useMemo(() => 'cats' + Math.random().toString(36).slice(2), []);
  const defaults = ['Design', 'Video', 'Game', 'Dev', 'Writing', 'Research', 'UI Library'];
  return (
    <>
      <input className="input slim cat-input" list={id} placeholder="Category" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onChange(v.trim())} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <datalist id={id}>
        {[...new Set([...options, ...defaults])].map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </>
  );
}

function CollectSkills({ loose, onClose, onDone }: { loose: LooseSkill[]; onClose: () => void; onDone: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const [pick, setPick] = useState<Record<string, boolean>>(() => Object.fromEntries(loose.map((l) => [`${l.accountId}/${l.name}`, !l.inHub || l.same])));
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const items = loose.filter((l) => pick[`${l.accountId}/${l.name}`]).map((l) => ({ accountId: l.accountId, name: l.name }));
      const rep = await api.collectSkills(items);
      reportToast(rep, 'Collected');
      if (rep.conflicts.length) toast(rep.conflicts[0], 'info');
      onDone();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const byAcc = accounts.map((a) => ({ a, list: loose.filter((l) => l.accountId === a.id) })).filter((x) => x.list.length);
  const n = Object.values(pick).filter(Boolean).length;
  return (
    <Modal title="Collect skills into the Hub" onClose={onClose} width={620} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon="download" onClick={go} disabled={busy || !n}>Collect {n}</Btn></>}>
      <p className="hint">Each skill is copied into the Hub, the original goes to <code>~/.euphoria/backups</code>, and a link takes its place. Then every account gets it.</p>
      {byAcc.map(({ a, list }) => (
        <div key={a.id} className="collect-group">
          <div className="collect-acc"><AccMark agent={a.agent} color={a.color} size={14} /> {a.name}</div>
          {list.map((l) => {
            const k = `${l.accountId}/${l.name}`;
            return (
              <label key={k} className="collect-row">
                <input type="checkbox" checked={!!pick[k]} onChange={(e) => setPick({ ...pick, [k]: e.target.checked })} />
                <span className="mono">{l.name}</span>
                {l.inHub && (l.same ? <span className="badge b-ok">same as Hub</span> : <span className="badge b-warn">different from Hub (skipped)</span>)}
              </label>
            );
          })}
        </div>
      ))}
    </Modal>
  );
}

function NewSkill({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [body, setBody] = useState('# Instructions\n\n');
  const go = async () => {
    try {
      const n = await api.createSkill(name, desc, body);
      toast(`Created ${n} and linked it into every account`, 'ok');
      onDone();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="New skill" onClose={onClose} width={640} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={go} disabled={!name.trim() || !desc.trim()}>Create</Btn></>}>
      <Field label="Name" hint="lowercase-with-dashes">
        <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="Description" hint="When should the agent use it? This is what it reads to decide.">
        <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} />
      </Field>
      <Field label="SKILL.md body">
        <textarea className="input mono" rows={10} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
      </Field>
    </Modal>
  );
}

/* ================= Plugins ================= */

export function PluginsView() {
  const allAccounts = useStore((s) => s.accounts);
  const accounts = useMemo(() => allAccounts.filter((a) => a.agent === 'claude' || a.agent === 'openrouter'), [allAccounts]);
  const [rows, setRows] = useState<PluginRow[]>([]);
  const [query, setQ] = useState('');
  const q = useDeferredValue(query);
  const load = useCallback(async () => setRows(await api.plugins()), []);
  useEffect(() => {
    load();
  }, [load]);
  const shown = rows.filter((r) => !q || r.key.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="page">
      <PageHead title="Plugins" sub="Claude Code plugins across accounts. Share points other accounts at the same installed copy, so nothing downloads twice.">
        <Btn kind="line" icon="refresh" onClick={load}>Refresh</Btn>
      </PageHead>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={13} />
          <input placeholder="Search plugins" value={query} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty icon="puzzle" title="No plugins installed">
          <p>Install one in any Claude account with <code>/plugin</code>, then share it from here.</p>
        </Empty>
      ) : (
        <div className="matrix-wrap">
          <table className="matrix">
            <thead>
              <tr>
                <th>Plugin</th>
                {accounts.map((a) => (
                  <th key={a.id}><span className="th-acc"><AccMark agent={a.agent} color={a.color} size={13} /> {a.name}</span></th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const missing = accounts.filter((a) => r.accounts[a.id] === 'none').length;
                const anyInstalled = accounts.some((a) => r.accounts[a.id] !== 'none');
                return (
                  <tr key={r.key}>
                    <td>
                      <div className="pl-name">{r.name}</div>
                      <div className="pl-meta">{r.marketplace}{r.version ? ` · v${r.version}` : ''}</div>
                    </td>
                    {accounts.map((a) => {
                      const st = r.accounts[a.id] ?? 'none';
                      return (
                        <td key={a.id}>
                          <button
                            className={`cell cell-${st}`}
                            title={`${a.name}: ${STATUS_LABEL[st]}${st !== 'none' ? ' · click to ' + (st === 'enabled' ? 'disable' : 'enable') : ''}`}
                            disabled={st === 'none'}
                            onClick={async () => {
                              await api.pluginEnabled(r.key, a.id, st !== 'enabled');
                              load();
                            }}
                          >
                            {st === 'enabled' ? <Icon name="check" size={13} /> : st === 'installed' ? <Icon name="power" size={12} /> : '–'}
                          </button>
                        </td>
                      );
                    })}
                    <td className="right">
                      {missing > 0 && anyInstalled && (
                        <Btn
                          small
                          kind="line"
                          icon="layers"
                          onClick={async () => {
                            const rep = await api.sharePlugin(r.key);
                            reportToast(rep, `Shared ${r.name}`);
                            load();
                          }}
                        >
                          Share to {missing}
                        </Btn>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="hint small">Running CLIs pick up plugin changes the next time they start.</p>
        </div>
      )}
    </div>
  );
}

/* ================= MCP ================= */

const MCP_TEMPLATE = `{
  "type": "stdio",
  "command": "npx",
  "args": ["-y", "some-mcp-server"],
  "env": { "API_KEY": "\${SOME_API_KEY}" }
}`;

export function McpView() {
  const [hub, setHub] = useState<HubMcp[]>([]);
  const [loose, setLoose] = useState<LooseMcp[]>([]);
  const [editing, setEditing] = useState<{ name: string; json: string; old?: string } | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await api.mcp();
    setHub(r.hub);
    setLoose(r.loose);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const meta = async (name: string, patch: object) => {
    const rep = await api.mcpMeta(name, patch);
    if (rep.errors.length) reportToast(rep);
    load();
  };
  const fresh = loose.filter((l) => !l.inHub);

  return (
    <div className="page">
      <PageHead title="MCP servers" sub="Defined once, merged into every Claude account's .claude.json and Codex's config.toml. Servers that belong to only one account are left alone.">
        {loose.length > 0 && (
          <Btn kind="line" icon="download" onClick={() => setCollecting(true)}>
            Collect {fresh.length || loose.length} from accounts
          </Btn>
        )}
        <Btn kind="primary" icon="plus" onClick={() => setEditing({ name: '', json: MCP_TEMPLATE })}>Add server</Btn>
      </PageHead>
      {hub.length === 0 ? (
        <Empty icon="server" title="No shared MCP servers yet">
          <p>{loose.length ? `Your accounts have ${loose.length} MCP servers between them. Collect them and every account gets all of them.` : 'Add a server and every account gets it.'}</p>
          {loose.length > 0 && <Btn kind="primary" icon="download" onClick={() => setCollecting(true)}>Collect servers</Btn>}
        </Empty>
      ) : (
        <div className="mcp-list">
          {hub.map((m) => (
            <div key={m.name} className={`mcp${m.meta.disabled ? ' disabled' : ''}`}>
              <div className="mcp-main">
                <div className="mcp-name">{m.name}<span className="badge">{String(m.config.type ?? (m.config.url ? 'http' : 'stdio'))}</span></div>
                <code className="mcp-cmd">{m.config.url ? String(m.config.url) : [m.config.command, ...((m.config.args as string[]) ?? [])].join(' ')}</code>
                <AccountChips status={m.status} onToggle={(acc, on) => meta(m.name, { excluded: on ? [...(m.meta.excluded ?? []), acc] : (m.meta.excluded ?? []).filter((x) => x !== acc) })} />
              </div>
              <div className="row">
                <Toggle on={!m.meta.disabled} onChange={(v) => meta(m.name, { disabled: !v })} />
                <IconBtn icon="edit" title="Edit" onClick={() => setEditing({ name: m.name, old: m.name, json: JSON.stringify(m.config, null, 2) })} />
                <IconBtn icon="trash" title="Remove" onClick={() => setRemoving(m.name)} />
              </div>
            </div>
          ))}
          <p className="hint small">Use <code>{'${VAR}'}</code> in env values to read from the Hub .env. Running CLIs load MCP changes on their next start.</p>
        </div>
      )}

      {editing && (
        <Modal
          title={editing.old ? `Edit ${editing.old}` : 'Add MCP server'}
          onClose={() => setEditing(null)}
          width={620}
          footer={
            <>
              <Btn onClick={() => setEditing(null)}>Cancel</Btn>
              <Btn
                kind="primary"
                onClick={async () => {
                  let cfg: any;
                  try {
                    cfg = JSON.parse(editing.json);
                  } catch (e: any) {
                    return toast(`JSON error: ${e.message}`, 'error');
                  }
                  try {
                    const rep = await api.putMcp(editing.name, cfg, editing.old);
                    reportToast(rep, 'Saved');
                    setEditing(null);
                    load();
                  } catch (e: any) {
                    toast(e.message, 'error');
                  }
                }}
              >
                Save & sync
              </Btn>
            </>
          }
        >
          <Field label="Name">
            <input className="input mono" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus={!editing.old} />
          </Field>
          <Field label="Config (Claude format)" hint='stdio: "command", "args", "env" · http: "type": "http", "url", "headers"'>
            <textarea className="input mono" rows={12} value={editing.json} onChange={(e) => setEditing({ ...editing, json: e.target.value })} spellCheck={false} />
          </Field>
        </Modal>
      )}
      {collecting && <CollectMcp loose={loose} onClose={() => setCollecting(false)} onDone={load} />}
      {removing && (
        <Confirm
          title={`Remove ${removing}?`}
          danger
          confirm="Remove"
          body="It's removed from the Hub and from every account Euphoria added it to. Accounts that had their own copy keep it."
          onYes={async () => {
            reportToast(await api.deleteMcp(removing), 'Removed');
            load();
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function CollectMcp({ loose, onClose, onDone }: { loose: LooseMcp[]; onClose: () => void; onDone: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const first = new Set<string>();
  const [pick, setPick] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      loose.map((l) => {
        const k = `${l.accountId}/${l.name}`;
        const on = !l.inHub && !first.has(l.name);
        if (on) first.add(l.name);
        return [k, on];
      }),
    ),
  );
  const n = Object.values(pick).filter(Boolean).length;
  const go = async () => {
    const items = loose.filter((l) => pick[`${l.accountId}/${l.name}`]).map((l) => ({ accountId: l.accountId, name: l.name }));
    const rep = await api.collectMcp(items);
    reportToast(rep, 'Collected');
    if (rep.conflicts.length) toast(rep.conflicts[0], 'info');
    onDone();
    onClose();
  };
  return (
    <Modal title="Collect MCP servers into the Hub" onClose={onClose} width={660} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon="download" onClick={go} disabled={!n}>Collect {n}</Btn></>}>
      <p className="hint">If two accounts have a server with the same name, only the first one checked is used. Every config file is backed up before it changes.</p>
      {accounts.map((a) => {
        const list = loose.filter((l) => l.accountId === a.id);
        if (!list.length) return null;
        return (
          <div key={a.id} className="collect-group">
            <div className="collect-acc"><AccMark agent={a.agent} color={a.color} size={14} /> {a.name}</div>
            {list.map((l) => {
              const k = `${l.accountId}/${l.name}`;
              const cfg: any = l.config;
              return (
                <label key={k} className="collect-row">
                  <input type="checkbox" checked={!!pick[k]} onChange={(e) => setPick({ ...pick, [k]: e.target.checked })} />
                  <span className="mono">{l.name}</span>
                  <code className="dim trunc">{cfg.url ?? [cfg.command, ...(cfg.args ?? [])].join(' ')}</code>
                  {l.inHub && <span className="badge b-warn">Hub has a different one</span>}
                </label>
              );
            })}
          </div>
        );
      })}
    </Modal>
  );
}
