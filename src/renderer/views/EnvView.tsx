import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EnvVar } from '../../shared/types';
import { api } from '../api';
import { OS, SECURE_STORE } from '../platform';
import { Icon } from '../components/icons';
import { AccMark } from '../components/logos';
import { Btn, Confirm, Field, Modal, PageHead, Toggle } from '../components/ui';
import { toast, updateSettings, useStore } from '../store';

const GLOBAL = 'global';
const AUTO_HIDE_MS = 20_000;
const rowId = (v: { key: string; scope: string; secret: boolean }) => `${v.scope}|${v.secret ? 1 : 0}|${v.key}`;
const SECRETISH = /(KEY|TOKEN|SECRET|PASSW|PWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|_PAT$|^PAT_)/i;
const dots = (n: number) => '•'.repeat(Math.min(16, Math.max(8, n)));

type Tab = 'vars' | 'raw' | 'security';

export function EnvView() {
  const [tab, setTab] = useState<Tab>('vars');
  const [vars, setVars] = useState<EnvVar[]>([]);
  const [plainSecrets, setPlainSecrets] = useState<string[]>([]);
  const [secure, setSecure] = useState(true);
  const [editing, setEditing] = useState<EnvVar | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    const r = await api.envList();
    setVars(r.vars);
    setPlainSecrets(r.plaintextSecrets);
    setSecure(r.secureStorage);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const secrets = vars.filter((v) => v.secret).length;

  return (
    <div className="page env-page">
      <PageHead
        title="Env & Secrets"
        sub={`${vars.length} variable${vars.length === 1 ? '' : 's'}${secrets ? `, ${secrets} secret${secrets === 1 ? '' : 's'}` : ''}. Shared with every agent and MCP server that reads \${VAR}; secrets are encrypted on this computer and handed only to the processes that need them.`}
      >
        <Btn kind="line" icon="upload" onClick={() => setImporting(true)}>Import .env</Btn>
        <Btn kind="line" icon="download" onClick={() => setExporting(true)}>Export</Btn>
        <Btn kind="primary" icon="plus" onClick={() => setEditing('new')}>Add variable</Btn>
      </PageHead>

      <div className="env-tabs" role="tablist">
        <button role="tab" className={tab === 'vars' ? 'on' : ''} onClick={() => setTab('vars')}>
          Variables <b>{vars.length}</b>
        </button>
        <button role="tab" className={tab === 'raw' ? 'on' : ''} onClick={() => setTab('raw')}>
          Raw editor
        </button>
        <button role="tab" className={tab === 'security' ? 'on' : ''} onClick={() => setTab('security')}>
          Security
        </button>
      </div>

      {tab === 'vars' && <VarsTab vars={vars} plainSecrets={plainSecrets} secure={secure} reload={load} onEdit={setEditing} />}
      {tab === 'raw' && <RawTab onSaved={load} />}
      {tab === 'security' && <SecurityTab secure={secure} />}

      {editing && <VarModal initial={editing === 'new' ? null : editing} secure={secure} onClose={() => setEditing(null)} onSaved={load} />}
      {importing && <ImportModal secure={secure} onClose={() => setImporting(false)} onDone={load} />}
      {exporting && <ExportModal onClose={() => setExporting(false)} />}
    </div>
  );
}

/* ================= Variables ================= */

function ScopeLabel({ scope }: { scope: string }) {
  const acc = useStore((s) => s.accounts.find((a) => a.id === scope));
  if (scope === GLOBAL)
    return (
      <span className="env-scope">
        <Icon name="globe" size={13} /> Global
      </span>
    );
  return <span className="env-scope">{acc ? <><AccMark agent={acc.agent} color={acc.color} size={13} /> {acc.name}</> : 'Removed account'}</span>;
}

