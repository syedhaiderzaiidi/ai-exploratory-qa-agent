import { useId, type ReactNode } from 'react';
import { GATE_RESULT_LABEL, type GateResult } from '../../src/quality/gates.ts';
import { LIFECYCLE_LABEL, type LifecycleState } from '../../src/quality/lifecycle.ts';
import { SEVERITY_LABEL, type RiskSeverity } from '../../src/quality/severity.ts';
import type { TrendPoint } from '../../src/quality/executions.ts';
import { UNAVAILABLE } from './fmt.ts';

export type Tone = 'good' | 'bad' | 'warn' | 'info' | 'neutral' | 'critical' | 'teal' | 'purple' | 'slate';

export function Unavailable({ why }: { why?: string }) {
  return <span className="unavailable" title={why}>{UNAVAILABLE}</span>;
}

export function Kpi({ label, value, sub, tone, unavailable, hint, icon }: { label: string; value: string; sub?: ReactNode; tone?: Tone; unavailable?: boolean; hint?: string; icon?: ReactNode }) {
  const missing = unavailable ?? value === UNAVAILABLE;
  return (
    <div className={`kpi ${tone ? `tone-${tone}` : ''}`}>
      <div className="kpi-top">
        <span className="kpi-label">{label}</span>
        {icon ? <span className="kpi-icon" aria-hidden="true">{icon}</span> : null}
      </div>
      <span className={`kpi-value ${missing ? 'is-missing' : ''}`}>{value}</span>
      {sub ? <span className="kpi-sub">{sub}</span> : null}
      {hint ? <span className="kpi-hint">{hint}</span> : null}
    </div>
  );
}

