import { useMemo, useState } from 'react';
import { api, type Finding, type RunReport } from '../api.ts';

const SEVERITIES: Finding['severity'][] = ['critical', 'major', 'minor', 'trivial'];
const CLASSES: Array<{ id: Finding['classification']; label: string }> = [
  { id: 'confirmed-defect', label: 'Confirmed defects' },
  { id: 'suspected-defect', label: 'Suspected defects' },
  { id: 'blocked-test', label: 'Blocked tests' },
  { id: 'observation', label: 'Observations' },
];

export function DefectsView({ report }: { report: RunReport | null }) {
  const [q, setQ] = useState('');
  const [sev, setSev] = useState<Set<string>>(new Set(SEVERITIES));
  const [cls, setCls] = useState<string>('defects');
  const findings = useMemo(() => {
    if (!report) return [];
    const needle = q.toLowerCase();
    return report.findings.filter(
      (f) =>
        sev.has(f.severity) &&
        (cls === 'all' || (cls === 'defects' ? f.classification.endsWith('defect') : f.classification === cls)) &&
        (!needle || `${f.id} ${f.title} ${f.requirementId ?? ''} ${f.actualResult}`.toLowerCase().includes(needle)),
    );
  }, [report, q, sev, cls]);

  if (!report) return <section><h1>Defects</h1><p className="muted">No run selected.</p></section>;
  const toggle = (s: string) => setSev((prev) => {
    const n = new Set(prev);
    if (n.has(s)) n.delete(s);
    else n.add(s);
    return n;
  });

  return (
    <section aria-labelledby="def-h">
      <div className="section-head">
        <h1 id="def-h">Defect dashboard</h1>
        <div className="presets" role="group" aria-label="Export">
          <a className="button ghost" href={api.exportUrl(report.id, 'json')} download>Export JSON</a>
          <a className="button ghost" href={api.exportUrl(report.id, 'md')} download>Export Markdown</a>
          <a className="button ghost" href={api.exportUrl(report.id, 'html')} download>Export HTML</a>
        </div>
      </div>
      <div className="filters card">
        <label>
          Search findings
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ID, title, requirement…" />
        </label>
        <label>
          Classification
          <select value={cls} onChange={(e) => setCls(e.target.value)}>
            <option value="defects">Confirmed and suspected defects</option>
            {CLASSES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            <option value="all">Everything</option>
          </select>
        </label>
        <fieldset className="sev">
          <legend>Severity</legend>
          {SEVERITIES.map((s) => (
            <label key={s} className="check"><input type="checkbox" checked={sev.has(s)} onChange={() => toggle(s)} /> {s}</label>
          ))}
        </fieldset>
      </div>
      <p className="muted" aria-live="polite">{findings.length} of {report.findings.length} findings shown</p>
      {findings.map((f) => <FindingCard key={f.id} f={f} runId={report.id} runLabel={report.label} />)}
    </section>
  );
}

function FindingCard({ f, runId, runLabel }: { f: Finding; runId: string; runLabel?: string }) {
  const account = f.account ? `${f.account.alias} — ${f.account.role}` : `not recorded${runLabel ? ` (run label: ${runLabel})` : ''}`;
  return (
    <article className={`finding card ${f.classification}`} aria-labelledby={`f-${f.id}`}>
      <header>
        <h2 id={`f-${f.id}`}>{f.title}</h2>
        <div className="chips">
          <span className={`chip cls-${f.classification}`}>{f.classification.replace('-', ' ')}</span>
          <span className={`chip sev-${f.severity}`}>{f.severity}</span>
          <span className="chip">{f.priority}</span>
          <span className="chip">confidence {f.confidence}</span>
          <span className="chip">{f.verificationStatus}</span>
        </div>
      </header>
      <p className="muted small">{f.id} · {f.requirementId ?? 'no requirement'} · {f.browser} · {f.viewport.width}×{f.viewport.height} · {new Date(f.timestamp).toLocaleString()}</p>
      <p><strong>Test account:</strong> {account}</p>
      <p>{f.description}</p>
      <div className="ea">
        <div><h3>Expected</h3><p>{f.expectedResult}</p></div>
        <div><h3>Actual</h3><p>{f.actualResult}</p></div>
      </div>
      {f.reproductionSteps.length > 0 && (
        <details>
          <summary>Reproduction steps ({f.reproductionSteps.length})</summary>
          {f.preconditions.length > 0 && (
            <>
              <h3>Preconditions</h3>
              <ul className="small">{f.preconditions.map((p) => <li key={p}>{p}</li>)}</ul>
            </>
          )}
          <h3>Steps</h3>
          <ol>{f.reproductionSteps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {f.stepsVerified !== undefined && (
            <p className="muted small">{f.stepsVerified ? 'These exact steps were replayed in a fresh session and failed the same way.' : 'These steps have not been verified by a replay.'}</p>
          )}
        </details>
      )}
      {f.evidence && f.evidence.length > 0 && (
        <details>
          <summary>Before and after screenshots ({f.evidence.length})</summary>
          {f.evidence.map((e) => (
            <div key={e.step}>
              <h3>Step {e.step}: {e.caption}</h3>
              <div className="ea">
                {e.before && <img className="evidence" src={api.screenshotUrl(runId, e.before)} alt={`Before step ${e.step} of ${f.id}`} loading="lazy" />}
                {e.after && <img className="evidence" src={api.screenshotUrl(runId, e.after)} alt={`After step ${e.step} of ${f.id}`} loading="lazy" />}
              </div>
            </div>
          ))}
        </details>
      )}
      {(f.consoleErrors.length > 0 || f.networkErrors.length > 0) && (
        <details>
          <summary>Console and network evidence</summary>
          <pre>{[...f.consoleErrors, ...f.networkErrors].join('\n')}</pre>
        </details>
      )}
      {f.screenshot && <img className="evidence" src={api.screenshotUrl(runId, f.screenshot)} alt={`Evidence screenshot for ${f.id}`} loading="lazy" />}
    </article>
  );
}