function VarsTab({ vars, plainSecrets, secure, reload, onEdit }: { vars: EnvVar[]; plainSecrets: string[]; secure: boolean; reload: () => void; onEdit: (v: EnvVar) => void }) {
  const accounts = useStore((s) => s.accounts);
  const mask = useStore((s) => s.settings.envMask);
  const autoHide = useStore((s) => s.settings.envAutoHide);
  const [query, setQ] = useState('');
  const q = useDeferredValue(query);
  const [scope, setScope] = useState('all');
  const [shown, setShown] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<EnvVar | null>(null);
  const timers = useRef<Record<string, number>>({});

  useEffect(() => () => Object.values(timers.current).forEach(clearTimeout), []);
  // a reload can rename or remove rows; drop revealed values that no longer match
  useEffect(() => {
    const ids = new Set(vars.map(rowId));
    setShown((s) => Object.fromEntries(Object.entries(s).filter(([k]) => ids.has(k))));
  }, [vars]);

  const hide = (id: string) => {
    clearTimeout(timers.current[id]);
    setShown(({ [id]: _, ...rest }) => rest);
  };
  const reveal = async (v: EnvVar) => {
    const id = rowId(v);
    if (id in shown) return hide(id);
    const value = v.secret ? await api.envReveal(v.key, v.scope, true) : v.value ?? '';
    setShown((s) => ({ ...s, [id]: value }));
    clearTimeout(timers.current[id]);
    if (autoHide) timers.current[id] = window.setTimeout(() => hide(id), AUTO_HIDE_MS);
  };
  const copy = async (v: EnvVar) => {
    const value = v.secret ? await api.envReveal(v.key, v.scope, true) : v.value ?? '';
    await navigator.clipboard.writeText(value);
    toast(`Copied ${v.key}`, 'ok');
  };
  const flip = async (v: EnvVar) => {
    try {
      await api.envPut({ key: v.key, scope: v.scope, secret: !v.secret, old: { key: v.key, scope: v.scope, secret: v.secret } });
      toast(v.secret ? `${v.key} is now stored as plain text` : `${v.key} moved to secure storage`, 'ok');
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const list = useMemo(() => {
    const order = (s: string) => (s === GLOBAL ? -1 : accounts.findIndex((a) => a.id === s));
    return vars
      .filter((v) => (scope === 'all' || v.scope === scope) && (!q || v.key.toLowerCase().includes(q.toLowerCase())))
      .sort((a, b) => order(a.scope) - order(b.scope) || a.key.localeCompare(b.key));
  }, [vars, scope, q, accounts]);

  return (
    <>
      {plainSecrets.length > 0 && secure && (
        <div className="env-banner">
          <Icon name="alert" size={15} />
          <div className="grow">
            <b>{plainSecrets.length === 1 ? '1 value looks like a secret' : `${plainSecrets.length} values look like secrets`} but sits in plain text</b> in <code>hub/.env</code>:{' '}
            <span className="mono">{plainSecrets.slice(0, 6).join(', ')}{plainSecrets.length > 6 ? ' …' : ''}</span>
          </div>
          <Btn
            kind="primary"
            small
            icon="lock"
            onClick={async () => {
              try {
                const n = await api.envMoveToSecure(plainSecrets);
                toast(`Moved ${n} to secure storage. They're no longer in the .env file.`, 'ok');
                reload();
              } catch (e: any) {
                toast(e.message, 'error');
              }
            }}
          >
            Move to secure storage
          </Btn>
        </div>
      )}

      <div className="env-card">
        <div className="env-toolbar">
          <div className="search">
            <Icon name="search" size={13} />
            <input placeholder="Search variables" value={query} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="input slim" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All scopes</option>
            <option value={GLOBAL}>Global</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>

        {list.length === 0 ? (
          <p className="dim env-empty">{vars.length ? 'Nothing matches.' : 'No variables yet. Add one, or import an existing .env file.'}</p>
        ) : (
          <table className="env-table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Value</th>
                <th>Scope</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {list.map((v) => {
                const id = rowId(v);
                const open = id in shown;
                const plainVisible = !v.secret && !mask;
                return (
                  <tr key={id} className={open ? 'revealed' : ''}>
                    <td className="env-key">
                      {v.secret ? <Icon name="lock" size={12} className="env-lock" /> : <span className="env-lock-sp" />}
                      <span className="mono">{v.key}</span>
                    </td>
                    <td className="env-val">
                      {v.missing ? (
                        <span className="c-fail">can't decrypt, set it again</span>
                      ) : open || plainVisible ? (
                        <span className="mono env-plain" title={open ? shown[id] : v.value}>{(open ? shown[id] : v.value) || <i className="dim">empty</i>}</span>
                      ) : (
                        <span className="env-dots">{dots(v.length)}</span>
                      )}
                    </td>
                    <td><ScopeLabel scope={v.scope} /></td>
                    <td className="env-actions">
                      {!plainVisible && !v.missing && (
                        <button className="icon-btn" onClick={() => reveal(v)} title={open ? 'Hide' : autoHide ? 'Reveal (hides again in 20 s)' : 'Reveal'} aria-label={open ? 'Hide value' : 'Reveal value'}>
                          <Icon name={open ? 'eyeOff' : 'eye'} size={14} />
                        </button>
                      )}
                      <div className="env-menu-wrap">
                        <button className={`icon-btn${menu === id ? ' active' : ''}`} onClick={() => setMenu(menu === id ? null : id)} title="More" aria-label="More actions">
                          <Icon name="more" size={15} strokeWidth={3} />
                        </button>
                        {menu === id && (
                          <RowMenu onClose={() => setMenu(null)}>
                            <button onClick={() => onEdit(v)}><Icon name="edit" size={13} /> Edit</button>
                            {!v.missing && <button onClick={() => copy(v)}><Icon name="copy" size={13} /> Copy value</button>}
                            {secure && !v.missing && (
                              <button onClick={() => flip(v)}>
                                <Icon name={v.secret ? 'unlock' : 'lock'} size={13} /> {v.secret ? 'Store as plain text' : 'Make secret'}
                              </button>
                            )}
                            <hr />
                            <button className="danger" onClick={() => setDeleting(v)}><Icon name="trash" size={13} /> Delete</button>
                          </RowMenu>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="env-foot">
          <Icon name="shield" size={13} />
          {secure ? `Secrets are encrypted with ${SECURE_STORE} and stay masked until you reveal one.` : 'Secure storage is unavailable on this system, so everything is stored as plain text.'}
        </div>
      </div>

      {deleting && (
        <Confirm
          title={`Delete ${deleting.key}?`}
          danger
          confirm="Delete"
          body={<>New terminals won't get it any more. Terminals already open keep their copy until they restart.</>}
          onYes={async () => {
            await api.envDelete(deleting.key, deleting.scope, deleting.secret);
            toast(`Deleted ${deleting.key}`, 'ok');
            reload();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function RowMenu({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => window.addEventListener('mousedown', down), 0);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return (
    <div className="env-menu" ref={ref} onClick={onClose}>
      {children}
    </div>
  );
}

/* ================= Add / edit ================= */

function VarModal({ initial, secure, onClose, onSaved }: { initial: EnvVar | null; secure: boolean; onClose: () => void; onSaved: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const [key, setKey] = useState(initial?.key ?? '');
  const [value, setValue] = useState(initial && !initial.secret ? initial.value ?? '' : '');
  const [scope, setScope] = useState(initial?.scope ?? GLOBAL);
  const [secret, setSecret] = useState(initial ? initial.secret : true);
  const [touched, setTouched] = useState(!!initial);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const editingSecret = !!initial?.secret;

  const onKey = (k: string) => {
    const clean = k.replace(/\s+/g, '_');
    setKey(clean);
    if (!touched && secure) setSecret(SECRETISH.test(clean) || clean === '');
  };

  const save = async () => {
    setBusy(true);
    try {
      const keepValue = editingSecret && value === '';
      await api.envPut({
        key: key.trim(),
        scope,
        secret: secure && secret,
        value: keepValue ? undefined : value,
        old: initial ? { key: initial.key, scope: initial.scope, secret: initial.secret } : undefined,
      });
      toast(initial ? `Saved ${key}` : `Added ${key}. New terminals get it right away.`, 'ok');
      onSaved();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const multiline = value.includes('\n');
  return (
    <Modal
      title={initial ? `Edit ${initial.key}` : 'Add variable'}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" onClick={save} disabled={busy || !key.trim() || (!initial && value === '')}>{initial ? 'Save' : 'Add variable'}</Btn>
        </>
      }
    >
      <Field label="Name">
        <input className="input mono" autoFocus={!initial} value={key} onChange={(e) => onKey(e.target.value)} placeholder="GITHUB_TOKEN" spellCheck={false} />
      </Field>
      <Field label="Value" hint={editingSecret ? 'Leave empty to keep the current value.' : undefined}>
        <div className="env-value-input">
          {multiline || (show && value.length > 60) ? (
            <textarea className="input mono" rows={4} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
          ) : (
            <input
              className="input mono"
              type={secret && !show ? 'password' : 'text'}
              autoFocus={!!initial}
              value={value}
              placeholder={editingSecret ? '•••••••• (unchanged)' : ''}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key.trim() && save()}
              spellCheck={false}
            />
          )}
          {secret && (
            <button className="icon-btn" onClick={() => setShow(!show)} title={show ? 'Hide' : 'Show'} aria-label={show ? 'Hide value' : 'Show value'}>
              <Icon name={show ? 'eyeOff' : 'eye'} size={14} />
            </button>
          )}
        </div>
      </Field>
      <Field label="Scope" hint={scope === GLOBAL ? 'Every agent account gets it.' : 'Only terminals of this account get it.'}>
        <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value={GLOBAL}>Global (all agents)</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </Field>
      <div className="env-secret-row">
        <Toggle
          on={secure && secret}
          disabled={!secure}
          onChange={(v) => {
            setSecret(v);
            setTouched(true);
          }}
          label="Secret"
        />
        <span className="hint small inline">
          {!secure
            ? 'Secure storage is unavailable on this system.'
            : secret
              ? `Encrypted with ${SECURE_STORE}, never written to .env, redacted from logs.`
              : scope === GLOBAL
                ? 'Stored as plain text in hub/.env.'
                : 'Stored as plain text in euphoria.json.'}
        </span>
      </div>
    </Modal>
  );
}

/* ================= Import / export ================= */

function ImportModal({ secure, onClose, onDone }: { secure: boolean; onClose: () => void; onDone: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const [scope, setScope] = useState(GLOBAL);
  const [mode, setMode] = useState<'auto' | 'all' | 'none'>(secure ? 'auto' : 'none');
  const go = async () => {
    try {
      const r = await api.envImport(scope, mode);
      if (!r) return;
      toast(`Imported: ${r.added} added, ${r.updated} updated`, 'ok');
      onDone();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Import .env" onClose={onClose} width={500} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon="upload" onClick={go}>Choose file…</Btn></>}>
      <Field label="Into scope">
        <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value={GLOBAL}>Global (all agents)</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Store as secrets" hint="Names with KEY, TOKEN, SECRET, PASSWORD, AUTH… count as secrets in Auto. Existing names are overwritten.">
        <div className="seg">
          <button className={mode === 'auto' ? 'on' : ''} onClick={() => setMode('auto')} disabled={!secure}>Auto-detect</button>
          <button className={mode === 'all' ? 'on' : ''} onClick={() => setMode('all')} disabled={!secure}>Everything</button>
          <button className={mode === 'none' ? 'on' : ''} onClick={() => setMode('none')}>Nothing (plain text)</button>
        </div>
      </Field>
    </Modal>
  );
}

function ExportModal({ onClose }: { onClose: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const [scope, setScope] = useState(GLOBAL);
  const [withSecrets, setWithSecrets] = useState(false);
  const go = async () => {
    try {
      const f = await api.envExport(scope, withSecrets);
      if (!f) return;
      toast(`Exported to ${f}`, 'ok');
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Export .env" onClose={onClose} width={500} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon="download" onClick={go}>Save as…</Btn></>}>
      <Field label="Scope">
        <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value={GLOBAL}>Global</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </Field>
      <Toggle on={withSecrets} onChange={setWithSecrets} label="Include secret values" />
      <p className={`hint small${withSecrets ? ' c-fail' : ''}`}>
        {withSecrets ? 'The file will hold your secrets in plain text. Keep it somewhere safe and delete it when you are done.' : 'Secrets are listed as commented-out names without their values.'}
      </p>
    </Modal>
  );
}

/* ================= Raw editor ================= */

function RawTab({ onSaved }: { onSaved: () => void }) {
  const [text, setText] = useState('');
  const [orig, setOrig] = useState('');
  const [reveal, setReveal] = useState(false);
  useEffect(() => {
    api.getEnv().then((t) => {
      setText(t);
      setOrig(t);
    });
  }, []);
  const masked = text
    .split(/\r?\n/)
    .map((l) => {
      const m = l.match(/^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=\s*)(.*)$/);
      return m && !l.trim().startsWith('#') ? m[1] + (m[2] ? '•'.repeat(Math.min(24, Math.max(6, m[2].length))) : '') : l;
    })
    .join('\n');
  const save = async () => {
    await api.setEnv(text);
    setOrig(text);
    onSaved();
    toast('Saved. New terminals get it right away.', 'ok');
  };
  return (
    <div className="env-raw">
      <div className="env-raw-bar">
        <span className="dim">
          <code>~/.euphoria/hub/.env</code>: Global plain-text variables only. Secrets live in encrypted storage and don't appear here.
        </span>
        <span className="grow" />
        <Btn kind="line" small icon={reveal ? 'eyeOff' : 'eye'} onClick={() => setReveal(!reveal)}>{reveal ? 'Hide values' : 'Show & edit'}</Btn>
        <Btn kind="primary" small onClick={save} disabled={text === orig}>Save</Btn>
      </div>
      {reveal ? (
        <textarea
          className="input mono env-editor"
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          autoFocus
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 's') {
              e.preventDefault();
              save();
            }
          }}
        />
      ) : (
        <pre className="input mono env-editor masked" onDoubleClick={() => setReveal(true)}>{masked}</pre>
      )}
      <p className="hint small">Values are masked until you choose to show them. Double-click to edit, Ctrl+S saves.</p>
    </div>
  );
}

/* ================= Security ================= */

function SecurityTab({ secure }: { secure: boolean }) {
  const s = useStore((st) => st.settings);
  const rows: { name: string; hint: string; control: ReactNode }[] = [
    { name: 'Mask values', hint: 'Plain values are hidden too until you reveal them. Secrets are always masked.', control: <Toggle on={s.envMask} onChange={(v) => updateSettings({ envMask: v })} /> },
    { name: 'Reveal individual values', hint: 'One value at a time, with the eye button.', control: <span className="env-static">Manual</span> },
    { name: 'Hide revealed values again', hint: 'A revealed value is masked again after 20 seconds.', control: <Toggle on={s.envAutoHide} onChange={(v) => updateSettings({ envAutoHide: v })} /> },
    { name: 'Secure credential storage', hint: OS === 'windows' ? 'Secret values are encrypted with Windows DPAPI (your Windows sign-in) in secrets.bin, never in .env.' : `Secret values are encrypted in secrets.bin with a key kept in ${SECURE_STORE}, never in .env.`, control: <span className={`badge ${secure ? 'b-ok' : 'b-warn'}`}>{secure ? 'On' : 'Unavailable'}</span> },
    { name: 'Give secrets to plain shells', hint: 'Agent terminals always get Global secrets. Plain shell tabs only get them when this is on.', control: <Toggle on={s.envShellSecrets} onChange={(v) => updateSettings({ envShellSecrets: v })} /> },
    { name: 'Redact secrets from logs', hint: 'Secret values are shown as [secret NAME] in Workflow graphs.', control: <Toggle on={s.envRedact} onChange={(v) => updateSettings({ envRedact: v })} /> },
    { name: 'Account-specific variables', hint: 'Pick an account as the scope; it overrides a Global variable with the same name.', control: <span className="env-static">Supported</span> },
    { name: 'Raw .env editor', hint: 'For Global plain-text variables.', control: <span className="env-static">Available</span> },
    { name: 'Import / export .env', hint: 'Import auto-detects secrets. Export leaves secret values out unless you ask.', control: <span className="env-static">Supported</span> },
  ];
  return (
    <div className="env-card">
      <table className="env-table env-sec">
        <thead>
          <tr>
            <th>Setting</th>
            <th className="right">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>
                <div className="env-sec-name">{r.name}</div>
                <div className="env-sec-hint">{r.hint}</div>
              </td>
              <td className="right">{r.control}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="env-foot">
        <Icon name="shield" size={13} />
        Masking only hides values on screen. What keeps secrets safe is that they're encrypted at rest and only given to the processes that need them.
      </div>
    </div>
  );
}
