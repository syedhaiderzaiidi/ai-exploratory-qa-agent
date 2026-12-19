import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type DefectsResponse, type InsightsOverview } from '../api.ts';
import { facetCounts, filterDefects, groupDefects, sortDefects, type DefectFilter } from '../../../src/quality/filter.ts';
import { DISCOVERY_LABEL, LIFECYCLE_LABEL, LIFECYCLE_STATES, VERIFICATION_LABEL, type Discovery, type LifecycleState, type VerificationStatus } from '../../../src/quality/lifecycle.ts';
import { evidenceUrl, type DefectRecord, type EvidenceFile } from '../../../src/quality/records.ts';
import { RISK_SEVERITIES, SEVERITY_LABEL, type RiskSeverity } from '../../../src/quality/severity.ts';
import { when } from '../fmt.ts';
import { Badge, ChipFilter, Panel, SeverityBadge, StateBadge, StateMessage, Unavailable } from '../ui.tsx';
import { useAsync } from '../useAsync.ts';
import { ExportMenu, executionName } from './shared.tsx';

const DISCOVERIES = Object.keys(DISCOVERY_LABEL) as Discovery[];
const VERIFICATIONS = Object.keys(VERIFICATION_LABEL) as VerificationStatus[];
const SEV_OPTIONS: Array<{ value: RiskSeverity | 'unrated'; label: string }> = [...RISK_SEVERITIES.map((s) => ({ value: s, label: SEVERITY_LABEL[s] })), { value: 'unrated', label: 'Not recorded' }];

