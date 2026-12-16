import type { RunListItem, UsageSummary } from '../api.ts';
import type { ViewId } from '../App.tsx';
import { Stat } from './Live.tsx';

export function HistoryView({ runs, usage, selected, onOpen }: { runs: RunListItem[]; usage: UsageSummary | null; selected: string | null; onOpen: (id: string, v?: ViewId) => void }) {
  return (
    <section aria-labelledby="hist-h">
      <h1 id="hist-h">Execution history</h1>
      <div className="stats">
        <Stat label="Runs" value={String(runs.length)} />
        <Stat label="Deterministic runs (no AI)" value={String(usage?.deterministicRuns ?? 0)} />
        <Stat label="Live model runs" value={String(usage?.liveRuns ?? 0)} />
        <Stat label="Actual live API spend" value={`$${(usage?.live.actualUsd ?? 0).toFixed(4)}`} />
        <Stat label="Live allowance remaining" value={`$${(usage?.live.remainingAggregateUsd ?? 0).toFixed(2)} of $${usage?.live.aggregateCapUsd ?? 15}`} />
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col">Started</th>
              <th scope="col">Duration</th>
              <th scope="col">Provider</th>
              <th scope="col">Status</th>
              <th scope="col">Confirmed</th>
              <th scope="col">Suspected</th>
              <th scope="col">Coverage</th>
              <th scope="col">API cost</th>
              <th scope="col"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className={r.id === selected ? "selected" : undefined}>
                <td><strong>{r.label ?? 'Untitled run'}</strong><div className="muted small"><code>{r.id.slice(0, 8)}</code> · {r.config.targetUrl}</div></td>
                <td>{new Date(r.startedAt).toLocaleString()}</td>
                <td>{r.durationMs ? `${(r.durationMs / 1000).toFixed(1)} s` : '—'}</td>
                <td>{r.provider.live ? r.provider.model : 'Deterministic'}</td>
                <td><span className={`chip status-${r.status}`}>{r.status}</span></td>
                <td>{r.findingCounts['confirmed-defect'] ?? 0}</td>
                <td>{r.findingCounts['suspected-defect'] ?? 0}</td>
                <td>{r.summary.coveragePct}%</td>
                <td>{r.usage.mock ? '$0 (no AI)' : `$${r.usage.actualCostUsd.toFixed(4)}`}</td>
                <td><button className="ghost small" onClick={() => onOpen(r.id)} aria-label={`Open run ${r.label ?? r.id.slice(0, 8)}`}>Open</button></td>
              </tr>
            ))}
            {runs.length === 0 && <tr><td colSpan={10} className="muted">No runs yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
