import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type InsightsOverview, type RunListItem, type RunReport, type ServerConfig } from './api.ts';
import { NewRunView } from './views/NewRun.tsx';
import { LiveView } from './views/Live.tsx';
import { ResultsView } from './views/Results.tsx';
import { HybridView } from './views/Hybrid.tsx';
import { OverviewView } from './views/Overview.tsx';
import { ExecutionsView } from './views/Executions.tsx';
import { DefectManagementView } from './views/DefectManagement.tsx';
import { CoverageView } from './views/Coverage.tsx';
import { CostView } from './views/Cost.tsx';
import { topLevel } from './views/shared.tsx';
import { useRun } from './useRun.ts';

export type ViewId = 'overview' | 'history' | 'defects' | 'coverage' | 'cost' | 'new' | 'live' | 'hybrid' | 'results';

const GROUPS: Array<{ title: string; items: Array<{ id: ViewId; label: string }> }> = [
  {
    title: 'Quality',
    items: [
      { id: 'overview', label: 'Overview' },
      { id: 'history', label: 'Execution history' },
      { id: 'defects', label: 'Defects' },
      { id: 'coverage', label: 'Coverage' },
      { id: 'cost', label: 'Cost analytics' },
    ],
  },
  {
    title: 'Run',
    items: [
      { id: 'new', label: 'New test execution' },
      { id: 'live', label: 'Live execution' },
      { id: 'hybrid', label: 'Hybrid verification' },
      { id: 'results', label: 'Run details' },
    ],
  },
];
const ALL = GROUPS.flatMap((g) => g.items);

function viewFromHash(): ViewId {
  const h = window.location.hash.replace('#', '');
  return (ALL.find((v) => v.id === h)?.id ?? 'overview') as ViewId;
}

function NavIcon({ id }: { id: ViewId }) {
  const props = { className: 'nav-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  switch (id) {
    case 'overview':
      return <svg {...props}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>;
    case 'history':
      return <svg {...props}><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15.5 14" /></svg>;
    case 'defects':
      return <svg {...props}><path d="M12 3l8 4v5c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V7l8-4z" /><path d="M12 8v4" /><path d="M12 16h.01" /></svg>;
    case 'coverage':
      return <svg {...props}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.5" /></svg>;
    case 'cost':
      return <svg {...props}><line x1="12" y1="2" x2="12" y2="22" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg>;
    case 'new':
      return <svg {...props}><polygon points="6 4 20 12 6 20 6 4" /></svg>;
    case 'live':
      return <svg {...props}><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>;
    case 'hybrid':
      return <svg {...props}><circle cx="6" cy="6" r="3" /><circle cx="18" cy="18" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><path d="M11 18H8a2 2 0 0 1-2-2V9" /></svg>;
    case 'results':
      return <svg {...props}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="13" y2="17" /></svg>;
  }
}

function executionFromQuery(): string | null {
  const key = new URLSearchParams(window.location.search).get('execution');
  return key && /^(run|hybrid):[a-f0-9-]{36}$/.test(key) ? key : null;
}

