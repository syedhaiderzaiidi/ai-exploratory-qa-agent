import { useMemo } from 'react';
import { api, type ExecutionDetail, type InsightsOverview } from '../api.ts';
import { groupByVersion, trend } from '../../../src/quality/executions.ts';
import { duration, int, shortId, usd } from '../fmt.ts';
import { Kpi, Panel, StateMessage, TrendChart, Unavailable } from '../ui.tsx';
import { useAsync } from '../useAsync.ts';
import { ExecutionPicker, topLevel } from './shared.tsx';

const sum = (xs: Array<number | null>) => (xs.some((x) => x !== null) ? xs.reduce<number>((s, x) => s + (x ?? 0), 0) : null);

export function CostView({ overview, error, selectedKey, onSelect, onOpen }: { overview: InsightsOverview | null; error: string | null; selectedKey: string | null; onSelect: (key: string) => void; onOpen: (key: string) => void }) {
  const detail = useAsync<ExecutionDetail>(() => api.insightExecution(selectedKey!), selectedKey);
  const rows = useMemo(() => (overview ? topLevel(overview.executions) : []), [overview]);
  const versions = useMemo(() => groupByVersion(rows), [rows]);

  if (error) return <StateMessage kind="error" title="Could not load cost analytics">{error}</StateMessage>;
  if (!overview) return <StateMessage kind="loading" title="Loading cost analytics…" />;
  if (rows.length === 0) return <section aria-labelledby="cost-h"><h1 id="cost-h">Cost analytics</h1><StateMessage kind="empty" title="No executions yet">Cost appears once an execution has run.</StateMessage></section>;

  const priced = rows.filter((r) => r.usage.costUsd !== null);
  const paid = rows.filter((r) => r.usage.costUsd !== null && r.usage.costUsd > 0);
  const total = sum(rows.map((r) => r.usage.costUsd));
  const accepted = rows.reduce((s, r) => s + r.defects.accepted, 0);
  const humanAccepted = rows.filter((r) => r.costPerAcceptedDefectUsd !== null);
  const tokens = (k: 'inputTokens' | 'outputTokens' | 'cacheReadTokens') => sum(rows.map((r) => r.usage[k]));
  const a = detail.data;

  return (
    <section aria-labelledby="cost-h">
      <div className="page-head">
        <div>
          <h1 id="cost-h">Cost analytics</h1>
          <p className="muted">What executions cost, in the money and tokens the provider reported. Mock and deterministic executions spend nothing and say so.</p>
        </div>
      </div>

      <div className="kpis">
        <Kpi label="Total recorded cost" value={usd(total)} sub={`${priced.length} of ${rows.length} executions recorded a cost`} />
        <Kpi label="Executions that spent money" value={String(paid.length)} sub={`${rows.length - priced.length} recorded no cost`} />
        <Kpi label="Average cost per paid execution" value={paid.length ? usd(paid.reduce((s, r) => s + (r.usage.costUsd ?? 0), 0) / paid.length) : 'Unavailable'} />
        <Kpi label="Accepted defects" value={String(accepted)} sub={`${humanAccepted.length} execution${humanAccepted.length === 1 ? '' : 's'} with a person-accepted defect`} />
        <Kpi label="Input tokens" value={int(tokens('inputTokens'))} sub={`Output ${int(tokens('outputTokens'))} · cache read ${int(tokens('cacheReadTokens'))}`} />
      </div>

      <Panel title="Cost per execution" id="cost-t">
        <div className="table-wrap">
          <table className="data">
            <caption className="sr-only">Cost, tokens and duration per execution</caption>
            <thead>
              <tr>
                <th scope="col">Execution</th><th scope="col">Provider and model</th><th scope="col" className="num">Cost</th><th scope="col" className="num">Calls</th><th scope="col" className="num">Input tokens</th><th scope="col" className="num">Output tokens</th><th scope="col" className="num">Duration</th><th scope="col" className="num">Accepted</th><th scope="col" className="num">Cost per accepted defect</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row"><button type="button" className="link" onClick={() => onOpen(r.key)}>{r.label ?? `${r.kind === 'hybrid' ? 'Hybrid' : 'Run'} ${shortId(r.id)}`}</button></th>
                  <td>{r.provider.label}{r.provider.model ? <small className="muted block">{r.provider.model}</small> : null}{r.usage.mock ? <small className="muted block">No paid inference</small> : null}</td>
                  <td className="num">{usd(r.usage.costUsd)}</td>
                  <td className="num">{int(r.usage.calls)}</td>
                  <td className="num">{int(r.usage.inputTokens)}</td>
                  <td className="num">{int(r.usage.outputTokens)}</td>
                  <td className="num">{duration(r.durationMs)}</td>
                  <td className="num">{r.defects.accepted}</td>
                  <td className="num">{r.costPerAcceptedDefectUsd === null ? <Unavailable why="Needs a defect a person accepted, and a recorded cost" /> : usd(r.costPerAcceptedDefectUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Cost per accepted defect divides an execution’s cost by the defects a person accepted. It is unavailable until one is accepted; it is never estimated.</p>
      </Panel>

      <Panel title="Historical comparison" id="cost-h2">
        <div className="trends">
          <TrendChart title="Cost (USD)" points={trend(rows, 'costUsd')} format={usd} onSelect={onOpen} />
          <TrendChart title="Cost per accepted defect" points={trend(rows, 'costPerAccepted')} format={usd} onSelect={onOpen} />
          <TrendChart title="Duration" points={trend(rows, 'durationMs')} format={duration} onSelect={onOpen} />
          <TrendChart title="Accepted defects" points={trend(rows, 'accepted')} format={(v) => String(v)} onSelect={onOpen} />
        </div>
        <h3>By version tested</h3>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th scope="col">Version</th><th scope="col" className="num">Executions</th><th scope="col" className="num">Accepted defects</th><th scope="col" className="num">Total cost</th></tr></thead>
            <tbody>{versions.map((v) => <tr key={v.version}><th scope="row">{v.version}</th><td className="num">{v.executions.length}</td><td className="num">{v.accepted}</td><td className="num">{usd(v.costUsd)}</td></tr>)}</tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Where one execution’s time and money went" id="cost-p" actions={<ExecutionPicker executions={overview.executions} value={selectedKey} onChange={onSelect} />}>
        {detail.loading && !a ? <StateMessage kind="loading" title="Loading…" /> : null}
        {detail.error ? <StateMessage kind="error" title="Could not load this execution">{detail.error}</StateMessage> : null}
        {a ? (
          a.phases && a.phases.length ? (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th scope="col">Phase</th><th scope="col" className="num">Calls</th><th scope="col" className="num">Input tokens</th><th scope="col" className="num">Output tokens</th><th scope="col" className="num">Cost</th><th scope="col" className="num">Duration</th></tr></thead>
                <tbody>
                  {a.phases.map((p) => (
                    <tr key={p.name}><th scope="row">{p.name}</th><td className="num">{int(p.calls)}</td><td className="num">{int(p.inputTokens)}</td><td className="num">{int(p.outputTokens)}</td><td className="num">{usd(p.costUsd)}</td><td className="num">{duration(p.durationMs)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">This execution did not record a per-phase breakdown. Total cost {usd(a.summary.usage.costUsd)}, duration {duration(a.summary.durationMs)}.</p>
        ) : null}
      </Panel>
    </section>
  );
}
