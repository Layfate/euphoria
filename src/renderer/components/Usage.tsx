import { useState } from 'react';
import type { AccountUsage } from '../../shared/types';
import { fmtTokens } from '../store';
import { Icon } from './icons';

const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** The last two weeks of one account, one bar a day. The caption names the day under the pointer. */
export function UsageBars({ usage, today }: { usage: AccountUsage; today: number }) {
  const [at, setAt] = useState<number | null>(null);
  // today's number on the card is live; the index can be a minute behind it
  const days = usage.days.map((d, i) => (i === usage.days.length - 1 ? { ...d, tokens: Math.max(d.tokens, today) } : d));
  const max = Math.max(...days.map((d) => d.tokens), 1);
  const sum = (n: number) => days.slice(-n).reduce((t, d) => t + d.tokens, 0);
  const total = sum(days.length);
  if (!total) return <div className="use"><div className="use-cap"><span>No usage in the last {days.length} days</span></div></div>;
  const h = at === null ? null : days[at];
  return (
    <div className="use" role="img" aria-label={`Tokens: ${fmtTokens(sum(7))} in the last 7 days, ${fmtTokens(total)} in the last ${days.length} days`}>
      <div className="use-bars" onMouseLeave={() => setAt(null)}>
        {days.map((d, i) => (
          <div key={d.day} className={`use-col${at === i ? ' on' : ''}`} onMouseEnter={() => setAt(i)}>
            <span style={{ height: d.tokens ? `max(2px, ${(d.tokens / max) * 100}%)` : 0 }} />
          </div>
        ))}
      </div>
      <div className="use-cap" title="Tokens sent and received, without what was read from the cache. Sub-agents keep their own logs and aren't included.">
        {h ? <><span>{dayName(h.day)}</span><b>{fmtTokens(h.tokens)}</b></> : <><span>Last 7 days</span><b>{fmtTokens(sum(7))}</b></>}
      </div>
    </div>
  );
}

const windowName = (min: number) => (min === 10080 ? 'Weekly limit' : min % 1440 === 0 ? `${min / 1440}-day limit` : min % 60 === 0 ? `${min / 60}-hour limit` : `${min}-minute limit`);

function resets(ts: number) {
  const d = new Date(ts);
  const soon = ts - Date.now() < 20 * 3_600_000;
  return d.toLocaleString(undefined, soon ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** What Codex last reported about the plan's limits. (Claude doesn't write its limits to a log.) */
export function Limits({ usage }: { usage: AccountUsage }) {
  if (!usage.limits.length) return null;
  return (
    <div className="limits">
      {usage.limits.map((l) => {
        const over = l.resetsAt <= Date.now();
        const used = over ? 0 : Math.min(100, Math.round(l.usedPercent));
        return (
          <div key={l.windowMinutes} className={`limit${used >= 90 ? ' high' : ''}`} title={usage.limitsAt ? `As of ${new Date(usage.limitsAt).toLocaleString()}` : undefined}>
            <span>{used >= 90 && <Icon name="alert" size={11} />} {windowName(l.windowMinutes)}</span>
            <span className="limit-bar" role="meter" aria-label={windowName(l.windowMinutes)} aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${used}%` }} /></span>
            <span className="limit-n">{over ? 'has reset' : <><b>{used}%</b> used · resets {resets(l.resetsAt)}</>}</span>
          </div>
        );
      })}
    </div>
  );
}
