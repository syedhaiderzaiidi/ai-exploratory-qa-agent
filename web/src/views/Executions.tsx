import { useMemo, useState } from 'react';
import type { InsightsOverview } from '../api.ts';
import { compareExecutions, filterExecutions, groupByVersion, sortExecutions, trend, type ExecutionFilter, type SortKey } from '../../../src/quality/executions.ts';
import { ORIGIN_LABEL } from '../../../src/quality/evaluation.ts';
import { duration, int, pct, shortId, signed, usd, when } from '../fmt.ts';
import { Badge, Panel, ResultBadge, Select, StateMessage, TrendChart, Unavailable } from '../ui.tsx';
import { topLevel } from './shared.tsx';


const unique = (xs: Array<string | null | undefined>) => [...new Set(xs.filter((x): x is string => !!x))].sort();

export function ExecutionsView({ overview, error, onOpen }: { overview: InsightsOverview | null; error: string | null; onOpen: (key: string) => void }) {
  const [filter, setFilter] = useState<ExecutionFilter>({ kind: 'all' });
  const [sortKey, setSortKey] = useState<SortKey>('startedAt');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [components, setComponents] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  const all = overview?.executions ?? [];
  const base = components ? all : topLevel(all);
  const rows = useMemo(() => sortExecutions(filterExecutions(base, filter), sortKey, dir), [base, filter, sortKey, dir]);
  const versions = useMemo(() => groupByVersion(rows), [rows]);

  if (error) return <StateMessage kind="error" title="Could not load execution history">{error}</StateMessage>;
  if (!overview) return <StateMessage kind="loading" title="Loading history…" />;

  const set = (patch: Partial<ExecutionFilter>) => setFilter((f) => ({ ...f, ...patch }));
  const toggle = (key: string) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key].slice(-2)));
  const [ea, eb] = picked.map((k) => all.find((e) => e.key === k));
  const sortHeader = (key: SortKey, text: string) => (
    <th scope="col" className="num" aria-sort={sortKey === key ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="th-button" onClick={() => (sortKey === key ? setDir(dir === 'asc' ? 'desc' : 'asc') : (setSortKey(key), setDir('desc')))}>{text}{sortKey === key ? <span aria-hidden="true">{dir === 'asc' ? ' ▲' : ' ▼'}</span> : null}</button>
    </th>
  );

  return (
    <section aria-labelledby="hist-h">
      <div className="page-head">
        <div>
          <h1 id="hist-h">Execution history</h1>
          <p className="muted">Every stored execution, newest first. Nothing here is estimated: a blank figure means it was not recorded.</p>
        </div>
      </div>

      <Panel title="Filter and sort" id="hist-f">
        <div className="filters">
          <label className="field grow"><span>Search</span><input type="search" value={filter.text ?? ''} placeholder="Label, id, target, model, version" onChange={(e) => set({ text: e.target.value })} /></label>
          <Select label="Kind" value={filter.kind ?? 'all'} onChange={(v) => set({ kind: v as ExecutionFilter['kind'] })} options={[{ value: 'all', label: 'All' }, { value: 'run', label: 'Single runs' }, { value: 'hybrid', label: 'Hybrid executions' }]} />
          <Select label="Provider" value={filter.provider ?? ''} onChange={(v) => set({ provider: v || undefined })} options={[{ value: '', label: 'Any' }, ...unique(base.map((e) => e.provider.id)).map((p) => ({ value: p, label: p }))]} />
          <Select label="Model" value={filter.model ?? ''} onChange={(v) => set({ model: v || undefined })} options={[{ value: '', label: 'Any' }, ...unique(base.map((e) => e.provider.model ?? 'none')).map((m) => ({ value: m, label: m === 'none' ? 'No model' : m }))]} />
          <Select label="Status" value={filter.status ?? ''} onChange={(v) => set({ status: v || undefined })} options={[{ value: '', label: 'Any' }, ...unique(base.map((e) => e.status)).map((m) => ({ value: m, label: m }))]} />
          <Select label="Version" value={filter.version ?? ''} onChange={(v) => set({ version: v || undefined })} options={[{ value: '', label: 'Any' }, ...unique(base.map((e) => e.appVersion ?? e.agentVersion ?? 'unrecorded')).map((m) => ({ value: m, label: m === 'unrecorded' ? 'Not recorded' : m }))]} />
          <Select label="Evaluation" value={filter.evaluated === undefined ? '' : filter.evaluated ? 'yes' : 'no'} onChange={(v) => set({ evaluated: v === '' ? undefined : v === 'yes' })} options={[{ value: '', label: 'Any' }, { value: 'yes', label: 'Against a known defect list' }, { value: 'no', label: 'Live exploratory only' }]} />
        </div>
        <label className="inline-check"><input type="checkbox" checked={components} onChange={(e) => setComponents(e.target.checked)} /> Include the runs inside hybrid executions <small className="muted">(counted once by default)</small></label>
      </Panel>

      <Panel title={`Executions (${rows.length}${rows.length !== base.length ? ` of ${base.length}` : ''})`} id="hist-t" actions={picked.length ? <button type="button" className="ghost small" onClick={() => setPicked([])}>Clear comparison</button> : null}>
        {rows.length === 0 ? (
          <StateMessage kind="empty" title={base.length === 0 ? 'No executions yet' : 'No execution matches these filters'}>{base.length === 0 ? 'Completed runs appear here.' : 'Clear a filter to see more.'}</StateMessage>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <caption className="sr-only">Executions. Choose two to compare them.</caption>
              <thead>
                <tr>
                  <th scope="col"><span className="sr-only">Compare</span></th>
                  <th scope="col">Execution</th>
                  {sortHeader('startedAt', 'Started')}
                  <th scope="col">Provider and model</th>
                  <th scope="col">Version</th>
                  <th scope="col">Agent reliability</th>
                  {sortHeader('accepted', 'Accepted / found')}
                  {sortHeader('coveragePct', 'Coverage')}
                  {sortHeader('costUsd', 'Cost')}
                  {sortHeader('durationMs', 'Duration')}
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.key} className={picked.includes(e.key) ? 'selected' : undefined}>
                    <td><input type="checkbox" aria-label={`Compare ${e.label ?? shortId(e.id)}`} checked={picked.includes(e.key)} onChange={() => toggle(e.key)} /></td>
                    <th scope="row">
                      <button type="button" className="link" onClick={() => onOpen(e.key)}>{e.label ?? `${e.kind === 'hybrid' ? 'Hybrid' : 'Run'} ${shortId(e.id)}`}</button>
                      <small className="muted block">{e.kind === 'hybrid' ? `Hybrid · ${e.mode ?? ''}` : e.provider.live ? 'Live AI run' : 'Deterministic run'} · {e.status}{e.supersededBy ? ' · part of a hybrid execution' : ''}</small>
                    </th>
                    <td>{when(e.startedAt)}</td>
                    <td>{e.provider.label}{e.provider.model ? <small className="muted block">{e.provider.model}</small> : null}</td>
                    <td>{e.appVersion ?? e.agentVersion ?? <Unavailable why="No version was recorded" />}</td>
                    <td><ResultBadge result={e.trust} />{e.evaluation ? <small className="muted block">{ORIGIN_LABEL[e.evaluation.origin].split(' (')[0]}</small> : null}</td>
                    <td className="num">{e.defects.accepted} / {e.defects.total}{e.defects.awaitingReview ? <small className="muted block">{e.defects.awaitingReview} awaiting review</small> : null}</td>
                    <td className="num">{e.coveragePct === null ? <Unavailable /> : `${e.coveragePct}%`}</td>
                    <td className="num">{usd(e.usage.costUsd)}</td>
                    <td className="num">{duration(e.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {ea && eb ? (
        <Panel title={`Compare: ${ea.label ?? shortId(ea.id)} → ${eb.label ?? shortId(eb.id)}`} id="hist-c">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Measure</th><th scope="col" className="num">{ea.label ?? shortId(ea.id)}</th><th scope="col" className="num">{eb.label ?? shortId(eb.id)}</th><th scope="col" className="num">Change</th></tr></thead>
              <tbody>
                {compareExecutions(ea, eb).map((d) => (
                  <tr key={d.metric}>
                    <th scope="row">{d.metric}</th>
                    <td className="num">{d.a === null ? <Unavailable /> : d.a}</td>
                    <td className="num">{d.b === null ? <Unavailable /> : d.b}</td>
                    <td className="num">{signed(d.change, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">A change is shown only when both executions recorded the figure. Executions may have tested different targets or versions; read the change with that in mind.</p>
        </Panel>
      ) : picked.length === 1 ? <p className="muted">Choose one more execution to compare.</p> : null}

      <Panel title="Trends" id="hist-tr">
        <div className="trends">
          <TrendChart title="Cost (USD)" points={trend(rows, 'costUsd')} format={usd} onSelect={onOpen} />
          <TrendChart title="Duration" points={trend(rows, 'durationMs')} format={duration} onSelect={onOpen} />
          <TrendChart title="Accepted defects" points={trend(rows, 'accepted')} format={(v) => String(v)} onSelect={onOpen} />
          <TrendChart title="Cost per accepted defect" points={trend(rows, 'costPerAccepted')} format={usd} onSelect={onOpen} />
          <TrendChart title="Risk-weighted detection (benchmarks)" points={trend(rows, 'riskWeightedDetection')} format={(v) => pct(v)} onSelect={onOpen} />
          <TrendChart title="Weighted precision (benchmarks)" points={trend(rows, 'precision')} format={(v) => pct(v)} onSelect={onOpen} />
        </div>
        <p className="muted small">Oldest on the left. A gap means that execution did not record the figure. Detection and precision exist only for executions evaluated against a known defect list.</p>
      </Panel>

      <Panel title="By version" id="hist-v">
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th scope="col">Version tested</th><th scope="col" className="num">Executions</th><th scope="col" className="num">Accepted defects</th><th scope="col" className="num">Total cost</th></tr></thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.version}><th scope="row">{v.version}</th><td className="num">{v.executions.length}</td><td className="num">{v.accepted}</td><td className="num">{usd(v.costUsd)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Benchmark evaluations" id="hist-e">
        {overview.evaluations.length === 0 ? (
          <StateMessage kind="empty" title="No benchmark evaluations stored">Evaluations against a known defect list are written by the benchmark and by offline replay.</StateMessage>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Evaluation</th><th scope="col">Basis</th><th scope="col" className="num">Risk-weighted detection</th><th scope="col" className="num">Weighted precision</th><th scope="col" className="num">False positives</th><th scope="col" className="num">Missed</th><th scope="col">Agent reliability</th><th scope="col" className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {overview.evaluations.map((e) => (
                  <tr key={e.id}>
                    <th scope="row">{e.title}<small className="muted block">{when(e.createdAt)} · {e.groundTruth}</small></th>
                    <td><Badge tone={e.origin === 'offline-replay' ? 'neutral' : 'info'}>{e.origin === 'offline-replay' ? 'Offline replay' : 'Benchmark run'}</Badge></td>
                    <td className="num">{pct(e.metrics.detection.riskWeighted.value)}</td>
                    <td className="num">{pct(e.metrics.precision.weighted.value)}</td>
                    <td className="num">{e.metrics.precision.overall.denominator === 0 ? <Unavailable why="Findings were not judged in this evaluation" /> : int(e.metrics.falsePositives)}</td>
                    <td className="num">{int(e.metrics.falseNegatives)}</td>
                    <td><ResultBadge result={e.verdict.result} /></td>
                    <td className="num">{usd(e.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">An offline replay re-scores results that were already stored. It makes no new discoveries and spends nothing.</p>
      </Panel>
    </section>
  );
}
