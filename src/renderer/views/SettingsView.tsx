import type { TextureId, ThemeId } from '../../shared/types';
import { api } from '../api';
import { joinPath, OS } from '../platform';
import { Field, PageHead, Toggle, Btn } from '../components/ui';
import { THEMES } from '../themes';
import { originOf, switchTheme } from '../themeSwitch';
import { isNewer, latestTag, openRelease } from '../components/UpdateCard';
import { toast, updateSettings, useStore } from '../store';
import { getVersion } from '@tauri-apps/api/app';
import { useEffect, useState } from 'react';

const TEXTURES: { id: TextureId; label: string; desc: string }[] = [
  { id: 'grain', label: 'Film grain', desc: 'Fine, irregular dots' },
  { id: 'stochastic', label: 'Stochastic', desc: 'Gritty, coarser noise' },
  { id: 'dither', label: 'Dither', desc: 'Bayer 4×4 pattern' },
  { id: 'none', label: 'None', desc: 'Flat surfaces' },
];

export function SettingsView() {
  const s = useStore((x) => x.settings);
  const root = useStore((x) => x.root);
  const [version, setVersion] = useState('');
  useEffect(() => {
    getVersion().then(setVersion);
  }, []);
  const checkNow = async () => {
    try {
      const tag = await latestTag(true);
      if (tag && isNewer(tag, version)) openRelease(tag);
      else toast('You have the newest version.', 'ok');
    } catch (e: any) {
      toast(`Couldn't check for updates: ${e.message}`, 'error');
    }
  };
  return (
    <div className="page">
      <PageHead title="Settings" />
      <section className="set-section">
        <h3>Theme <span className="hint small inline">· also switchable next to Settings in the sidebar</span></h3>
        <div className="theme-grid">
          {(Object.keys(THEMES) as ThemeId[]).map((id) => {
            const t = THEMES[id];
            return (
              <button key={id} className={`theme-card${s.theme === id ? ' on' : ''}`} onClick={(e) => switchTheme(id, originOf(e.currentTarget))}>
                <div className="theme-preview" style={{ background: t.swatch[0] }}>
                  <div className="tp-side" style={{ background: t.swatch[1] }} />
                  <div className="tp-lines">
                    <span style={{ background: t.swatch[2], width: '70%' }} />
                    <span style={{ background: t.swatch[2], width: '45%', opacity: 0.6 }} />
                    <span style={{ background: t.swatch[3], width: '30%' }} />
                  </div>
                </div>
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </section>
      <section className="set-section">
        <h3>Texture</h3>
        <div className="tex-grid">
          {TEXTURES.map((t) => (
            <button key={t.id} className={`tex-card${s.texture === t.id ? ' on' : ''}`} onClick={() => updateSettings({ texture: t.id })}>
              <div className={`tex-swatch tex-${t.id}`} />
              <b>{t.label}</b>
              <span>{t.desc}</span>
            </button>
          ))}
        </div>
        <Field label={`Amount · ${Math.round(s.grain * 100)}%`} hint="Texture sits under the UI and stays out of terminals, so text stays readable.">
          <input type="range" min={0} max={1} step={0.05} value={s.grain} onChange={(e) => updateSettings({ grain: Number(e.target.value) })} disabled={s.texture === 'none'} />
        </Field>
      </section>
      <section className="set-section">
        <h3>Terminal</h3>
        <div className="row2">
          <Field label="Shell" hint="The CLI runs inside this shell, so you're dropped back at a prompt when it exits.">
            <select className="input" value={s.shell} onChange={(e) => updateSettings({ shell: e.target.value })}>
              {OS === 'windows' ? (
                <>
                  <option value="powershell.exe">Windows PowerShell</option>
                  <option value="pwsh.exe">PowerShell 7 (pwsh)</option>
                  <option value="cmd.exe">Command Prompt</option>
                  <option value="C:\Program Files\Git\bin\bash.exe">Git Bash</option>
                </>
              ) : (
                <>
                  <option value="">My login shell ($SHELL)</option>
                  <option value="/bin/zsh">zsh</option>
                  <option value="/bin/bash">bash</option>
                  {OS === 'mac' ? <option value="/opt/homebrew/bin/fish">fish (Homebrew)</option> : <option value="/usr/bin/fish">fish</option>}
                </>
              )}
            </select>
          </Field>
          <Field label={`Font size · ${s.fontSize}px`}>
            <input type="range" min={10} max={20} step={1} value={s.fontSize} onChange={(e) => updateSettings({ fontSize: Number(e.target.value) })} />
          </Field>
        </div>
        <Toggle on={s.restoreTabs} onChange={(v) => updateSettings({ restoreTabs: v })} label="Reopen my terminals when Euphoria starts" />
      </section>
      <section className="set-section">
        <h3>Notifications</h3>
        <Toggle on={s.notify} onChange={(v) => updateSettings({ notify: v })} label="Tell me when an agent finishes while Euphoria is in the background" />
      </section>
      <section className="set-section">
        <h3>Updates</h3>
        <Toggle on={!!s.updateCheck} onChange={(v) => updateSettings({ updateCheck: v })} label="Check GitHub once a day for new versions" />
        <div className="row gap set-after">
          <Btn kind="line" icon="refresh" onClick={checkNow}>Check now</Btn>
          <span className="dim">Euphoria {version}</span>
        </div>
      </section>
      <section className="set-section">
        <h3>Data</h3>
        <p className="hint">Everything lives on this computer in <code>{root}</code>. Nothing is uploaded anywhere.</p>
        <div className="row gap">
          <Btn kind="line" icon="folder" onClick={() => api.openPath(root)}>Open data folder</Btn>
          <Btn kind="line" icon="history" onClick={() => api.openPath(joinPath(root, 'backups'))}>Open backups</Btn>
        </div>
      </section>
      <section className="set-section shortcuts">
        <h3>Shortcuts</h3>
        <div className="kv"><span>New terminal</span><kbd>Ctrl Shift T</kbd></div>
        <div className="kv"><span>Close terminal</span><kbd>Ctrl Shift W</kbd></div>
        <div className="kv"><span>Next / previous terminal</span><kbd>Ctrl Tab</kbd></div>
        <div className="kv"><span>Switch panel</span><kbd>Ctrl 1–9</kbd></div>
        <div className="kv"><span>Newline in a prompt</span><kbd>Shift Enter</kbd></div>
        <div className="kv"><span>Copy / paste in terminal</span><kbd>Ctrl C (with selection) / Ctrl V</kbd></div>
      </section>
    </div>
  );
}