export function Panel({ title, actions, children, id, className }: { title: ReactNode; actions?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  const auto = useId();
  const hid = id ?? auto;
  return (
    <section className={`panel ${className ?? ''}`} aria-labelledby={hid}>
      <header className="panel-head">
        <h2 id={hid}>{title}</h2>
        {actions ? <div className="panel-actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span className={`badge tone-${tone}`} title={title}>{children}</span>;
}

const SEV_TONE: Record<RiskSeverity | 'unrated', Tone> = { critical: 'critical', high: 'bad', medium: 'warn', low: 'info', unrated: 'neutral' };
export const severityTone = (s: RiskSeverity | 'unrated' | undefined): Tone => SEV_TONE[s ?? 'unrated'];
export function SeverityBadge({ severity }: { severity?: RiskSeverity }) {
  return <Badge tone={severityTone(severity)}>{severity ? SEVERITY_LABEL[severity] : 'Severity not recorded'}</Badge>;
}

const RESULT_TONE: Record<GateResult, Tone> = { passed: 'good', failed: 'bad', inconclusive: 'warn', 'not-applicable': 'neutral' };
const RESULT_MARK: Record<GateResult, string> = { passed: '✓', failed: '✕', inconclusive: '?', 'not-applicable': '–' };
export function ResultBadge({ result }: { result: GateResult }) {
  return <Badge tone={RESULT_TONE[result]}><span aria-hidden="true">{RESULT_MARK[result]} </span>{GATE_RESULT_LABEL[result]}</Badge>;
}

const STATE_TONE: Record<LifecycleState, Tone> = {
  'ai-discovered': 'info',
  'deterministically-discovered': 'info',
  'reproduced-verified': 'good',
  'awaiting-review': 'warn',
  'human-accepted': 'good',
  rejected: 'neutral',
  duplicate: 'neutral',
  inconclusive: 'warn',
};
export function StateBadge({ state }: { state: LifecycleState }) {
  return <Badge tone={STATE_TONE[state]}>{LIFECYCLE_LABEL[state]}</Badge>;
}

export function StateMessage({ kind, title, children }: { kind: 'loading' | 'empty' | 'error'; title: string; children?: ReactNode }) {
  return (
    <div className={`state-message ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export interface Segment {
  label: string;
  value: number;
  tone: Tone | string;
}

/** A proportional bar with a legend that carries the numbers, so the colour is never the only signal. */
export function StackedBar({ segments, ariaLabel, emptyText = 'Nothing to show.' }: { segments: Segment[]; ariaLabel: string; emptyText?: string }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  if (total === 0) return <p className="muted">{emptyText}</p>;
  return (
    <div>
      <div className="stacked" role="img" aria-label={`${ariaLabel}: ${segments.map((s) => `${s.label} ${s.value}`).join(', ')}`}>
        {segments.filter((s) => s.value > 0).map((s) => (
          <span key={s.label} className={`seg tone-${s.tone}`} style={{ flexGrow: s.value }} title={`${s.label}: ${s.value}`} />
        ))}
      </div>
      <ul className="legend">
        {segments.map((s) => (
          <li key={s.label}><span className={`swatch tone-${s.tone}`} aria-hidden="true" />{s.label}<strong>{s.value}</strong></li>
        ))}
      </ul>
    </div>
  );
}

export interface BarRow {
  label: string;
  value: number;
  max?: number;
  tone?: Tone | string;
  note?: string;
}

export function BarList({ rows, ariaLabel }: { rows: BarRow[]; ariaLabel: string }) {
  const max = Math.max(1, ...rows.map((r) => r.max ?? r.value));
  return (
    <ul className="barlist" aria-label={ariaLabel}>
      {rows.map((r) => (
        <li key={r.label}>
          <span className="bar-label">{r.label}</span>
          <span className="bar-track" aria-hidden="true"><span className={`bar-fill tone-${r.tone ?? 'info'}`} style={{ width: `${Math.min(100, (r.value / max) * 100)}%` }} /></span>
          <span className="bar-value">{r.value}{r.note ? <small> {r.note}</small> : null}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Line chart for one metric over executions, oldest first. A missing value breaks the line;
 * it is never drawn as zero. A table of the same figures sits underneath for screen readers.
 */
export function TrendChart({ title, points, format, onSelect }: { title: string; points: TrendPoint[]; format: (v: number) => string; onSelect?: (key: string) => void }) {
  const W = 360;
  const H = 120;
  const pad = { l: 8, r: 8, t: 12, b: 18 };
  const values = points.map((p) => p.value).filter((v): v is number => v !== null);
  if (points.length === 0 || values.length === 0) {
    return (
      <figure className="trend">
        <figcaption>{title}</figcaption>
        <p className="muted">{points.length === 0 ? 'No executions match.' : 'No execution recorded this figure.'}</p>
      </figure>
    );
  }
  const lo = Math.min(0, ...values);
  const hi = Math.max(...values, lo + 1e-9);
  const x = (i: number) => pad.l + (points.length === 1 ? (W - pad.l - pad.r) / 2 : (i / (points.length - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const runs: Array<Array<{ i: number; v: number }>> = [];
  points.forEach((p, i) => {
    if (p.value === null) {
      runs.push([]);
      return;
    }
    if (runs.length === 0) runs.push([]);
    runs[runs.length - 1]!.push({ i, v: p.value });
  });
  const latest = [...points].reverse().find((p) => p.value !== null);
  return (
    <figure className="trend">
      <figcaption>
        <span>{title}</span>
        {latest ? <strong>{format(latest.value!)}<small> latest</small></strong> : null}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${points.map((p) => `${p.label} ${p.value === null ? 'unavailable' : format(p.value)}`).join('; ')}`} preserveAspectRatio="none">
        <line x1={pad.l} x2={W - pad.r} y1={y(lo)} y2={y(lo)} className="axis" />
        {runs.filter((r) => r.length > 1).map((r, k) => (
          <polyline key={k} className="line" fill="none" points={r.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} />
        ))}
        {points.map((p, i) =>
          p.value === null ? null : (
            <circle key={p.key} className="dot" cx={x(i)} cy={y(p.value)} r={4} onClick={onSelect ? () => onSelect(p.key) : undefined}>
              <title>{`${p.label}: ${format(p.value)}`}</title>
            </circle>
          ),
        )}
      </svg>
      <details className="trend-table">
        <summary>Show values</summary>
        <table>
          <thead><tr><th scope="col">Execution</th><th scope="col" className="num">{title}</th></tr></thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.key}><td>{p.label}</td><td className="num">{p.value === null ? UNAVAILABLE : format(p.value)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

export function Select<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** A group of toggle chips; every chip is a real checkbox so it works from the keyboard and reads correctly. */
export function ChipFilter<T extends string>({ legend, options, selected, onChange, counts }: { legend: string; options: Array<{ value: T; label: string }>; selected: T[]; onChange: (v: T[]) => void; counts?: Partial<Record<T, number>> }) {
  return (
    <fieldset className="chipfilter">
      <legend>{legend}</legend>
      <div>
        {options.map((o) => {
          const on = selected.includes(o.value);
          return (
            <label key={o.value} className={`togglechip ${on ? 'on' : ''}`}>
              <input type="checkbox" checked={on} onChange={() => onChange(on ? selected.filter((s) => s !== o.value) : [...selected, o.value])} />
              <span>{o.label}{counts?.[o.value] !== undefined ? <small>{counts[o.value]}</small> : null}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
