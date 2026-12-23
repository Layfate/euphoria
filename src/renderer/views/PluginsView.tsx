import { useCallback, useDeferredValue, useEffect, useState } from 'react';
import type { PluginRow, PluginStateId } from '../../shared/types';
import { api, on, type PluginPreview } from '../api';
import { Icon } from '../components/icons';
import { AccDot, Btn, Confirm, Empty, Field, IconBtn, Modal, PageHead } from '../components/ui';
import { toast, useStore } from '../store';

const LABEL: Record<PluginStateId, string> = {
  installed: 'installed',
  partial: 'installed, but not everything in it works in Codex',
  disabled: 'installed, switched off',
  own: 'has its own copy, not managed here',
  waiting: 'waiting to install',
  installing: 'installing…',
  removing: 'removing…',
  failed: "didn't install",
  off: 'turned off for this account',
  none: 'not installed',
};
const ON: PluginStateId[] = ['installed', 'partial', 'waiting', 'installing', 'failed'];
const BUSY: PluginStateId[] = ['installing', 'removing'];

export function PluginsView() {
  const accounts = useStore((s) => s.accounts);
  const [rows, setRows] = useState<PluginRow[] | null>(null);
  const [query, setQ] = useState('');
  const q = useDeferredValue(query).toLowerCase();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PluginRow | null>(null);
  const load = useCallback(() => api.plugins().then(setRows).catch((e) => toast(e.message, 'error')), []);
  useEffect(() => {
    load();
    return on('plugins:changed', load);
  }, [load]);

  const act = (p: Promise<unknown>) => p.catch((e) => toast(e.message, 'error')).then(load);
  const shown = (rows ?? []).filter((r) => !q || r.key.toLowerCase().includes(q));
  const shared = shown.filter((r) => r.shared);
  const loose = shown.filter((r) => !r.shared);

  const row = (r: PluginRow) => {
    const cells = accounts.filter((a) => r.accounts[a.id] && (r.shared || r.accounts[a.id].state !== 'none'));
    const notes = cells.filter((a) => r.accounts[a.id].note);
    const failed = cells.some((a) => r.accounts[a.id].state === 'failed');
    return (
      <div key={r.key} className="mcp">
        <div className="mcp-main">
          <div className="mcp-name">
            {r.name}
            {r.version && <span className="badge">v{r.version}</span>}
          </div>
          <div className="pl-from">{r.marketplace} · {r.source}</div>
          <div className="acc-chips">
            {cells.map((a) => {
              const st = r.accounts[a.id].state;
              const isOn = ON.includes(st);
              return (
                <button
                  key={a.id}
                  className={`acc-chip pl-${st}`}
                  style={{ ['--acc' as any]: a.color }}
                  aria-pressed={isOn}
                  disabled={BUSY.includes(st)}
                  title={`${a.name}: ${LABEL[st]}${BUSY.includes(st) ? '' : ` · click to turn ${isOn ? 'off' : 'on'}`}`}
                  onClick={() => act(api.setPlugin(r.key, a.id, !isOn))}
                >
                  {BUSY.includes(st) ? <span className="live-dot sm" /> : <AccDot color={a.color} size={6} />}
                  {a.name}
                  {(st === 'failed' || st === 'partial') && <Icon name="alert" size={10} />}
                  {st === 'partial' && <span className="pl-tag">Partial</span>}
                </button>
              );
            })}
          </div>
          {notes.map((a) => (
            <p key={a.id} className={`pl-note${r.accounts[a.id].state === 'failed' ? ' c-fail' : ''}`}>
              <b>{a.name}:</b> {r.accounts[a.id].note}
            </p>
          ))}
        </div>
        <div className="row">
          {failed && <Btn small kind="line" icon="refresh" onClick={() => act(api.retryPlugin(r.key))}>Retry</Btn>}
          {r.shared ? (
            <IconBtn icon="trash" title="Stop sharing" onClick={() => setRemoving(r)} />
          ) : (
            <Btn small kind="line" icon="layers" onClick={() => act(api.sharePlugin(r.key))}>Give to every account</Btn>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <PageHead title="Plugins" sub="Choose a plugin once and every Claude and Codex account installs it, including accounts you add later.">
        <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>Add plugin</Btn>
      </PageHead>
      {rows && rows.length > 0 && (
        <div className="toolbar">
          <div className="search">
            <Icon name="search" size={13} />
            <input placeholder="Search plugins" value={query} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
      )}
      {rows && rows.length === 0 && (
        <Empty icon="puzzle" title="No plugins yet">
          <p>Add one from its GitHub repository. Plugins your accounts already have show up here too.</p>
          <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>Add plugin</Btn>
        </Empty>
      )}
      {shared.length > 0 && <div className="mcp-list">{shared.map(row)}</div>}
      {loose.length > 0 && (
        <>
          <h3 className="group-title">Only on some accounts</h3>
          <div className="mcp-list">{loose.map(row)}</div>
        </>
      )}
      {rows && rows.length > 0 && shown.length === 0 && <p className="dim">No plugin matches “{query}”.</p>}
      {shown.length > 0 && <p className="hint small">Open terminals pick up plugin changes the next time their agent starts.</p>}

      {adding && <AddPlugin onClose={() => setAdding(false)} onDone={load} />}
      {removing && (
        <Confirm
          title={`Stop sharing ${removing.name}?`}
          danger
          confirm="Stop sharing"
          body="It's uninstalled from every account Euphoria installed it on. Accounts that already had it keep their copy."
          onYes={() => act(api.removePlugin(removing.key))}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function AddPlugin({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [source, setSource] = useState('');
  const [found, setFound] = useState<PluginPreview | null>(null);
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = (found?.plugins ?? []).filter((p) => pick[p.key] && !p.shared).map((p) => p.key);

  const look = async () => {
    if (!source.trim() || busy) return;
    setBusy(true);
    setError('');
    setFound(null);
    try {
      const r = await api.previewPlugins(source);
      setFound(r);
      const free = r.plugins.filter((p) => !p.shared);
      setPick(free.length === 1 ? { [free[0].key]: true } : {});
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    try {
      await api.addPlugins(found!.source, found!.gitRef, chosen);
      onDone();
      onClose();
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <Modal
      title="Add plugin"
      onClose={onClose}
      width={620}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          {found ? (
            <Btn kind="primary" icon="download" onClick={add} disabled={!chosen.length}>Install {chosen.length || ''} on every account</Btn>
          ) : (
            <Btn kind="primary" icon="search" onClick={look} disabled={busy || !source.trim()}>{busy ? 'Looking…' : 'Find plugins'}</Btn>
          )}
        </>
      }
    >
      <Field label="Marketplace" hint="A GitHub repository (owner/repo), a git URL, or a folder on this computer.">
        <input
          className="input mono"
          autoFocus
          spellCheck={false}
          placeholder="owner/repo"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setFound(null);
            setError('');
          }}
          onKeyDown={(e) => e.key === 'Enter' && look()}
        />
      </Field>
      {error && <p className="pl-note c-fail" role="alert">{error}</p>}
      {found && (
        <div className="pl-pick">
          {found.plugins.map((p) => (
            <label key={p.key} className={`pl-option${p.shared ? ' off' : ''}`}>
              <input type="checkbox" disabled={p.shared} checked={p.shared || !!pick[p.key]} onChange={(e) => setPick({ ...pick, [p.key]: e.target.checked })} />
              <span>
                <b className="mono">{p.name}</b>
                {p.shared && <span className="badge b-ok">already added</span>}
                {p.description && <span className="pl-about">{p.description}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
      <p className="hint small">Plugins can run code on your computer. Only add ones from people you trust.</p>
    </Modal>
  );
}
