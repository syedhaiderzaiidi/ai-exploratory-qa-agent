import { useEffect, useState } from 'react';
import { api, type RunEvent, type RunReport } from '../api.ts';

export function LiveView({ report, events, onCancel, onOpenResults }: { report: RunReport | null; events: RunEvent[]; onCancel: () => void; onOpenResults: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  if (!report) return <Empty />;
  const running = report.status === 'running' || report.status === 'queued';
  const elapsed = ((report.durationMs ?? now - Date.parse(report.startedAt)) / 1000).toFixed(0);
  const lastStep = report.steps.at(-1);
  const scenario = report.plan?.items.find((p) => p.id === lastStep?.action.scenarioId);
  const pct = Math.min(100, Math.round((report.steps.length / report.config.maxSteps) * 100));
  const shots = report.steps.filter((s) => s.screenshot).slice(-3).reverse();

  return (
    <section aria-labelledby="live-h">
      <div className="section-head">
        <h1 id="live-h">Live execution</h1>
        <div className="presets">
          {running ? (
            <button className="danger" onClick={onCancel}>Stop run</button>
          ) : (
            <button className="primary" onClick={onOpenResults}>View results</button>
          )}
        </div>
      </div>
      <div className="stats">
        <Stat label="Status" value={report.status} />
        <Stat label="Elapsed" value={`${elapsed} s`} />
        <Stat label="Steps" value={`${report.steps.length} / ${report.config.maxSteps}`} />
        <Stat label="Checks" value={String(report.checks.length)} />
        <Stat label="Estimated API cost" value={report.usage.mock ? '$0.00 (no AI)' : `$${report.usage.actualCostUsd.toFixed(4)}`} />
        <Stat label="Provider" value={report.provider.label} />
      </div>
      <div className="progress" role="progressbar" aria-label="Step budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ width: `${pct}%` }} />
      </div>
      {report.error && <div className="banner error" role="alert">{report.failureKind ? `${report.failureKind} failure: ` : ''}{report.error}</div>}
      <div className="two-col">
        <div className="card">
          <h2>Current agent activity</h2>
          <p className="objective"><span className="muted">Objective:</span> {scenario ? `${scenario.id} · ${scenario.title}` : running ? 'Planning…' : '—'}</p>
          <p><span className="muted">Last action:</span> {lastStep ? `${lastStep.action.type} — ${lastStep.action.rationale}` : '—'}</p>
          <p><span className="muted">Observation:</span> {lastStep?.pageSummary ?? '—'}</p>
          <p><span className="muted">Stop reason:</span> {report.summary.stopReason || (running ? 'in progress' : '—')}</p>
          <h3>Browser actions</h3>
          <ol className="steps" aria-live="polite" aria-label="Recent browser actions" tabIndex={0}>
            {report.steps.slice(-15).map((s) => (
              <li key={s.index} className={`step ${s.outcome}`}>
                <span className="num">{s.index + 1}</span>
                <span className="t">{s.action.type}</span>
                <span className="r">{s.message ?? s.action.rationale}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="card">
          <h2>Observations and events</h2>
          <ul className="log" aria-label="Run events" tabIndex={0}>
            {events.slice(-40).reverse().map((e, i) => (
              <li key={`${e.at}-${i}`} className={`ev ${e.type}`}>
                <time>{new Date(e.at).toLocaleTimeString()}</time> <span className="tag">{e.type}</span> {e.message}
              </li>
            ))}
            {events.length === 0 && <li className="muted">Events appear here while a run is active.</li>}
          </ul>
          {shots.length > 0 && (
            <>
              <h3>Latest evidence</h3>
              <div className="shots">
                {shots.map((s) => (
                  <figure key={s.screenshot}>
                    <img src={api.screenshotUrl(report.id, s.screenshot!)} alt={`Screenshot at step ${s.index + 1}: ${s.pageSummary}`} loading="lazy" />
                    <figcaption>Step {s.index + 1}: {s.message ?? s.action.type}</figcaption>
                  </figure>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  );
}

function Empty() {
  return (
    <section>
      <h1>Live execution</h1>
      <p className="muted">No run selected. Start one from “New test execution” or open one from the history.</p>
    </section>
  );
}
