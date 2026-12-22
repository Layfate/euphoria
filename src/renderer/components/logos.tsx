import { useId } from 'react';
import type { AgentKind } from '../../shared/types';
import { Icon } from './icons';

/*
 * Official marks. Claude, Codex, Grok and OpenRouter paths come from @lobehub/icons (MIT);
 * PowerShell and Bash from devicon (MIT). Trademarks belong to their owners.
 */

const CLAUDE =
  'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z';

const CODEX =
  'M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z';

const GROK =
  'M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815';

const OPENROUTER =
  'M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z';

export function AgentLogo({ agent, size = 18 }: { agent: AgentKind; size?: number }) {
  const gid = useId().replace(/:/g, '');
  const common = { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, className: `brand-logo brand-${agent}` } as const;
  if (agent === 'claude')
    return (
      <svg {...common}>
        <path d={CLAUDE} style={{ fill: 'var(--logo-claude)' }} />
      </svg>
    );
  if (agent === 'codex')
    return (
      <svg {...common}>
        <defs>
          <linearGradient id={`cx${gid}`} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
            <stop style={{ stopColor: 'var(--logo-codex-1)' }} />
            <stop offset=".5" style={{ stopColor: 'var(--logo-codex-2)' }} />
            <stop offset="1" style={{ stopColor: 'var(--logo-codex-3)' }} />
          </linearGradient>
        </defs>
        <path d={CODEX} fill={`url(#cx${gid})`} transform="translate(-1.5 -1.5) scale(1.125)" />
      </svg>
    );
  if (agent === 'grok')
    return (
      <svg {...common}>
        <path d={GROK} fill="currentColor" fillRule="evenodd" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d={OPENROUTER} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

function PowerShellLogo({ size }: { size: number }) {
  const gid = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden className="brand-logo brand-shell">
      <defs>
        <linearGradient id={`psa${gid}`} x1="96.306" x2="25.454" y1="35.144" y2="98.431" gradientTransform="matrix(1 0 0 -1 0 128)" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#a9c8ff" />
          <stop offset="1" stopColor="#c7e6ff" />
        </linearGradient>
        <linearGradient id={`psb${gid}`} x1="25.336" x2="94.569" y1="98.33" y2="36.847" gradientTransform="matrix(1 0 0 -1 0 128)" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2d4664" />
          <stop offset=".169" stopColor="#29405b" />
          <stop offset=".445" stopColor="#1e2f43" />
          <stop offset=".79" stopColor="#0c131b" />
          <stop offset="1" />
        </linearGradient>
      </defs>
      <path fill={`url(#psa${gid})`} fillRule="evenodd" opacity=".8" d="M7.2 110.5c-1.7 0-3.1-.7-4.1-1.9-1-1.2-1.3-2.9-.9-4.6l18.6-80.5c.8-3.4 4-6 7.4-6h92.6c1.7 0 3.1.7 4.1 1.9 1 1.2 1.3 2.9.9 4.6l-18.6 80.5c-.8 3.4-4 6-7.4 6H7.2z" />
      <path fill={`url(#psb${gid})`} fillRule="evenodd" d="M120.3 18.5H28.5c-2.9 0-5.7 2.3-6.4 5.2L3.7 104.3c-.7 2.9 1.1 5.2 4 5.2h91.8c2.9 0 5.7-2.3 6.4-5.2l18.4-80.5c.7-2.9-1.1-5.3-4-5.3z" />
      <path fill="#2C5591" fillRule="evenodd" d="M64.2 88.3h22.3c2.6 0 4.7 2.2 4.7 4.9s-2.1 4.9-4.7 4.9H64.2c-2.6 0-4.7-2.2-4.7-4.9s2.1-4.9 4.7-4.9zM78.7 66.5c-.4.8-1.2 1.6-2.6 2.6L34.6 98.9c-2.3 1.6-5.5 1-7.3-1.4-1.7-2.4-1.3-5.7.9-7.3l37.4-27.1v-.6l-23.5-25c-1.9-2-1.7-5.3.4-7.4 2.2-2 5.5-2 7.4 0l28.2 30c1.7 1.9 1.8 4.5.6 6.4z" />
      <path fill="#FFF" fillRule="evenodd" d="M77.6 65.5c-.4.8-1.2 1.6-2.6 2.6L33.6 97.9c-2.3 1.6-5.5 1-7.3-1.4-1.7-2.4-1.3-5.7.9-7.3l37.4-27.1v-.6l-23.5-25c-1.9-2-1.7-5.3.4-7.4 2.2-2 5.5-2 7.4 0l28.2 30c1.7 1.8 1.8 4.4.5 6.4zM63.5 87.8h22.3c2.6 0 4.7 2.1 4.7 4.6 0 2.6-2.1 4.6-4.7 4.6H63.5c-2.6 0-4.7-2.1-4.7-4.6 0-2.6 2.1-4.6 4.7-4.6z" />
    </svg>
  );
}

function BashLogo({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden className="brand-logo brand-shell">
      <path fill="#293138" style={{ stroke: 'var(--logo-edge)' }} strokeWidth={5} d="M112.205 26.129 71.8 2.142A15.326 15.326 0 0 0 64.005 0c-2.688 0-5.386.717-7.796 2.152L15.795 26.14C10.976 28.999 8 34.289 8 40.018v47.975c0 5.729 2.967 11.019 7.796 13.878L56.2 125.858A15.193 15.193 0 0 0 63.995 128a15.32 15.32 0 0 0 7.796-2.142l40.414-23.987c4.819-2.86 7.796-8.16 7.796-13.878V40.007c0-5.718-2.967-11.019-7.796-13.878z" />
      <path fill="#fff" d="M80.915 101.036l.063 3.448c0 .418-.267.889-.588 1.06l-2.046 1.178c-.321.16-.6-.032-.6-.45l-.032-3.394c-1.745.728-3.523.9-4.647.45-.214-.086-.31-.397-.225-.76l.739-3.117c.064-.246.193-.493.364-.643a.726.726 0 0 1 .193-.139c.117-.064.235-.075.332-.032 1.22.407 2.773.214 4.272-.535 1.907-.964 3.18-2.913 3.16-4.84-.022-1.757-.964-2.474-3.267-2.496-2.934.01-5.675-.567-5.718-4.894-.032-3.555 1.81-7.26 4.744-9.595l-.032-3.48c0-.428.257-.9.589-1.07l1.98-1.264c.322-.161.6.042.6.46l.033 3.48c1.456-.578 2.72-.738 3.865-.47.247.063.364.406.257.802l-.77 3.084a1.372 1.372 0 0 1-.354.622.825.825 0 0 1-.203.15c-.108.053-.204.064-.3.053-.525-.118-1.767-.385-3.727.6-2.056 1.038-2.773 2.827-2.763 4.155.022 1.585.825 2.066 3.63 2.11 3.738.063 5.344 1.691 5.387 5.45.053 3.684-1.917 7.657-4.937 10.077z" />
      <path fill="#4fa847" d="m101.614 92.619-10.066 6.018c-.268.16-.46.332-.46.653v2.635c0 .32.214.46.481.3l10.216-6.212c.268-.16.31-.45.31-.77v-2.324c0-.322-.213-.45-.481-.3z" />
    </svg>
  );
}

/** Logo for a plain shell tab, matched to the shell set in Settings. */
export function ShellLogo({ shell, size = 16 }: { shell: string; size?: number }) {
  const s = shell.toLowerCase();
  if (s.includes('powershell') || s.includes('pwsh')) return <PowerShellLogo size={size} />;
  if (s.includes('bash') || s.includes('wsl')) return <BashLogo size={size} />;
  return <Icon name="terminal" size={size} />;
}

/** Agent logo with the account's colour as a small corner dot, so two Claude accounts still read apart. */
export function AccMark({ agent, color, size = 16 }: { agent: AgentKind; color: string; size?: number }) {
  // The dot scales with the logo, and its gap is cut out of the logo itself, so the mark sits cleanly
  // on any surface: panels, selected rows, dialogs, the active tab.
  const dot = Math.max(5, Math.round(size * 0.38));
  const at = size + 1.5 - dot / 2;
  const cut = dot / 2 + 1.25;
  const mask = `radial-gradient(circle at ${at}px ${at}px, transparent ${cut - 0.25}px, #000 ${cut + 0.25}px)`;
  return (
    <span className="acc-mark" style={{ width: size, height: size }}>
      <span className="acc-mark-logo" style={{ maskImage: mask, WebkitMaskImage: mask }}>
        <AgentLogo agent={agent} size={size} />
      </span>
      <span className="acc-mark-dot" style={{ background: color, width: dot, height: dot }} />
    </span>
  );
}