export function DefectManagementView({ overview, onChanged }: { overview: InsightsOverview | null; onChanged: () => void }) {
  const [scope, setScope] = useState<string>('');
  const data = useAsync<DefectsResponse>(() => api.insightDefects(scope || undefined), `defects:${scope}`);
  const [local, setLocal] = useState<Record<string, DefectRecord>>({});
  const [filter, setFilter] = useState<DefectFilter>({});
  const [grouped, setGrouped] = useState(true);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState<string | null>(null);

  useEffect(() => setLocal({}), [data.data]);

  const records = useMemo(() => (data.data?.records ?? []).map((r) => local[r.key] ?? r), [data.data, local]);
  const visible = useMemo(() => sortDefects(filterDefects(records, filter)), [records, filter]);
  const groups = useMemo(() => groupDefects(visible), [visible]);
  const facets = useMemo(() => facetCounts(records), [records]);
  const open = records.find((r) => r.key === openKey) ?? null;

  const select = (key: string | null) => {
    setOpenKey(key);
    // The moment a reviewer opens an item is the start of the review time; it is sent with their decision.
    setOpenedAt(key ? new Date().toISOString() : null);
  };

  if (data.error) return <StateMessage kind="error" title="Could not load defects">{data.error}</StateMessage>;
  if (!data.data) return <StateMessage kind="loading" title="Loading defects…" />;

  const set = (patch: Partial<DefectFilter>) => setFilter((f) => ({ ...f, ...patch }));
  const active = Object.values(filter).some((v) => (Array.isArray(v) ? v.length : !!v));
  const rows = grouped ? groups.map((g) => ({ record: g.lead, extra: g.members.filter((m) => m !== g.lead), reports: g.reports })) : visible.map((r) => ({ record: r, extra: [] as DefectRecord[], reports: r.occurrences }));
  const first = records[0];

  return (
    <section aria-labelledby="dm-h">
      <div className="page-head">
        <div>
          <h1 id="dm-h">Defect management</h1>
          <p className="muted">Each finding keeps who discovered it and what evidence it started with. AI confidence is not proof; only an independent check or a person moves a finding to accepted.</p>
        </div>
        {overview ? (
          <label className="field picker">
            <span>Scope</span>
            <select value={scope} onChange={(e) => { setScope(e.target.value); select(null); }}>
              <option value="">All executions (hybrid parts counted once)</option>
              {overview.executions.map((e) => <option key={e.key} value={e.key}>{executionName(e)}</option>)}
            </select>
          </label>
        ) : null}
      </div>

      <Panel title="Filter" id="dm-f" actions={active ? <button type="button" className="ghost small" onClick={() => setFilter({})}>Clear filters</button> : null}>
        <label className="field"><span>Search title, id, requirement, expected or actual</span><input type="search" value={filter.text ?? ''} onChange={(e) => set({ text: e.target.value })} /></label>
        <div className="chip-filters">
          <ChipFilter legend="Severity" options={SEV_OPTIONS} selected={filter.severities ?? []} onChange={(v) => set({ severities: v })} counts={facets.severity} />
          <ChipFilter legend="Verification state" options={LIFECYCLE_STATES.map((s) => ({ value: s, label: LIFECYCLE_LABEL[s] }))} selected={filter.states ?? []} onChange={(v) => set({ states: v as LifecycleState[] })} counts={facets.state} />
          <details className="more-filters" open={!!(filter.verifications?.length || filter.discoveries?.length)}>
            <summary>More filters: independent verification, discovery source</summary>
            <ChipFilter legend="Independent verification" options={VERIFICATIONS.map((s) => ({ value: s, label: VERIFICATION_LABEL[s] }))} selected={filter.verifications ?? []} onChange={(v) => set({ verifications: v })} counts={facets.verification} />
            <ChipFilter legend="Discovery source" options={DISCOVERIES.map((s) => ({ value: s, label: DISCOVERY_LABEL[s] }))} selected={filter.discoveries ?? []} onChange={(v) => set({ discoveries: v })} counts={facets.discovery} />
          </details>
        </div>
        <label className="inline-check"><input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> Group duplicates <small className="muted">(records describing the same failure share one row)</small></label>
      </Panel>

      <div className={`split ${open ? 'has-detail' : ''}`}>
        <Panel title={`Defects (${visible.length}${visible.length !== records.length ? ` of ${records.length}` : ''})`} id="dm-l" className="list-panel">
          {records.length === 0 ? (
            <StateMessage kind="empty" title="No defects recorded">{first ? '' : 'Executions that find defects will list them here, with their evidence.'}</StateMessage>
          ) : visible.length === 0 ? (
            <StateMessage kind="empty" title="No defect matches these filters">Clear a filter to see more.</StateMessage>
          ) : (
            <ul className="defect-list">
              {rows.map(({ record: r, extra, reports }) => (
                <li key={r.key} className={r.key === openKey ? 'current' : undefined}>
                  <button type="button" className="defect-row" aria-pressed={r.key === openKey} onClick={() => select(r.key === openKey ? null : r.key)}>
                    <span className="row-top"><SeverityBadge severity={r.severity} /><StateBadge state={r.state} /></span>
                    <strong className="row-title">{r.title}</strong>
                    <span className="row-meta">{r.id} · {DISCOVERY_LABEL[r.discovery]}{r.requirementId ? ` · ${r.requirementId}` : ''}{!scope ? ` · ${r.execution.label ?? r.execution.id.slice(0, 8)}` : ''}</span>
                    {extra.length || reports > 1 ? <span className="row-meta">{reports} reports{extra.length ? `, ${extra.length} related record${extra.length === 1 ? '' : 's'} grouped` : ''}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {open ? (
          <DefectDetail
            key={open.key}
            record={open}
            related={records.filter((r) => r.duplicateGroup === open.duplicateGroup && r.key !== open.key)}
            openedAt={openedAt}
            onClose={() => select(null)}
            onUpdated={(r) => { setLocal((l) => ({ ...l, [r.key]: r })); onChanged(); }}
          />
        ) : null}
      </div>
    </section>
  );
}

function Evidence({ file, caption }: { file: EvidenceFile; caption: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const src = evidenceUrl(file);
  return (
    <figure className="shot">
      <button type="button" className="shot-open" onClick={() => ref.current?.showModal()} aria-label={`Enlarge screenshot: ${caption}`}>
        <img src={src} alt={caption} loading="lazy" />
      </button>
      <figcaption>{caption}</figcaption>
      <dialog ref={ref} className="lightbox" aria-label={caption} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
        <img src={src} alt={caption} />
        <form method="dialog"><button className="primary">Close</button></form>
      </dialog>
    </figure>
  );
}

function DefectDetail({ record: r, related, openedAt, onClose, onUpdated }: { record: DefectRecord; related: DefectRecord[]; openedAt: string | null; onClose: () => void; onUpdated: (r: DefectRecord) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [dupOf, setDupOf] = useState('');
  const [cls, setCls] = useState('suspected');
  const key = `${r.execution.kind}:${r.execution.id}`;
  const reviewable = true;

  async function decide(action: 'approve' | 'reject' | 'reclassify' | 'duplicate') {
    setBusy(true);
    setError(null);
    try {
      const res = await api.insightReview({ executionKey: key, id: r.id, action, note: note.trim() || undefined, classification: action === 'reclassify' ? cls : undefined, duplicateOf: action === 'duplicate' ? dupOf || undefined : undefined, openedAt: openedAt ?? undefined });
      if (res.record) onUpdated(res.record);
      setNote('');
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title={r.title}
      id="dm-d"
      className="detail-panel"
      actions={<><ExportMenu executionKey={key} defect={r.id} kinds={['defect']} label="Export defect" /><button type="button" className="ghost small" onClick={onClose}>Close</button></>}
    >
      <div className="badges">
        <SeverityBadge severity={r.severity} />
        {r.priority ? <Badge tone="neutral" title="Business priority, from severity and the requirement it protects">Priority {r.priority}</Badge> : null}
        <StateBadge state={r.state} />
        <Badge tone="info">{DISCOVERY_LABEL[r.discovery]}</Badge>
      </div>
      <p className="muted small">{r.stateReason}</p>

      <dl className="facts">
        <dt>Defect id</dt><dd><code>{r.id}</code> · {r.kind}</dd>
        <dt>Independent verification</dt><dd>{VERIFICATION_LABEL[r.verification]}<span className="muted block small">{r.verificationReason}</span></dd>
        <dt>Reproduced in a fresh session</dt><dd>{r.reproduced === null ? <Unavailable why="Not recorded" /> : r.reproduced ? 'Yes' : 'No'}</dd>
        <dt>Reproducible evidence</dt><dd>{r.reproducibleEvidence === null ? <Unavailable /> : r.reproducibleEvidence ? 'Steps and screenshot present' : 'Incomplete'}</dd>
        <dt>Requirement</dt><dd>{r.requirementId ?? 'Not recorded'}</dd>
        <dt>Business impact</dt><dd>{r.businessImpact ?? 'Not recorded'}</dd>
        <dt>Execution</dt><dd>{r.execution.label ?? r.execution.id} <span className="muted">· {r.execution.kind} {r.execution.id.slice(0, 8)} · {when(r.execution.startedAt)}</span></dd>
        <dt>Environment</dt><dd>{r.environment.url}{r.environment.browser ? ` · ${r.environment.browser}` : ''}{r.environment.viewport ? ` · ${r.environment.viewport}` : ''}</dd>
        <dt>Account</dt><dd>{r.account ? `${r.account.alias}${r.account.role ? ` (${r.account.role})` : ''}` : 'Not recorded'}</dd>
        <dt>Discovered by</dt><dd>{DISCOVERY_LABEL[r.discovery]}{r.discoveryDetail ? ` · ${r.discoveryDetail}` : ''}{r.confidence ? ` · model confidence ${r.confidence} (not proof)` : ''}</dd>
        <dt>Occurrences merged</dt><dd>{r.occurrences}</dd>
      </dl>

      {r.preconditions.length ? <><h3>Preconditions</h3><ul className="plain">{r.preconditions.map((p) => <li key={p}>{p}</li>)}</ul></> : null}
      <h3>Steps to reproduce</h3>
      {r.steps.length ? <ol className="step-list">{r.steps.map((s, i) => <li key={`${i}-${s}`}>{s}</li>)}</ol> : <p className="muted">No steps were recorded.</p>}
      <div className="ea">
        <div><h3>Expected</h3><p>{r.expected || 'Not recorded'}</p></div>
        <div><h3>Actual</h3><p>{r.actual || 'Not recorded'}</p></div>
      </div>

      <h3>Evidence</h3>
      {r.evidence.length === 0 ? <p className="muted">No screenshots were kept for this finding.</p> : (
        <div className="evidence-grid">
          {r.evidence.map((e, i) => (
            <div key={i} className={e.before && e.after ? 'pair' : 'single'}>
              {e.before ? <Evidence file={e.before} caption={`Before: ${e.caption}`} /> : null}
              {e.after ? <Evidence file={e.after} caption={`After: ${e.caption}`} /> : null}
              {e.single ? <Evidence file={e.single} caption={e.caption} /> : null}
            </div>
          ))}
        </div>
      )}
      {r.console.length ? <><h3>Console</h3><pre>{r.console.join('\n')}</pre></> : null}
      {r.network.length ? <><h3>Network</h3><pre>{r.network.join('\n')}</pre></> : null}

      {related.length ? (
        <>
          <h3>Related records (same failure)</h3>
          <ul className="plain">{related.map((x) => <li key={x.key}><code>{x.id}</code> {x.title} — {LIFECYCLE_LABEL[x.state]}</li>)}</ul>
        </>
      ) : null}

      {r.decisions.length ? (
        <>
          <h3>Review history</h3>
          <ul className="plain">{r.decisions.map((d, i) => <li key={i}>{when(d.at)} — {d.action}{d.classification ? ` as ${d.classification}` : ''}{d.duplicateOf ? ` of ${d.duplicateOf}` : ''}{d.note ? `: ${d.note}` : ''}</li>)}</ul>
        </>
      ) : null}

      {reviewable ? (
        <div className="review-box">
          <h3>Your decision</h3>
          <label className="field"><span>Note (optional)</span><input type="text" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="actions">
            <button type="button" className="primary" disabled={busy} onClick={() => decide('approve')}>Accept as defect</button>
            <button type="button" className="danger" disabled={busy} onClick={() => decide('reject')}>Reject</button>
          </div>
          <div className="actions">
            <label className="field"><span>Reclassify as</span>
              <select value={cls} onChange={(e) => setCls(e.target.value)}>
                {['confirmed', 'suspected', 'suspected-false-positive', 'intermittent', 'automation-failure', 'not-a-defect'].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <button type="button" className="ghost" disabled={busy} onClick={() => decide('reclassify')}>Reclassify</button>
            <label className="field"><span>Duplicate of</span>
              <select value={dupOf} onChange={(e) => setDupOf(e.target.value)}>
                <option value="">Choose a defect</option>
                {related.map((x) => <option key={x.key} value={x.id}>{x.id} {x.title.slice(0, 50)}</option>)}
              </select>
            </label>
            <button type="button" className="ghost" disabled={busy || !dupOf} onClick={() => decide('duplicate')}>Mark duplicate</button>
          </div>
          <p className="muted small">Review time is recorded from when you opened this defect to when you decide. It is stored with your decision and used only to report average review time.</p>
          {error ? <div className="banner error" role="alert">{error}</div> : null}
        </div>
      ) : null}
    </Panel>
  );
}
