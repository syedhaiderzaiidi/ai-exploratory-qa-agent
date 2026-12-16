import { useCallback, useEffect, useState } from 'react';
import { api, type RunListItem, type RunReport, type ServerConfig, type UsageSummary } from './api.ts';
import { NewRunView } from './views/NewRun.tsx';
import { LiveView } from './views/Live.tsx';
import { ResultsView } from './views/Results.tsx';
import { DefectsView } from './views/Defects.tsx';
import { HistoryView } from './views/History.tsx';
import { HybridView } from './views/Hybrid.tsx';
import { useRun } from './useRun.ts';

export type ViewId = 'new' | 'live' | 'results' | 'defects' | 'history' | 'hybrid';

const VIEWS: Array<{ id: ViewId; label: string }> = [
  { id: 'new', label: 'New test execution' },
  { id: 'live', label: 'Live execution' },
  { id: 'results', label: 'Test results' },
  { id: 'defects', label: 'Defects' },
  { id: 'history', label: 'Execution history' },
  { id: 'hybrid', label: 'Hybrid verification' },
];

function viewFromHash(): ViewId {
  const h = window.location.hash.replace('#', '');
  return (VIEWS.find((v) => v.id === h)?.id ?? 'new') as ViewId;
}

export function App() {
  const [view, setView] = useState<ViewId>(viewFromHash());
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const { report, events } = useRun(runId);

  const refresh = useCallback(async () => {
    try {
      const [r, u] = await Promise.all([api.runs(), api.usage()]);
      setRuns(r);
      setUsage(u);
      setRunId((cur) => cur ?? r[0]?.id ?? null);
    } catch {
      /* shown via config error */
    }
  }, []);

  useEffect(() => {
    api.config().then(setConfig, (e: Error) => setConfigError(e.message));
    void refresh();
    const onHash = () => setView(viewFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [refresh]);

  useEffect(() => {
    if (report && report.status !== 'running') void refresh();
  }, [report?.status, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (v: ViewId) => {
    window.location.hash = v;
    setView(v);
    // A new view starts at the top, and focus moves to it for keyboard and screen-reader users.
    window.scrollTo({ top: 0 });
    document.getElementById('main')?.focus({ preventScroll: true });
  };

  const openRun = (id: string, v: ViewId = 'results') => {
    setRunId(id);
    go(v);
  };

  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">✓</span>
          <div>
            <strong>AI Exploratory QA Agent</strong>
            <span className="sub">Evidence-backed exploratory testing</span>
          </div>
        </div>
        <RunBadge report={report} />
      </header>
      <nav className="tabs" aria-label="Dashboard sections">
        {VIEWS.map((v) => (
          <a key={v.id} href={`#${v.id}`} aria-current={view === v.id ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(v.id); }}>
            {v.label}
            {v.id === 'defects' && report ? <span className="count"><span className="sr-only">, </span>{report.summary.confirmedDefects + report.summary.suspectedDefects}<span className="sr-only"> open</span></span> : null}
          </a>
        ))}
      </nav>
      <main id="main" tabIndex={-1}>
        {configError && <div className="banner error" role="alert">Cannot reach the API: {configError}</div>}
        {view === 'new' && config && <NewRunView config={config} onStarted={(id) => { setRunId(id); go('live'); void refresh(); }} />}
        {view === 'live' && <LiveView report={report} events={events} onCancel={() => runId && api.cancel(runId)} onOpenResults={() => go('results')} />}
        {view === 'results' && <ResultsView report={report} />}
        {view === 'defects' && <DefectsView report={report} />}
        {view === 'history' && <HistoryView runs={runs} usage={usage} selected={runId} onOpen={openRun} />}
        {view === 'hybrid' && config && <HybridView config={config} runs={runs} onFinished={refresh} />}
      </main>
      <footer className="foot">Runs on loopback only · Deterministic harness results are labelled separately from live model results.</footer>
    </div>
  );
}

function RunBadge({ report }: { report: RunReport | null }) {
  if (!report) return <span className="pill muted">No run selected</span>;
  return (
    <span className={`pill status-${report.status}`} role="status">
      {report.label ?? report.id.slice(0, 8)} · {report.status}
    </span>
  );
}
