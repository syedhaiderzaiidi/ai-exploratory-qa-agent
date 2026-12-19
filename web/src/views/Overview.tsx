import { api, type ExecutionDetail, type InsightsOverview } from '../api.ts';
import { COVERAGE_LABEL, COVERAGE_STATUSES } from '../../../src/quality/coverage.ts';
import { LIFECYCLE_LABEL, LIFECYCLE_STATES } from '../../../src/quality/lifecycle.ts';
import { ORIGIN_LABEL } from '../../../src/quality/evaluation.ts';
import type { Gate } from '../../../src/quality/gates.ts';
import { RISK_SEVERITIES, SEVERITY_LABEL } from '../../../src/quality/severity.ts';
import { executiveSummary } from '../../../src/quality/summary.ts';
import { duration, int, pct, usd, when } from '../fmt.ts';
import { BarList, Badge, Kpi, Panel, ResultBadge, StackedBar, StateMessage, severityTone, type Tone } from '../ui.tsx';
import { useAsync } from '../useAsync.ts';
import { ExecutionPicker, ExportMenu, topLevel } from './shared.tsx';

const COVERAGE_TONE: Record<(typeof COVERAGE_STATUSES)[number], Tone> = {
  passed: 'good',
  failed: 'bad',
  blocked: 'warn',
  inconclusive: 'warn',
  partial: 'info',
  untested: 'neutral',
};

const STATE_TONE: Record<(typeof LIFECYCLE_STATES)[number], Tone> = {
  'ai-discovered': 'info',
  'deterministically-discovered': 'teal',
  'reproduced-verified': 'good',
  'awaiting-review': 'warn',
  'human-accepted': 'purple',
  rejected: 'neutral',
  duplicate: 'slate',
  inconclusive: 'bad',
};

const COUNT_GATES = new Set(['critical-incorrect-passes', 'evidence-reproducible']);
const measured = (g: Gate) => (g.measured === null ? 'Unavailable' : COUNT_GATES.has(g.id) ? String(g.measured) : pct(g.measured));

export function OverviewView({ overview, error, selectedKey, onSelect, go }: { overview: InsightsOverview | null; error: string | null; selectedKey: string | null; onSelect: (key: string) => void; go: (view: string) => void }) {
  const detail = useAsync<ExecutionDetail>(() => api.insightExecution(selectedKey!), selectedKey);
  if (error) return <StateMessage kind="error" title="Could not load the overview">{error}</StateMessage>;
  if (!overview) return <StateMessage kind="loading" title="Loading overview…" />;
  if (topLevel(overview.executions).length === 0) {
    return (
      <section aria-labelledby="ov-h">
        <h1 id="ov-h">Overview</h1>
        <StateMessage kind="empty" title="No executions yet">Start a test execution and its results, trust verdict, defects and cost will appear here.</StateMessage>
        <p><a className="button primary" href="#new">Start a test execution</a></p>
      </section>
    );
  }

  const a = detail.data;
  return (
    <section aria-labelledby="ov-h">
      <div className="page-head">
        <div>
          <h1 id="ov-h">Overview</h1>
          <p className="muted">Quality of one execution, from what was recorded. Figures that were not recorded show as Unavailable.</p>
        </div>
        <div className="head-actions">
          <ExecutionPicker executions={overview.executions} value={selectedKey} onChange={onSelect} />
          {a ? <ExportMenu executionKey={a.summary.key} kinds={['executive', 'execution', 'jira']} label="Reports" /> : null}
        </div>
      </div>

      {detail.error ? <StateMessage kind="error" title="Could not load this execution">{detail.error}</StateMessage> : null}
      {detail.loading && !a ? <StateMessage kind="loading" title="Loading execution…" /> : null}
      {a ? <OverviewBody a={a} overview={overview} go={go} /> : null}
    </section>
  );
}

