import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { api } from '../api';
import { updateSettings, useStore } from '../store';
import { Btn } from './ui';

const REPO = 'Layfate/euphoria';
const KEY = 'euphoria.update';
const DAY = 86_400_000;

interface Saved { at: number; tag?: string; hidden?: string }
const saved = (): Saved => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '') as Saved;
  } catch {
    return { at: 0 };
  }
};
const save = (s: Saved) => localStorage.setItem(KEY, JSON.stringify(s));

const parts = (v: string) => v.replace(/^v/, '').split('.').map(Number);
export function isNewer(tag: string, current: string) {
  const [a, b] = [parts(tag), parts(current)];
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

/** The newest published version, asked at most once a day unless `force`. */
export async function latestTag(force = false): Promise<string | undefined> {
  const s = saved();
  if (!force && Date.now() - s.at < DAY) return s.tag;
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const tag = String((await r.json()).tag_name ?? '');
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('GitHub sent an unexpected answer');
  save({ ...saved(), at: Date.now(), tag });
  return tag;
}

export const openRelease = (tag: string) => api.openExternal(`https://github.com/${REPO}/releases/tag/${tag}`);

/** Above Settings in the sidebar: asks once whether to look for updates, then says when there is one. */
export function UpdateCard() {
  const allowed = useStore((s) => s.settings.updateCheck);
  const welcomed = useStore((s) => s.importedOnce);
  const [tag, setTag] = useState<string>();

  useEffect(() => {
    if (!allowed) return setTag(undefined);
    const look = async () => {
      try {
        const [t, v] = await Promise.all([latestTag(), getVersion()]);
        setTag(t && isNewer(t, v) && saved().hidden !== t ? t : undefined);
      } catch {
        // offline: the next look is in an hour
      }
    };
    look();
    const t = setInterval(look, 3_600_000);
    return () => clearInterval(t);
  }, [allowed]);

  if (!welcomed) return null;
  if (allowed == null) {
    return (
      <div className="up-card">
        <p>Check GitHub once a day for new versions?</p>
        <div className="row">
          <Btn small kind="primary" onClick={() => updateSettings({ updateCheck: true })}>Yes</Btn>
          <Btn small onClick={() => updateSettings({ updateCheck: false })}>No thanks</Btn>
        </div>
      </div>
    );
  }
  if (!tag) return null;
  return (
    <div className="up-card">
      <p><b>Euphoria {tag.slice(1)}</b> is out.</p>
      <div className="row">
        <Btn small kind="primary" onClick={() => openRelease(tag)}>See it</Btn>
        <Btn small onClick={() => { save({ ...saved(), hidden: tag }); setTag(undefined); }}>Later</Btn>
      </div>
    </div>
  );
}
