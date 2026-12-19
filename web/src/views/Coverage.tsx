import { useState } from 'react';
import { api, type ExecutionDetail, type InsightsOverview } from '../api.ts';
import { COVERAGE_LABEL, COVERAGE_STATUSES, type CoverageName } from '../../../src/quality/coverage.ts';
import { pct } from '../fmt.ts';
import { Badge, ChipFilter, Kpi, Panel, StackedBar, StateMessage, type Tone } from '../ui.tsx';
import { useAsync } from '../useAsync.ts';
import { ExecutionPicker, topLevel } from './shared.tsx';

const TONE: Record<CoverageName, Tone> = { passed: 'good', failed: 'bad', blocked: 'warn', inconclusive: 'warn', partial: 'info', untested: 'neutral' };

export function CoverageView({ overview, error, selectedKey, onSelect }: { overview: InsightsOverview | null; error: string | null; selectedKey: string | null; onSelect: (key: string) => void }) {
  const detail = useAsync<ExecutionDetail>(() => api.insightExecution(selectedKey!), selectedKey);
  const [statuses, setStatuses] = useState<CoverageName[]>([]);
  const [criticalOnly, setCriticalOnly] = useState(false);

  if (error) return <StateMessage kind="error" title="Could not load coverage">{error}</StateMessage>;
  if (!overview) return <StateMessage kind="loading" title="Loading coverage…" />;
  if (topLevel(overview.executions).length === 0) return <section aria-labelledby="cov-h"><h1 id="cov-h">Coverage</h1><StateMessage kind="empty" title="No executions yet">Coverage is measured against the requirements an execution was given.</StateMessage></section>;

  const a = detail.data;
  const cov = a?.coverage;
  const rows = cov ? cov.rows.filter((r) => (!statuses.length || statuses.includes(r.status)) && (!criticalOnly || r.critical)) : [];

  return (
    <section aria-labelledby="cov-h">
      <div className="page-head">
        <div>
          <h1 id="cov-h">Coverage</h1>
          <p className="muted">What the execution actually checked. A requirement nobody checked is untested, never passed.</p>
        </div>
        <div className="head-actions"><ExecutionPicker executions={overview.executions} value={selectedKey} onChange={onSelect} /></div>
      </div>
      {detail.error ? <StateMessage kind="error" title="Could not load this execution">{detail.error}</StateMessage> : null}
      {detail.loading && !a ? <StateMessage kind="loading" title="Loading coverage…" /> : null}
      {a && cov ? (
        cov.total === 0 ? <StateMessage kind="empty" title="This execution has no requirements">Exploratory runs without written requirements have nothing to measure coverage against.</StateMessage> : (
          <>
            <div className="kpis">
              <Kpi label="Requirements" value={String(cov.total)} />
              <Kpi label="Reached a verdict" value={pct((cov.byStatus.passed + cov.byStatus.failed) / cov.total)} sub={`${cov.byStatus.passed} passed · ${cov.byStatus.failed} failed`} />
              <Kpi label="Critical workflow coverage" value={pct(cov.critical.covered)} sub={`${cov.critical.covered.numerator} of ${cov.critical.covered.denominator} critical requirements`} tone={cov.critical.covered.value !== null && cov.critical.covered.value < 1 ? 'warn' : undefined} />
              <Kpi label="Untested" value={String(cov.byStatus.untested)} tone={cov.byStatus.untested ? 'warn' : undefined} />
              <Kpi label="Missing evidence" value={String(cov.missingEvidence.length)} sub="Results standing without independent or strong evidence" />
            </div>

            <div className="two-up">
              <Panel title="All requirements" id="cv-a"><StackedBar segments={COVERAGE_STATUSES.map((k) => ({ label: COVERAGE_LABEL[k], value: cov.byStatus[k], tone: TONE[k] }))} ariaLabel="Requirement coverage" /></Panel>
              <Panel title="Critical workflows" id="cv-c">
                <StackedBar segments={COVERAGE_STATUSES.map((k) => ({ label: COVERAGE_LABEL[k], value: cov.critical.byStatus[k], tone: TONE[k] }))} ariaLabel="Critical workflow coverage" emptyText="No requirement is marked critical." />
                <p className="muted small">Critical means the requirement’s category is one of {a.config.criticalCategories.join(', ') || 'none'}{a.config.criticalRequirementIds.length ? `, or it is listed by id (${a.config.criticalRequirementIds.join(', ')})` : ''}. The list is set in the quality configuration.</p>
              </Panel>
            </div>

            <Panel title="Risk-based priorities" id="cv-p">
              {cov.priorities.length === 0 ? <p className="muted">Nothing left to improve: every requirement passed with strong evidence.</p> : (
                <>
                  <p className="muted small">Priority = requirement weight (a critical requirement counts as {a.config.weights.critical}, any other as {a.config.weights.medium}) × how little is known (untested 1, blocked 0.8, inconclusive 0.7, partly tested 0.5, failed 0.4, a pass without strong evidence 0.3). Higher means look first.</p>
                  <ol className="priorities">
                    {cov.priorities.slice(0, 8).map((p) => (
                      <li key={p.id}>
                        <span className="prio-score" title="Priority score">{p.priority}</span>
                        <span><strong>{p.id}</strong> {p.text}<span className="muted block small">{p.priorityReason}</span></span>
                        <Badge tone={TONE[p.status]}>{COVERAGE_LABEL[p.status]}</Badge>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </Panel>

            <Panel title="Results without strong evidence" id="cv-m">
              {cov.missingEvidence.length === 0 ? <p className="muted">Every result has independent or strong evidence.</p> : (
                <ul className="plain">{cov.missingEvidence.map((m) => <li key={m.id}><strong>{m.id}</strong> {m.text} <span className="muted">— {m.gap}</span></li>)}</ul>
              )}
            </Panel>

            <Panel title="Requirement detail" id="cv-t">
              <div className="filters">
                <ChipFilter legend="Status" options={COVERAGE_STATUSES.map((s) => ({ value: s, label: COVERAGE_LABEL[s] }))} selected={statuses} onChange={setStatuses} counts={cov.byStatus} />
                <label className="inline-check"><input type="checkbox" checked={criticalOnly} onChange={(e) => setCriticalOnly(e.target.checked)} /> Critical workflows only</label>
              </div>
              <div className="table-wrap">
                <table className="data">
                  <caption className="sr-only">Requirement coverage</caption>
                  <thead><tr><th scope="col">Requirement</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col" className="num">Checks</th><th scope="col">Independent check</th><th scope="col">Gap</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <th scope="row"><code>{r.id}</code> {r.text}{r.critical ? <Badge tone="critical">critical</Badge> : null}</th>
                        <td>{r.category}</td>
                        <td><Badge tone={TONE[r.status]}>{COVERAGE_LABEL[r.status]}</Badge></td>
                        <td className="num">{r.checks}</td>
                        <td>{r.independentlyVerified === null ? 'Not applicable' : r.independentlyVerified ? 'Yes' : 'No'}</td>
                        <td>{r.gap ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length === 0 ? <p className="muted">No requirement matches these filters.</p> : null}
              </div>
            </Panel>
          </>
        )
      ) : null}
    </section>
  );
}
