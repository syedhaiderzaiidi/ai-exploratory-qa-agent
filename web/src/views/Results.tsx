import type { RunReport } from '../api.ts';
import { Stat } from './Live.tsx';

export function ResultsView({ report }: { report: RunReport | null }) {
  if (!report) return <section><h1>Test results</h1><p className="muted">No run selected.</p></section>;
  const s = report.summary;
  const byReq = report.requirements.map((r) => {
    const checks = report.checks.filter((c) => c.requirementId === r.id);
    const status = checks.some((c) => c.status === 'fail') ? 'failed' : checks.some((c) => c.status === 'pass') ? 'passed' : checks.length ? 'blocked' : 'not covered';
    return { r, checks, status };
  });
  return (
    <section aria-labelledby="res-h">
      <div className="section-head">
        <h1 id="res-h">Test results</h1>
        <p className="muted">{report.label ?? report.id} · {report.provider.label}{report.provider.live ? '' : ' (no paid inference)'} · {report.status}</p>
      </div>
      <div className="stats">
        <Stat label="Scenarios attempted" value={String(s.scenariosAttempted)} />
        <Stat label="Passed" value={String(s.passed)} tone="good" />
        <Stat label="Failed" value={String(s.failed)} tone="bad" />
        <Stat label="Blocked" value={String(s.blocked)} tone="neutral" />
        <Stat label="Confirmed defects" value={String(s.confirmedDefects)} tone="bad" />
        <Stat label="Suspected defects" value={String(s.suspectedDefects)} tone="warn" />
        <Stat label="Requirements coverage" value={`${s.coveragePct}%`} />
      </div>
      <p className="muted">Stop reason: {s.stopReason} · Reproduction {s.reproductionAttempted ? 'attempted in a fresh browser session' : 'not needed'} · {report.steps.length} steps in {((report.durationMs ?? 0) / 1000).toFixed(1)} s</p>
      <div className="two-col">
        <div className="card">
          <h2>Scenarios</h2>
          <table>
            <thead><tr><th scope="col">ID</th><th scope="col">Scenario</th><th scope="col">Risk</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {report.scenarios.map((sc) => {
                const item = report.plan?.items.find((i) => i.id === sc.planItemId);
                return (
                  <tr key={sc.planItemId}>
                    <td>{sc.planItemId}</td>
                    <td>{sc.title}<div className="muted small">{sc.requirementIds.join(', ')} · {item?.technique}</div></td>
                    <td><span className={`chip risk-${item?.risk}`}>{item?.risk}</span></td>
                    <td><span className={`chip st-${sc.status}`}>{sc.status}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h2>Requirements coverage</h2>
          <table>
            <thead><tr><th scope="col">Requirement</th><th scope="col">Checks</th><th scope="col">Result</th></tr></thead>
            <tbody>
              {byReq.map(({ r, checks, status }) => (
                <tr key={r.id}>
                  <td><strong>{r.id}</strong><div className="muted small">{r.text}</div></td>
                  <td>{checks.length}</td>
                  <td><span className={`chip st-${status.replace(' ', '-')}`}>{status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="card">
        <h2>Deterministic checks</h2>
        <table>
          <thead><tr><th scope="col">Step</th><th scope="col">Requirement</th><th scope="col">Check</th><th scope="col">Expected</th><th scope="col">Actual</th><th scope="col">Result</th></tr></thead>
          <tbody>
            {report.checks.map((c, i) => (
              <tr key={i}>
                <td>{c.stepIndex + 1}</td>
                <td>{c.requirementId}</td>
                <td><code>{c.checkType}</code></td>
                <td>{c.expected}</td>
                <td>{c.actual}</td>
                <td><span className={`chip st-${c.status}`}>{c.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