function OverviewBody({ a, overview, go }: { a: ExecutionDetail; overview: InsightsOverview; go: (view: string) => void }) {
  const s = a.summary;
  const l = a.live;
  const b = a.benchmark;
  const exec = executiveSummary(a);
  const trust = a.trust;
  const sev = RISK_SEVERITIES.map((k) => ({ label: SEVERITY_LABEL[k], value: l.findings.bySeverity[k], tone: severityTone(k) }));
  if (l.findings.bySeverity.unrated) sev.push({ label: 'Severity not recorded', value: l.findings.bySeverity.unrated, tone: 'neutral' });
  const states = LIFECYCLE_STATES.map((k) => ({ label: LIFECYCLE_LABEL[k], value: l.findings.byState[k], tone: STATE_TONE[k] })).filter((x) => x.value > 0);
  const cov = a.coverage;
  const evaluation = a.evaluation;

  return (
    <>
      <div className="context-line">
        <Badge tone={s.status === 'completed' ? 'good' : s.status === 'running' ? 'info' : 'warn'}>{s.status}</Badge>
        <span>{s.kind === 'hybrid' ? (s.mode && s.mode !== 'hybrid' ? `Hybrid execution (${s.mode})` : 'Hybrid execution') : s.provider.live ? 'Live AI exploration' : 'Deterministic run'}</span>
        <span>{s.provider.label}{s.provider.model ? ` · ${s.provider.model}` : ''}</span>
        <span>{s.targetUrl}</span>
        <span>{when(s.startedAt)}</span>
        {s.usage.mock ? <Badge tone="neutral" title="No paid model was called">No paid inference</Badge> : null}
      </div>

      <Panel title="Agent reliability" className="trust" actions={<ResultBadge result={trust.result} />} id="trust-h">
        <p className="trust-summary">{trust.summary}</p>
        <p className="notice" role="note"><strong>Not a release decision.</strong> {trust.notice}</p>
        <div className="table-wrap">
          <table className="gates">
            <caption className="sr-only">Trust gates for this execution</caption>
            <thead>
              <tr><th scope="col">Gate</th><th scope="col">Requirement</th><th scope="col" className="num">Measured</th><th scope="col">Result</th><th scope="col">Why</th></tr>
            </thead>
            <tbody>
              {trust.gates.map((g) => (
                <tr key={g.id} className={g.result === 'failed' ? 'row-fail' : undefined}>
                  <th scope="row">{g.label}{g.critical ? <Badge tone="critical" title="A failed critical gate prevents an overall pass">critical</Badge> : null}</th>
                  <td>{g.requirement}</td>
                  <td className="num">{measured(g)}</td>
                  <td><ResultBadge result={g.result} /></td>
                  <td>{g.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className={`basis ${a.basis}`} role="note">
        {a.basis === 'benchmark' ? (
          <><strong>Benchmark metrics.</strong> Measured against a known defect list{evaluation ? `: ${evaluation.title}` : ''}. {evaluation ? ORIGIN_LABEL[evaluation.origin] : ''}</>
        ) : (
          <><strong>Live exploratory metrics.</strong> {l.basis}</>
        )}
      </div>

      <div className="kpis">
        {b ? (
          <>
            <Kpi label="Risk-weighted detection" value={pct(b.detection.riskWeighted.value)} sub={`${b.detection.riskWeighted.earned} of ${b.detection.riskWeighted.possible} severity points`} />
            <Kpi label="Weighted precision" value={pct(b.precision.weighted.value)} sub={`Unweighted ${pct(b.precision.overall)}`} />
          </>
        ) : (
          <>
            <Kpi label="Risk-weighted findings" value={String(l.accepted.riskWeightedFindings)} sub="Accepted defects, weighted by severity" hint="What was found, not what exists" />
            <Kpi label="Reviewer acceptance" value={pct(l.reviewerAcceptance)} sub={`${l.reviewerAcceptance.numerator} of ${l.reviewerAcceptance.denominator} reviewed`} />
          </>
        )}
        <Kpi label="Critical workflow coverage" value={pct(cov.critical.covered)} sub={`${cov.critical.covered.numerator} of ${cov.critical.covered.denominator} critical requirements`} />
        <Kpi label="Accepted defects" value={String(l.accepted.defects)} sub={`${l.accepted.humanAccepted} human-accepted · ${l.accepted.verified} verified`} />
        <Kpi label="Awaiting review" value={String(l.findings.byState['awaiting-review'])} tone={l.findings.byState['awaiting-review'] ? 'warn' : undefined} />
        <Kpi label="Cost" value={usd(s.usage.costUsd)} sub={`${int(s.usage.calls)} model calls`} />
        <Kpi label="Cost per accepted defect" value={usd(l.costPerAcceptedDefectUsd)} sub={l.costPerAcceptedDefectUsd === null ? 'Needs a person to accept one' : undefined} />
        <Kpi label="Duration" value={duration(s.durationMs)} />
      </div>

      <div className="two-up">
        <Panel title="Executive summary" id="exec-h" actions={<ExportMenu executionKey={s.key} kinds={['executive']} label="Export" />}>
          <p className="lead">{exec.headline}</p>
          <ul className="plain">{exec.points.map((p) => <li key={p}>{p}</li>)}</ul>
          {exec.caveats.length ? (
            <>
              <h3>What these figures cannot tell you</h3>
              <ul className="plain muted">{exec.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
            </>
          ) : null}
        </Panel>

        <Panel title="Findings by severity" id="sev-h" actions={<button type="button" className="link" onClick={() => go('defects')}>Open defects</button>}>
          <StackedBar segments={sev} ariaLabel="Findings by severity" emptyText="No findings recorded." />
          <p className="muted small">Findings still standing: rejected and duplicate records are left out. Weights: {RISK_SEVERITIES.map((k) => `${SEVERITY_LABEL[k]} ${a.config.weights[k]}`).join(' · ')}.</p>
          {b ? (
            <>
              <h3>Seeded defects detected</h3>
              <BarList
                ariaLabel="Seeded defects detected by severity"
                rows={RISK_SEVERITIES.filter((k) => b.detection.bySeverity[k].total > 0).map((k) => ({ label: SEVERITY_LABEL[k], value: b.detection.bySeverity[k].full, max: b.detection.bySeverity[k].total, tone: severityTone(k), note: `of ${b.detection.bySeverity[k].total}` }))}
              />
              <h3>Precision by severity</h3>
              <BarList
                ariaLabel="Precision by severity"
                rows={RISK_SEVERITIES.filter((k) => b.precision.bySeverity[k].precision.denominator > 0).map((k) => ({ label: SEVERITY_LABEL[k], value: b.precision.bySeverity[k].truePositives, max: b.precision.bySeverity[k].precision.denominator, tone: severityTone(k), note: `of ${b.precision.bySeverity[k].precision.denominator} reported` }))}
              />
            </>
          ) : null}
        </Panel>

        <Panel title="Requirement coverage" id="cov-h" actions={<button type="button" className="link" onClick={() => go('coverage')}>Open coverage</button>}>
          <StackedBar segments={COVERAGE_STATUSES.map((k) => ({ label: COVERAGE_LABEL[k], value: cov.byStatus[k], tone: COVERAGE_TONE[k] }))} ariaLabel="Requirement coverage" emptyText="This execution has no requirements." />
          <h3>Critical workflows</h3>
          <StackedBar segments={COVERAGE_STATUSES.map((k) => ({ label: COVERAGE_LABEL[k], value: cov.critical.byStatus[k], tone: COVERAGE_TONE[k] }))} ariaLabel="Critical workflow coverage" emptyText="No requirement is marked critical." />
        </Panel>

        <Panel title="Defect lifecycle" id="life-h">
          <StackedBar segments={states} ariaLabel="Defects by lifecycle state" emptyText="No defects recorded." />
          <p className="muted small">{l.findings.unique} distinct findings from {l.findings.reports} reports{l.findings.duplicates ? `; ${l.findings.duplicates} duplicates` : ''}. AI confidence is not treated as proof: an AI-only finding stays awaiting review until an independent check or a person settles it.</p>
          <dl className="facts">
            <dt>Discovery</dt>
            <dd>{Object.entries(l.findings.byDiscovery).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(' · ') || 'None'}</dd>
            <dt>Review time</dt>
            <dd>{l.reviewTime.averageMs === null ? <>Unavailable <span className="muted">(no timing recorded)</span></> : `${duration(l.reviewTime.averageMs)} average over ${l.reviewTime.timed} of ${l.reviewTime.total} reviewed`}</dd>
          </dl>
        </Panel>
      </div>

      {evaluation ? (
        <Panel title="Evaluation behind the benchmark figures" id="eval-h">
          <p>{evaluation.title} — {ORIGIN_LABEL[evaluation.origin]}.</p>
          <p className="muted">{evaluation.groundTruth}</p>
          {evaluation.notes.length ? <ul className="plain muted">{evaluation.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
          {overview.evaluations.length > 1 ? <p className="muted small">{overview.evaluations.length} evaluations are stored; compare them under Execution history.</p> : null}
        </Panel>
      ) : null}
    </>
  );
}