export function App() {
  const [view, setView] = useState<ViewId>(viewFromHash());
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [runId, setRunId] = useState<string | null>(() => {
    const q = executionFromQuery();
    return q?.startsWith('run:') ? q.slice(4) : null;
  });
  const [overview, setOverview] = useState<InsightsOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(executionFromQuery);
  const { report, events } = useRun(runId);

  const refresh = useCallback(async () => {
    try {
      const r = await api.runs();
      setRuns(r);
      setRunId((cur) => cur ?? r[0]?.id ?? null);
    } catch {
      /* shown via the config error */
    }
    try {
      const o = await api.insights();
      setOverview(o);
      setOverviewError(null);
      setSelectedKey((cur) => (cur && o.executions.some((e) => e.key === cur) ? cur : (topLevel(o.executions)[0]?.key ?? null)));
    } catch (e) {
      setOverviewError(e instanceof Error ? e.message : String(e));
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

  const go = useCallback((v: string) => {
    window.location.hash = v;
    setView(v as ViewId);
    // A new view starts at the top, and focus moves to it for keyboard and screen-reader users.
    window.scrollTo({ top: 0 });
    document.getElementById('main')?.focus({ preventScroll: true });
  }, []);

  /** Open one execution: its overview, and (for a single run) its step-by-step detail. */
  const openExecution = (key: string) => {
    setSelectedKey(key);
    const [kind, id] = key.split(':');
    if (kind === 'run' && id) setRunId(id);
    go('overview');
  };

  const open = useMemo(() => overview?.executions.filter((e) => e.status === 'running').length ?? 0, [overview]);
  const awaiting = useMemo(() => (overview ? topLevel(overview.executions).reduce((s, e) => s + e.defects.awaitingReview, 0) : 0), [overview]);

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <polyline points="9 12 11 14 15 10" />
            </svg>
          </span>
          <div>
            <strong>Syed&apos;s Exploratory QA Agent</strong>
            <span className="sub">Autonomous AI Engineering</span>
          </div>
        </div>
        <nav aria-label="Dashboard sections">
          {GROUPS.map((g) => (
            <div key={g.title} className="nav-group">
              <span className="nav-title">{g.title}</span>
              <ul>
                {g.items.map((v) => (
                  <li key={v.id}>
                    <a href={`#${v.id}`} aria-current={view === v.id ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(v.id); }}>
                      <span className="nav-label">
                        <NavIcon id={v.id} />
                        <span>{v.label}</span>
                      </span>
                      {v.id === 'defects' && awaiting > 0 ? <span className="count"><span className="sr-only">, </span>{awaiting}<span className="sr-only"> awaiting review</span></span> : null}
                      {v.id === 'live' && open > 0 ? <span className="count live"><span className="sr-only">, </span>{open}<span className="sr-only"> running</span></span> : null}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <RunBadge report={report} />
          <div className="control-plane-status" aria-hidden="true">
            <span className="live-dot" />
            <span>Local Control Plane</span>
          </div>
        </div>
      </aside>
      <div className="content">
        <main id="main" tabIndex={-1}>
          {configError && <div className="banner error" role="alert">Cannot reach the API: {configError}</div>}
          {view === 'overview' && <OverviewView overview={overview} error={overviewError} selectedKey={selectedKey} onSelect={setSelectedKey} onRefresh={() => void refresh()} go={go} />}
          {view === 'history' && <ExecutionsView overview={overview} error={overviewError} onOpen={openExecution} />}
          {view === 'defects' && <DefectManagementView overview={overview} onChanged={() => void refresh()} />}
          {view === 'coverage' && <CoverageView overview={overview} error={overviewError} selectedKey={selectedKey} onSelect={setSelectedKey} />}
          {view === 'cost' && <CostView overview={overview} error={overviewError} selectedKey={selectedKey} onSelect={setSelectedKey} onOpen={openExecution} />}
          {view === 'new' && config && <NewRunView config={config} onStarted={(id) => { setRunId(id); go('live'); void refresh(); }} />}
          {view === 'live' && <LiveView report={report} events={events} onCancel={() => runId && api.cancel(runId)} onOpenResults={() => go('results')} />}
          {view === 'results' && <ResultsView report={report} />}
          {view === 'hybrid' && config && <HybridView config={config} runs={runs} onFinished={() => void refresh()} />}
        </main>
        <footer className="foot">
          Runs on loopback only · Benchmark metrics (known defect list) are kept apart from live exploratory metrics · An agent-reliability verdict is not release approval.
        </footer>
      </div>
    </div>
  );
}

function RunBadge({ report }: { report: RunReport | null }) {
  if (!report) return <span className="pill muted">No run selected</span>;
  return (
    <span className={`pill status-${report.status}`} role="status">
      Run {report.label ?? report.id.slice(0, 8)} · {report.status}
    </span>
  );
}
