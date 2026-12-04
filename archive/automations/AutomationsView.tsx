import { useCallback, useEffect, useState } from 'react';
import type { Automation, AutomationRun, AutomationTemplate, AutomationTrigger } from '../../shared/types';
import { api, on } from '../api';
import { Icon } from '../components/icons';
import { AccMark } from '../components/logos';
import { Btn, Confirm, Empty, Field, IconBtn, Modal, PageHead, Toggle } from '../components/ui';
import { fmtAgo, fmtDur, shortPath, toast, useStore } from '../store';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function describeTrigger(t: AutomationTrigger, home: string) {
  switch (t.kind) {
    case 'manual': return 'Run on demand';
    case 'interval': return `Every ${t.minutes ?? 60} min`;
    case 'daily': return `Every day at ${t.time ?? '09:00'}`;
    case 'weekdays': return `Weekdays at ${t.time ?? '09:00'}`;
    case 'weekly': return `${DAYS[t.day ?? 1]}s at ${t.time ?? '09:00'}`;
    case 'folder': return `When ${t.pattern || 'files'} land in ${shortPath(t.folder ?? '', home) || '…'}`;
  }
}

function fmtWhen(ts: number) {
  const d = ts - Date.now();
  if (d < 60_000) return 'in <1 min';
  if (d < 3600_000) return `in ${Math.round(d / 60_000)} min`;
  if (d < 86400_000) return `in ${Math.round(d / 3600_000)} h`;
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

const ACCESS = {
  read: { label: 'Read only', hint: 'Can read files and answer. Output is saved by Euphoria.' },
  edit: { label: 'Can edit files', hint: 'Can create and change files in its folder (e.g. append to a CSV).' },
  full: { label: 'Full access', hint: 'Runs commands without asking. Only for tasks you trust completely.' },
} as const;

export function AutomationsView() {
  const [data, setData] = useState<{ automations: Automation[]; runs: AutomationRun[]; templates: AutomationTemplate[]; outRoot: string } | null>(null);
  const [editing, setEditing] = useState<Partial<Automation> | null>(null);
  const [picking, setPicking] = useState(false);
  const [removing, setRemoving] = useState<Automation | null>(null);
  const [viewing, setViewing] = useState<{ run: AutomationRun; text: string } | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const accounts = useStore((s) => s.accounts);
  const home = useStore((s) => s.home);
  const [, tick] = useState(0);

  const load = useCallback(async () => setData(await api.automations()), []);
  useEffect(() => {
    load();
    const off = on('auto:update', load);
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [load]);

  if (!data) return null;
  const acc = (id: string) => accounts.find((a) => a.id === id);
  const runs = data.runs.filter((r) => !filter || r.automationId === filter);

  const fromTemplate = (t?: AutomationTemplate) => {
    setPicking(false);
    setEditing({
      name: t?.name ?? '',
      description: t?.description,
      prompt: t?.prompt ?? '',
      trigger: t ? { ...t.trigger } : { kind: 'manual' },
      access: t?.access ?? 'read',
      accountId: accounts[0]?.id,
      notify: true,
      timeoutMin: 20,
      enabled: true,
      template: t?.id,
    });
  };

  return (
    <div className="page">
      <PageHead title="Automations" sub="General business tasks that run on their own: on a schedule, when files arrive, or on demand. They run as real CLI sessions, so they use the account's normal usage, and they show up live in Workflow.">
        <Btn kind="line" icon="folder" onClick={() => api.openPath(data.outRoot)}>Outputs</Btn>
        <Btn kind="primary" icon="plus" onClick={() => setPicking(true)}>New automation</Btn>
      </PageHead>

      {data.automations.length === 0 ? (
        <>
          <Empty icon="zap" title="No automations yet">
            <p>Start from a template below. Every one can be edited: pick the account, the folder, the schedule and the prompt.</p>
          </Empty>
          <TemplateGrid templates={data.templates} onPick={fromTemplate} home={home} />
        </>
      ) : (
        <div className="auto-list">
          {data.automations.map((a) => {
            const account = acc(a.accountId);
            const last = data.runs.find((r) => r.automationId === a.id);
            const live = data.runs.find((r) => r.automationId === a.id && r.status === 'running');
            return (
              <div key={a.id} className={`auto${a.enabled ? '' : ' disabled'}${live ? ' live' : ''}`} style={{ ['--acc' as any]: account?.color ?? 'var(--dim)' }}>
                <div className="auto-main">
                  <div className="auto-name">
                    {a.name}
                    <span className={`badge access-${a.access}`}>{ACCESS[a.access].label}</span>
                  </div>
                  <div className="auto-meta">
                    <span><Icon name={a.trigger.kind === 'folder' ? 'folder' : a.trigger.kind === 'manual' ? 'play' : 'clock'} size={12} /> {describeTrigger(a.trigger, home)}</span>
                    {account && <span><AccMark agent={account.agent} color={account.color} size={13} /> {account.name}</span>}
                    {a.cwd && <span className="trunc"><Icon name="folder" size={12} /> {shortPath(a.cwd, home)}</span>}
                  </div>
                  <div className="auto-status">
                    {live ? (
                      <span className="c-run"><span className="live-dot" /> Running · {fmtDur(Date.now() - live.startedAt)} · {live.trigger}</span>
                    ) : last ? (
                      <button className={`run-pill s-${last.status}`} onClick={async () => setViewing({ run: last, text: await api.runOutput(last.id) })}>
                        {last.status === 'ok' ? '✓' : last.status === 'fail' ? '✕' : '■'} {last.status === 'ok' ? 'Succeeded' : last.status === 'fail' ? 'Failed' : 'Cancelled'} {fmtAgo(last.endedAt ?? last.startedAt)} ago
                      </button>
                    ) : (
                      <span className="dim">Never run</span>
                    )}
                    {a.enabled && a.nextRun && !live && <span className="dim">Next {fmtWhen(a.nextRun)}</span>}
                    {a.enabled && a.trigger.kind === 'folder' && !live && <span className="dim">Watching</span>}
                  </div>
                </div>
                <div className="auto-actions">
                  <Toggle on={a.enabled} onChange={async (v) => { await api.enableAutomation(a.id, v); load(); }} />
                  {live ? (
                    <Btn small kind="line" icon="x" onClick={() => api.cancelRun(live.id)}>Stop</Btn>
                  ) : (
                    <Btn small kind="line" icon="play" onClick={async () => { await api.runAutomation(a.id); toast(`Started ${a.name}`, 'info'); }}>Run now</Btn>
                  )}
                  <IconBtn icon="history" title="Show runs" active={filter === a.id} onClick={() => setFilter(filter === a.id ? null : a.id)} />
                  <IconBtn icon="edit" title="Edit" onClick={() => setEditing(a)} />
                  <IconBtn icon="trash" title="Delete" onClick={() => setRemoving(a)} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {data.runs.length > 0 && (
        <section className="runs">
          <h3 className="group-title">
            Run history{filter ? ` · ${data.automations.find((a) => a.id === filter)?.name ?? ''}` : ''}
            {filter && <button className="link" onClick={() => setFilter(null)}> (show all)</button>}
          </h3>
          <table className="matrix runs-table">
            <thead>
              <tr><th>When</th><th>Automation</th><th>Trigger</th><th>Status</th><th>Took</th><th>Output</th></tr>
            </thead>
            <tbody>
              {runs.slice(0, 50).map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{r.name}</td>
                  <td className="dim trunc" style={{ maxWidth: 220 }}>{r.trigger}</td>
                  <td><span className={`badge s-${r.status === 'ok' ? 'ok' : r.status === 'running' ? 'running' : 'fail'}`}>{r.status}</span></td>
                  <td className="mono">{r.endedAt ? fmtDur(r.endedAt - r.startedAt) : fmtDur(Date.now() - r.startedAt)}</td>
                  <td className="out-cell">
                    {r.outputFile ? (
                      <button className="link trunc" onClick={async () => setViewing({ run: r, text: await api.runOutput(r.id) })} title={r.error || r.excerpt}>
                        {r.error && r.status !== 'ok' ? r.error : r.excerpt || 'Open'}
                      </button>
                    ) : (
                      <span className="dim trunc">{r.error ?? '…'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {data.automations.length > 0 && (
        <section>
          <h3 className="group-title">Templates</h3>
          <TemplateGrid templates={data.templates} onPick={fromTemplate} home={home} />
        </section>
      )}

      {picking && (
        <Modal title="New automation" onClose={() => setPicking(false)} width={860}>
          <TemplateGrid templates={data.templates} onPick={fromTemplate} home={home} blank={() => fromTemplate()} />
        </Modal>
      )}
      {editing && <EditAutomation a={editing} onClose={() => setEditing(null)} onSaved={load} />}
      {removing && (
        <Confirm title={`Delete “${removing.name}”?`} danger confirm="Delete" body="The automation stops and is removed. Its saved outputs stay on disk." onYes={async () => { await api.deleteAutomation(removing.id); load(); }} onClose={() => setRemoving(null)} />
      )}
      {viewing && (
        <Modal
          title={`${viewing.run.name} · ${new Date(viewing.run.startedAt).toLocaleString()}`}
          onClose={() => setViewing(null)}
          width={820}
          footer={
            <>
              {viewing.run.outputFile && <Btn kind="line" icon="external" onClick={() => api.openPath(viewing.run.outputFile!)}>Open file</Btn>}
              <Btn kind="line" onClick={() => { navigator.clipboard.writeText(viewing.text.replace(/^<!--[\s\S]*?-->\s*/, '')); toast('Copied', 'ok'); }}>Copy</Btn>
              <Btn kind="primary" onClick={() => setViewing(null)}>Close</Btn>
            </>
          }
        >
          {viewing.run.error && viewing.run.status !== 'ok' && <p className="c-fail">{viewing.run.error}</p>}
          <pre className="ndp-pre output-pre">{viewing.text.replace(/^<!--[\s\S]*?-->\s*/, '') || '(no output)'}</pre>
        </Modal>
      )}
    </div>
  );
}

function TemplateGrid({ templates, onPick, home, blank }: { templates: AutomationTemplate[]; onPick: (t: AutomationTemplate) => void; home: string; blank?: () => void }) {
  return (
    <div className="tpl-grid">
      {blank && (
        <button className="tpl blank" onClick={blank}>
          <Icon name="plus" size={18} />
          <b>Blank automation</b>
          <span>Write your own prompt and pick a trigger.</span>
        </button>
      )}
      {templates.map((t) => (
        <button key={t.id} className="tpl" onClick={() => onPick(t)}>
          <div className="tpl-top">
            <Icon name={t.trigger.kind === 'folder' ? 'folder' : t.trigger.kind === 'manual' ? 'play' : 'clock'} size={14} />
            <span>{describeTrigger(t.trigger, home)}</span>
          </div>
          <b>{t.name}</b>
          <span>{t.description}</span>
        </button>
      ))}
    </div>
  );
}

function EditAutomation({ a: initial, onClose, onSaved }: { a: Partial<Automation>; onClose: () => void; onSaved: () => void }) {
  const accounts = useStore((s) => s.accounts);
  const recent = useStore((s) => s.recentDirs);
  const home = useStore((s) => s.home);
  const [a, setA] = useState<Partial<Automation>>({ cwd: initial.cwd || recent[0] || home, ...initial });
  const t = a.trigger ?? { kind: 'manual' };
  const setT = (p: Partial<AutomationTrigger>) => setA({ ...a, trigger: { ...t, ...p } });
  const runnable = accounts;

  const save = async () => {
    try {
      const trigger = { ...t };
      if (trigger.kind === 'folder' && !trigger.folder) trigger.folder = a.cwd;
      await api.saveAutomation({ ...a, trigger, name: a.name?.trim() || 'Automation' } as Automation);
      toast(`Saved “${a.name || 'Automation'}”`, 'ok');
      onSaved();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const pick = async (key: 'cwd' | 'outputDir' | 'folder') => {
    const d = await api.pickDir(key === 'folder' ? t.folder || a.cwd : (a as any)[key] || a.cwd);
    if (!d) return;
    if (key === 'folder') setT({ folder: d });
    else setA({ ...a, [key]: d });
  };

  return (
    <Modal title={initial.id ? `Edit ${initial.name}` : 'New automation'} onClose={onClose} width={720} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={save}>Save</Btn></>}>
      <div className="row2">
        <Field label="Name">
          <input className="input" value={a.name ?? ''} onChange={(e) => setA({ ...a, name: e.target.value })} autoFocus />
        </Field>
        <Field label="Run with account">
          <select className="input" value={a.accountId ?? ''} onChange={(e) => setA({ ...a, accountId: e.target.value })}>
            {runnable.map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Working folder" hint="The agent runs here and can read these files.">
        <div className="row">
          <input className="input grow mono" value={a.cwd ?? ''} onChange={(e) => setA({ ...a, cwd: e.target.value })} />
          <Btn kind="line" icon="folder" onClick={() => pick('cwd')}>Browse</Btn>
        </div>
      </Field>

      <Field label="When">
        <div className="seg">
          {(['manual', 'interval', 'daily', 'weekdays', 'weekly', 'folder'] as const).map((k) => (
            <button key={k} className={t.kind === k ? 'on' : ''} onClick={() => setT({ kind: k })}>
              {{ manual: 'On demand', interval: 'Every N min', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', folder: 'New file' }[k]}
            </button>
          ))}
        </div>
      </Field>
      {t.kind === 'interval' && (
        <Field label="Every (minutes)" hint="Minimum 5.">
          <input className="input" type="number" min={5} value={t.minutes ?? 60} onChange={(e) => setT({ minutes: Number(e.target.value) })} />
        </Field>
      )}
      {(t.kind === 'daily' || t.kind === 'weekdays' || t.kind === 'weekly') && (
        <div className="row2">
          {t.kind === 'weekly' && (
            <Field label="Day">
              <select className="input" value={t.day ?? 1} onChange={(e) => setT({ day: Number(e.target.value) })}>
                {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </Field>
          )}
          <Field label="Time" hint="If Euphoria was closed at that time, it runs once when you open it later that day.">
            <input className="input" type="time" value={t.time ?? '09:00'} onChange={(e) => setT({ time: e.target.value })} />
          </Field>
        </div>
      )}
      {t.kind === 'folder' && (
        <div className="row2">
          <Field label="Watch folder" hint="Files already there are skipped; only new ones trigger a run.">
            <div className="row">
              <input className="input grow mono" value={t.folder ?? ''} placeholder={a.cwd} onChange={(e) => setT({ folder: e.target.value })} />
              <Btn kind="line" icon="folder" onClick={() => pick('folder')} />
            </div>
          </Field>
          <Field label="File types">
            <input className="input mono" value={t.pattern ?? '*'} onChange={(e) => setT({ pattern: e.target.value })} />
          </Field>
        </div>
      )}

      <Field label="What to do" hint={<>Variables: <code>{'{{date}}'}</code> <code>{'{{time}}'}</code> <code>{'{{file}}'}</code> (the new file) <code>{'{{folder}}'}</code> <code>{'{{output}}'}</code></>}>
        <textarea className="input mono" rows={8} value={a.prompt ?? ''} onChange={(e) => setA({ ...a, prompt: e.target.value })} spellCheck={false} />
      </Field>

      <Field label="Access">
        <div className="access-pick">
          {(Object.keys(ACCESS) as (keyof typeof ACCESS)[]).map((k) => (
            <button key={k} className={`access-opt${a.access === k ? ' on' : ''} access-${k}`} onClick={() => setA({ ...a, access: k })}>
              <b>{ACCESS[k].label}</b>
              <span>{ACCESS[k].hint}</span>
            </button>
          ))}
        </div>
      </Field>

      <div className="row2">
        <Field label="Save outputs to" hint="Each run's answer is saved as a .md file. Empty = ~/.euphoria/automations/output">
          <div className="row">
            <input className="input grow mono" value={a.outputDir ?? ''} onChange={(e) => setA({ ...a, outputDir: e.target.value })} />
            <Btn kind="line" icon="folder" onClick={() => pick('outputDir')} />
          </div>
        </Field>
        <Field label="Stop after (minutes)">
          <input className="input" type="number" min={1} value={a.timeoutMin ?? 20} onChange={(e) => setA({ ...a, timeoutMin: Number(e.target.value) })} />
        </Field>
      </div>
      <div className="row gap">
        <Toggle on={a.notify ?? true} onChange={(v) => setA({ ...a, notify: v })} label="Windows notification when it finishes" />
        <Toggle on={a.enabled ?? true} onChange={(v) => setA({ ...a, enabled: v })} label="Enabled" />
      </div>
      <p className="hint small">Schedules and folder watches run while Euphoria is open (it can sit minimized). Runs use this account's normal usage.</p>
    </Modal>
  );
}
