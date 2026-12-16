import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type HybridData, type HybridListItem, type HybridStart, type RunListItem, type ServerConfig } from '../api.ts';
import type { Category, Comparison, HybridReport, Mode, Review, TestResult } from '../../../src/shared/hybrid.ts';
import type { ReviewedCandidate, ReviewedDefect } from '../../../src/agent/hybrid/review.ts';
import { SAUCEDEMO_REQUIREMENTS } from './NewRun.tsx';

const MODES: Array<{ id: Mode; label: string; paid: boolean; help: string }> = [
  { id: 'verify', label: 'Deterministic verification only', paid: false, help: 'Playwright checks built from the requirements.' },
  { id: 'explore', label: 'AI exploratory testing only', paid: true, help: 'Independent exploration, no verification.' },
  { id: 'hybrid', label: 'Hybrid exploration and verification', paid: true, help: 'Explore, verify, compare, then look again at disagreements.' },
  { id: 'investigate', label: 'Targeted discrepancy investigation', paid: true, help: 'Only the open disagreements of an earlier execution.' },
  { id: 'reconcile', label: 'Historical reconciliation', paid: false, help: 'Compare saved runs. No browser, no model.' },
];

const GROUPS: Array<{ id: string; label: string; categories: Category[] | null }> = [
  { id: 'all', label: 'All comparisons', categories: null },
  { id: 'passes', label: 'Matching passes', categories: ['verified-pass', 'partial-pass'] },
  { id: 'failures', label: 'Matching failures', categories: ['matching-failure', 'different-failures'] },
  { id: 'conflicts', label: 'Conflicting results', categories: ['potential-false-negative', 'potential-false-positive'] },
  { id: 'missed', label: 'Not tested by the AI', categories: ['missed-by-ai', 'deterministic-only'] },
  { id: 'gaps', label: 'Not verified independently', categories: ['ai-only', 'non-equivalent'] },
  { id: 'unresolved', label: 'Blocked or inconclusive', categories: ['unresolved'] },
];

const words = (s: string) => s.replace(/-/g, ' ');
const money = (n: number) => `$${n.toFixed(4)}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

interface Form {
  mode: Mode;
  targetUrl: string;
  requirements: string;
  username: string;
  password: string;
  accountAlias: string;
  accountRole: string;
  provider: 'deterministic' | 'anthropic';
  budgetUsd: number;
  maxSteps: number;
  appVersion: string;
  label: string;
  aiRunId: string;
  deterministicIds: string[];
  parentId: string;
  only: string[];
  maxInvestigations: number;
  maxAttempts: number;
  maxMinutes: number;
}

export function HybridView({ config, runs, onFinished }: { config: ServerConfig; runs: RunListItem[]; onFinished: () => void }) {
  const demo = config.authorizedTargets.find((t) => config.sandboxOrigins.includes(t)) ?? config.authorizedTargets[0] ?? '';
  const sauce = config.authorizedTargets.find((t) => t.includes('saucedemo.com'));
  const [form, setForm] = useState<Form>({
    mode: 'verify',
    targetUrl: demo ? `${demo}/` : '',
    requirements: config.demoRequirements,
    username: '',
    password: '',
    accountAlias: '',
    accountRole: '',
    provider: 'deterministic',
    budgetUsd: 0,
    maxSteps: 60,
    appVersion: '',
    label: '',
    aiRunId: '',
    deterministicIds: [],
    parentId: '',
    only: [],
    maxInvestigations: 12,
    maxAttempts: 2,
    maxMinutes: 30,
  });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((s) => ({ ...s, [k]: v }));
  const [list, setList] = useState<HybridListItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [data, setData] = useState<HybridData | null>(null);
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = (err: unknown) => {
    const a = err as ApiError;
    setError({ message: a.message, details: a.details ?? [] });
  };

  const refresh = useCallback(async () => {
    const all = await api.hybridList();
    setList(all);
    setSelected((cur) => cur ?? all[0]?.id ?? null);
  }, []);

  useEffect(() => {
    refresh().catch(fail);
  }, [refresh]);

  useEffect(() => {
    if (!selected) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await api.hybrid(selected);
        if (stop) return;
        setData(next);
        if (next.running) timer = setTimeout(tick, 1200);
        else {
          await refresh();
          onFinished();
        }
      } catch {
        // Not yet written to disk: a new execution appears within moments.
        if (!stop) timer = setTimeout(tick, 800);
      }
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [selected, refresh, onFinished]);

  const mode = MODES.find((m) => m.id === form.mode)!;
  const needsTarget = form.mode !== 'reconcile';
  const paidNow = mode.paid && form.provider === 'anthropic';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice('');
    setBusy(true);
    const body: HybridStart = {
      mode: form.mode,
      label: form.label || undefined,
      appVersion: form.appVersion || undefined,
      limits: { maxInvestigations: form.maxInvestigations, maxAttemptsPerDiscrepancy: form.maxAttempts, maxDurationMs: form.maxMinutes * 60_000 },
    };
    if (needsTarget) {
      body.config = {
        targetUrl: form.targetUrl,
        requirements: form.requirements,
        credentials: form.username && form.password ? { username: form.username, password: form.password } : undefined,
        account: form.accountAlias || form.accountRole ? { alias: form.accountAlias || undefined, role: form.accountRole || undefined } : undefined,
        provider: form.mode === 'verify' ? 'deterministic' : form.provider,
        budgetUsd: paidNow ? form.budgetUsd : 0,
        maxSteps: form.maxSteps,
      };
    }
    if (form.mode === 'reconcile') {
      body.aiRunId = form.aiRunId || undefined;
      body.deterministicIds = form.deterministicIds;
    }
    if (form.mode === 'investigate') {
      body.parentId = form.parentId || undefined;
      body.only = form.only.length ? form.only : undefined;
    }
    try {
      const { id } = await api.hybridStart(body);
      setData(null);
      setSelected(id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const preset = (target: string, requirements: string, username: string, password: string, accountAlias: string) =>
    setForm((s) => ({ ...s, targetUrl: `${target}/`, requirements, username, password, accountAlias, accountRole: accountAlias ? 'Shopper' : '' }));

  async function review(body: Omit<Review, 'at'>) {
    if (!data) return;
    setError(null);
    try {
      setData(await api.hybridReview(data.report.id, body));
    } catch (err) {
      fail(err);
    }
  }

  async function promote(c: ReviewedCandidate) {
    if (!data) return;
    setError(null);
    try {
      const { file, note } = await api.hybridPromote(data.report.id, c.id);
      setNotice(`${file}: ${note}`);
    } catch (err) {
      fail(err);
    }
  }

  function investigate(keys: string[]) {
    if (!data) return;
    setForm((s) => ({ ...s, mode: 'investigate', parentId: data.report.id, only: keys, targetUrl: data.report.targetUrl, requirements: data.report.requirements.map((r) => `${r.id}: ${r.text}`).join('\n') }));
    setNotice('Enter the test account, choose a provider and start the investigation.');
    document.getElementById('hyb-form')?.scrollIntoView({ block: 'start' });
  }

  return (
    <section aria-labelledby="hyb-h">
      <div className="section-head">
        <h1 id="hyb-h">Hybrid verification</h1>
        <div className="presets" role="group" aria-label="Verification presets">
          <button type="button" className="ghost" onClick={() => preset(demo, config.demoRequirements, 'shopper', 'demo-pass-123', 'demo-buyer')}>Use demo store</button>
          <button type="button" className="ghost" disabled={!sauce} onClick={() => preset(sauce!, SAUCEDEMO_REQUIREMENTS, 'standard_user', 'secret_sauce', '')}>Use SauceDemo</button>
        </div>
      </div>

      <form id="hyb-form" className="card" onSubmit={submit}>
        <fieldset className="modes">
          <legend>Execution mode</legend>
          {MODES.map((m) => (
            <label key={m.id} className="radio">
              <input type="radio" name="hybrid-mode" checked={form.mode === m.id} onChange={() => set('mode', m.id)} />
              <span>
                <strong>{m.label}</strong> <span className={`chip ${m.paid ? 'tag-paid' : 'tag-free'}`}>{m.paid ? 'API credit with a live model' : 'No API credit'}</span>
                <br />
                <small>{m.help}</small>
              </span>
            </label>
          ))}
        </fieldset>

        {form.mode === 'reconcile' && (
          <>
            <label>
              Original AI run
              <select value={form.aiRunId} onChange={(e) => set('aiRunId', e.target.value)}>
                <option value="">None</option>
                {runs.filter((r) => !/replayed/i.test(r.provider.label)).map((r) => <option key={r.id} value={r.id}>{`${r.label ?? r.id.slice(0, 8)} — ${r.provider.label}`}</option>)}
              </select>
              <small>Replays of recorded decisions are not offered: they are not independent discovery.</small>
            </label>
            <fieldset>
              <legend>Deterministic sources</legend>
              {runs.map((r) => (
                <label key={r.id} className="check">
                  <input
                    type="checkbox"
                    checked={form.deterministicIds.includes(r.id)}
                    onChange={(e) => set('deterministicIds', e.target.checked ? [...form.deterministicIds, r.id] : form.deterministicIds.filter((x) => x !== r.id))}
                  />
                  {`${r.label ?? r.id.slice(0, 8)} — ${r.provider.label}`}
                </label>
              ))}
              {list.filter((h) => !h.running).map((h) => (
                <label key={h.id} className="check">
                  <input
                    type="checkbox"
                    checked={form.deterministicIds.includes(h.id)}
                    onChange={(e) => set('deterministicIds', e.target.checked ? [...form.deterministicIds, h.id] : form.deterministicIds.filter((x) => x !== h.id))}
                  />
                  {`Verification of ${h.label ?? h.id.slice(0, 8)} (${h.mode})`}
                </label>
              ))}
              {runs.length === 0 && list.length === 0 && <p className="muted">No saved runs yet.</p>}
            </fieldset>
          </>
        )}

        {form.mode === 'investigate' && (
          <label>
            Execution to investigate
            <select value={form.parentId} onChange={(e) => setForm((s) => ({ ...s, parentId: e.target.value, only: [] }))} required>
              <option value="">Choose…</option>
              {list.filter((h) => !h.running).map((h) => <option key={h.id} value={h.id}>{`${h.label ?? h.id.slice(0, 8)} — ${h.mode}`}</option>)}
            </select>
            <small>{form.only.length ? `Limited to ${form.only.length} chosen discrepancy.` : 'All open discrepancies.'}</small>
          </label>
        )}

        {needsTarget && (
          <>
            <label>
              Application URL
              <input value={form.targetUrl} onChange={(e) => set('targetUrl', e.target.value)} required />
              <small>Authorized origins only: {config.authorizedTargets.join(', ')}</small>
            </label>
            <label>
              Requirements to verify
              <textarea rows={6} value={form.requirements} onChange={(e) => set('requirements', e.target.value)} required />
            </label>
            <div className="ea">
              <label>
                Test username
                <input autoComplete="off" value={form.username} onChange={(e) => setForm((s) => ({ ...s, username: e.target.value, accountAlias: '', accountRole: '' }))} />
              </label>
              <label>
                Test password
                <input type="password" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} />
              </label>
              <label>
                Test account alias
                <input maxLength={60} value={form.accountAlias} onChange={(e) => set('accountAlias', e.target.value)} />
              </label>
              <label>
                Application version
                <input maxLength={80} value={form.appVersion} onChange={(e) => set('appVersion', e.target.value)} placeholder="Optional; results from different versions are not compared" />
              </label>
            </div>
          </>
        )}

        {mode.paid && (
          <div className="ea">
            <label>
              Exploration provider
              <select value={form.provider} onChange={(e) => set('provider', e.target.value as Form['provider'])}>
                <option value="deterministic">Deterministic harness (no AI, $0)</option>
                <option value="anthropic">{`Anthropic Claude (live) — ${config.live.available ? 'available' : 'blocked'}`}</option>
              </select>
            </label>
            <label>
              Total API budget (USD)
              <input type="number" min={0} max={15} step={0.05} value={form.budgetUsd} disabled={!paidNow} onChange={(e) => set('budgetUsd', Number(e.target.value))} />
            </label>
            <label>
              Exploration step limit
              <input type="number" min={1} max={150} value={form.maxSteps} onChange={(e) => set('maxSteps', Number(e.target.value))} />
            </label>
          </div>
        )}

        <details>
          <summary>Limits</summary>
          <div className="ea">
            <label>
              Maximum investigations
              <input type="number" min={0} max={50} value={form.maxInvestigations} onChange={(e) => set('maxInvestigations', Number(e.target.value))} />
            </label>
            <label>
              AI attempts per discrepancy
              <input type="number" min={0} max={5} value={form.maxAttempts} onChange={(e) => set('maxAttempts', Number(e.target.value))} />
            </label>
            <label>
              Maximum duration (minutes)
              <input type="number" min={1} max={240} value={form.maxMinutes} onChange={(e) => set('maxMinutes', Number(e.target.value))} />
            </label>
            <label>
              Execution label
              <input maxLength={80} value={form.label} onChange={(e) => set('label', e.target.value)} />
            </label>
          </div>
        </details>

        {paidNow && (
          <div className="banner warn" role="status">
            {config.live.available
              ? `This execution can spend up to $${form.budgetUsd.toFixed(2)} of API credit ($${config.live.remainingAggregateUsd.toFixed(2)} of the total allowance is left).`
              : `Live mode is blocked and nothing will be started: ${config.live.reasons.join(' ')}`}
          </div>
        )}
        {error && (
          <div className="banner error" role="alert">
            <strong>{error.message}</strong>
            {error.details.length > 0 && <ul>{error.details.map((d) => <li key={d}>{d}</li>)}</ul>}
          </div>
        )}
        {notice && <p className="banner warn" role="status">{notice}</p>}
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Starting…' : 'Start verification'}</button>
        </div>
      </form>

      {list.length > 0 && (
        <div className="card">
          <label>
            Show execution
            <select value={selected ?? ''} onChange={(e) => { setData(null); setSelected(e.target.value); }}>
              {list.map((h) => <option key={h.id} value={h.id}>{`${new Date(h.createdAt).toLocaleString()} — ${h.label ?? h.mode} — ${h.status}`}</option>)}
            </select>
          </label>
        </div>
      )}

      {data && <Results data={data} onReview={review} onPromote={promote} onInvestigate={investigate} />}
    </section>
  );
}

function Stat({ label, value, tone = '' }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className={`stat ${tone}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  );
}

function Scroll({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // Keyboard users must be able to scroll a wide table.
    <div className="scroll" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

interface Actions {
  onReview: (r: Omit<Review, 'at'>) => void;
  onPromote: (c: ReviewedCandidate) => void;
  onInvestigate: (keys: string[]) => void;
}

function Results({ data, onReview, onPromote, onInvestigate }: { data: HybridData } & Actions) {
  const { report: r, running } = data;
  const m = r.metrics;
  const count = (...c: Category[]) => r.comparisons.filter((x) => c.includes(x.category)).length;
  return (
    <>
      <div className="section-head">
        <h2>
          Execution {r.label ?? r.id.slice(0, 8)} — <span aria-live="polite">{running ? 'running' : r.status}</span>
        </h2>
        <div className="presets" role="group" aria-label="Export verification report">
          {running && <button type="button" className="danger" onClick={() => void api.hybridCancel(r.id)}>Stop verification</button>}
          <a className="button ghost" href={api.hybridExportUrl(r.id, 'json')} download>JSON</a>
          <a className="button ghost" href={api.hybridExportUrl(r.id, 'md')} download>Markdown</a>
          <a className="button ghost" href={api.hybridExportUrl(r.id, 'html')} download>HTML</a>
        </div>
      </div>
      {running && <ul className="log card" aria-label="Progress">{data.progress.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      {r.notices.map((n) => <p key={n} className="banner warn">{n}</p>)}
      {r.status === 'failed' && <p className="banner error" role="alert">{r.stopReason}</p>}

      <div className="stats">
        <Stat label="Independent AI findings" value={m.aiFindings} />
        <Stat label="Independent Playwright findings" value={m.deterministicFindings} />
        <Stat label="Matching passes" value={count('verified-pass', 'partial-pass')} tone="good" />
        <Stat label="Matching failures" value={count('matching-failure', 'different-failures')} />
        <Stat label="Conflicting results" value={count('potential-false-negative', 'potential-false-positive')} tone="warn" />
        <Stat label="Missed by the AI" value={count('missed-by-ai')} tone="warn" />
        <Stat label="Investigations" value={r.investigations.length} />
        <Stat label="Confirmed unique defects" value={m.confirmedDefects} tone="bad" />
        <Stat label="Suspected findings" value={m.suspectedDefects} tone="warn" />
        {m.accessibilityFindings !== undefined && <Stat label="Accessibility findings" value={m.accessibilityFindings} tone="warn" />}
        {m.usabilityFindings !== undefined && <Stat label="Usability findings" value={m.usabilityFindings} tone="warn" />}
        <Stat label="Unresolved discrepancies" value={m.remaining} />
        <Stat label="Awaiting review" value={data.queue.length} />
        <Stat label="Verified criteria" value={`${m.verifiedCriterionCoveragePct}%`} />
        <Stat label="Verification API cost" value={money(m.costUsd)} />
        <Stat label="Verification duration" value={seconds(m.durationMs)} />
      </div>
      <p className="muted small">{m.accuracyNote} {m.savings.note}</p>

      <div className="card">
        <h3>Phases</h3>
        <Scroll label="Phases">
          <table>
            <thead>
              <tr><th scope="col">Phase</th><th scope="col">Status</th><th scope="col">Duration</th><th scope="col">API cost</th><th scope="col">Tokens in / out</th><th scope="col">Note</th></tr>
            </thead>
            <tbody>
              {r.phases.map((p, i) => (
                <tr key={i}><td>{p.name}</td><td>{p.status}</td><td>{seconds(p.durationMs)}</td><td>{money(p.costUsd)}</td><td>{p.inputTokens} / {p.outputTokens}</td><td>{p.note}</td></tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      </div>

      <Comparisons report={r} onInvestigate={onInvestigate} running={running} />

      <div className="card">
        <h3>Acceptance-criterion coverage</h3>
        <p className="muted small">
          Of {r.coverage.totals.criteria} criteria: attempted {r.coverage.totals.attempted}, by AI {r.coverage.totals.ai}, deterministic {r.coverage.totals.deterministic}, independently verified {r.coverage.totals.independentlyVerified}, combined {r.coverage.totals.combined}.
        </p>
        <Scroll label="Coverage">
          <table>
            <thead>
              <tr><th scope="col">Criterion</th><th scope="col">AI</th><th scope="col">Playwright</th><th scope="col">Combined</th><th scope="col">Weak or missing</th></tr>
            </thead>
            <tbody>
              {r.coverage.rows.map((row) => (
                <tr key={row.criterionId}>
                  <td><strong>{row.criterionId}</strong><br />{row.text}</td>
                  <td>{words(row.ai)}</td>
                  <td>{words(row.deterministic)}</td>
                  <td>{words(row.combined)}{row.independentlyVerified ? ' (verified)' : ''}</td>
                  <td>{[...row.aiWeaknesses, ...row.untested].map(words).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      </div>

      <div className="card">
        <h3>Targeted investigations</h3>
        {r.investigations.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <Scroll label="Investigations">
            <table>
              <thead>
                <tr><th scope="col">Comparison</th><th scope="col">Resolution</th><th scope="col">Attempts / actions</th><th scope="col">Cost</th><th scope="col">Reason</th></tr>
              </thead>
              <tbody>
                {r.investigations.map((i) => (
                  <tr key={i.id}><td>{i.comparisonKey.split('|').filter(Boolean).join(' · ')}</td><td>{words(i.resolution)} ({i.status})</td><td>{i.aiAttempts} / {i.actions}</td><td>{money(i.costUsd)}</td><td>{i.reason}</td></tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        )}
      </div>

      <h3>Defects and findings ({data.defects.length})</h3>
      {data.defects.map((d) => <DefectCard key={d.id} d={d} report={r} running={running} onReview={onReview} onInvestigate={onInvestigate} />)}

      <div className="card">
        <h3>Review after the run ({data.queue.length})</h3>
        <p className="muted small">Nothing here held up the execution.</p>
        <ul>
          {data.queue.map((q) => (
            <li key={`${q.target}:${q.id}`}>
              <strong>{q.title}</strong> — {q.reason}
              {q.target === 'comparison' && !running && (
                <span className="review-actions">
                  <button type="button" className="ghost small" aria-label={`Mark reviewed: ${q.id}`} onClick={() => onReview({ target: 'comparison', id: q.id, action: 'approve' })}>Mark reviewed</button>
                  <button type="button" className="ghost small" aria-label={`Investigate: ${q.id}`} onClick={() => onInvestigate([q.id])}>Investigate</button>
                </span>
              )}
            </li>
          ))}
        </ul>
        {data.queue.length === 0 && <p className="muted">Nothing is waiting.</p>}
      </div>

      <div className="card">
        <h3>Regression test candidates ({data.candidates.length})</h3>
        <p className="muted small">A test is written only after approval, and joins the suite only when committed.</p>
        {data.candidates.map((c) => (
          <details key={c.id}>
            <summary>{c.id} · {c.requirementId} · {c.priority} · {c.approval}</summary>
            <p><strong>Expected.</strong> {c.expected}</p>
            <ol>{c.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
            <p className="muted small">{c.checkId ? `Automated by the check ${c.checkId}.` : 'No deterministic check covers this; it needs a hand-written test.'}</p>
            {!running && (
              <div className="review-actions">
                <button type="button" className="ghost small" aria-label={`Approve candidate ${c.id}`} onClick={() => onReview({ target: 'candidate', id: c.id, action: 'approve' })}>Approve</button>
                <button type="button" className="ghost small" aria-label={`Reject candidate ${c.id}`} onClick={() => onReview({ target: 'candidate', id: c.id, action: 'reject' })}>Reject</button>
                <button type="button" className="ghost small" aria-label={`Create test for ${c.id}`} disabled={c.approval !== 'approved' || !c.checkId} onClick={() => onPromote(c)}>Create Playwright test</button>
              </div>
            )}
          </details>
        ))}
      </div>
    </>
  );
}

function Evidence({ result }: { result: TestResult }) {
  return (
    <div>
      <p><span className={`chip st-${result.outcome}`}>{result.outcome}</span> <span className="muted small">{[result.variant, result.testCase, result.path].filter(Boolean).join(', ')}</span></p>
      <p><strong>Expected.</strong> {result.expected}</p>
      <p><strong>Actual.</strong> {result.actual}</p>
      {result.weaknesses.length > 0 && <p className="warn">Weak assertion: {result.weaknesses.map(words).join(', ')}</p>}
      {result.steps.length > 0 && (
        <details>
          <summary>Steps ({result.steps.length})</summary>
          <ol className="small">{result.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        </details>
      )}
      {result.evidence.map((e) => (
        <figure key={e.file}>
          <img className="evidence" src={api.evidenceUrl(e)} alt={`${result.source}: ${e.caption}`} loading="lazy" />
          <figcaption>{e.caption}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function Comparisons({ report, running, onInvestigate }: { report: HybridReport; running: boolean; onInvestigate: (keys: string[]) => void }) {
  const [group, setGroup] = useState('all');
  const [open, setOpen] = useState<string | null>(null);
  const categories = GROUPS.find((g) => g.id === group)!.categories;
  const rows = report.comparisons.filter((c) => !categories || categories.includes(c.category));
  const all = [...report.results.ai, ...report.results.deterministic, ...report.results.assisted];
  const columns = (c: Comparison) =>
    [
      { title: 'Independent AI', results: report.results.ai.filter((r) => c.ai.resultIds.includes(r.id)) },
      { title: 'Independent Playwright', results: report.results.deterministic.filter((r) => c.deterministic.resultIds.includes(r.id)) },
      { title: 'Targeted reinvestigation', results: all.filter((r) => r.source === 'assisted' && r.criterionId === c.criterionId && r.variant === c.variant && r.testCase === c.testCase && (!c.path || r.path === c.path)) },
    ].filter((col, i) => i < 2 || col.results.length > 0);

  return (
    <div className="card">
      <h3>Side-by-side comparison</h3>
      <label>
        Show comparisons
        <select value={group} onChange={(e) => setGroup(e.target.value)}>
          {GROUPS.map((g) => <option key={g.id} value={g.id}>{`${g.label} (${report.comparisons.filter((c) => !g.categories || g.categories.includes(c.category)).length})`}</option>)}
        </select>
      </label>
      <Scroll label="Comparisons">
        <table>
          <thead>
            <tr><th scope="col">Criterion</th><th scope="col">Category</th><th scope="col">AI</th><th scope="col">Playwright</th><th scope="col">Evidence</th></tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <Fragment key={c.key}>
                <tr className={open === c.key ? 'selected' : ''}>
                  <td>{c.criterionId}<br /><span className="muted small">{[c.variant, c.testCase, c.path].filter(Boolean).join(', ')}</span></td>
                  <td>{words(c.category)}</td>
                  <td><span className={`chip st-${c.ai.outcome}`}>{c.ai.outcome}</span></td>
                  <td><span className={`chip st-${c.deterministic.outcome}`}>{c.deterministic.outcome}</span></td>
                  <td>
                    <button type="button" className="ghost small" aria-expanded={open === c.key} aria-label={`Compare evidence for ${[c.criterionId, c.variant, c.testCase, c.path].filter(Boolean).join(' ')}`} onClick={() => setOpen(open === c.key ? null : c.key)}>
                      {open === c.key ? 'Hide' : 'Compare'}
                    </button>
                  </td>
                </tr>
                {open === c.key && (
                  <tr>
                    <td colSpan={5}>
                      {c.reasons.map((reason) => <p key={reason} className="muted small">{reason}</p>)}
                      <div className="compare">
                        {columns(c).map((col) => (
                          <div key={col.title} className="side">
                            <h4>{col.title}</h4>
                            {col.results.length === 0 ? <p className="muted">Not tested.</p> : col.results.map((r) => <Evidence key={r.id} result={r} />)}
                          </div>
                        ))}
                      </div>
                      {c.needsInvestigation && !running && <button type="button" className="ghost small" onClick={() => onInvestigate([c.key])}>Investigate this discrepancy</button>}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </Scroll>
      {rows.length === 0 && <p className="muted">Nothing in this group.</p>}
    </div>
  );
}

const CLASSIFICATIONS = ['confirmed', 'suspected', 'suspected-false-positive', 'intermittent', 'automation-failure'] as const;

function DefectCard({ d, report, running, onReview, onInvestigate }: { d: ReviewedDefect; report: HybridReport; running: boolean } & Pick<Actions, 'onReview' | 'onInvestigate'>) {
  const [classification, setClassification] = useState<(typeof CLASSIFICATIONS)[number]>('suspected');
  const keys = report.comparisons.filter((c) => [...c.ai.resultIds, ...c.deterministic.resultIds].some((id) => d.resultIds.includes(id))).map((c) => c.key);
  const confirmed = d.status === 'confirmed' || d.status === 'confirmed-by-reinvestigation';
  return (
    <article className={`finding card ${confirmed ? 'confirmed-defect' : 'suspected-defect'}`} aria-labelledby={`d-${d.id}`}>
      <header>
        <h4 id={`d-${d.id}`}>{d.title}</h4>
        <div className="chips">
          <span className="chip">{words(d.status)}</span>
          {d.kind && d.kind !== 'defect' && <span className="chip">{d.kind}</span>}
          <span className="chip">{d.discovery === 'both' ? 'found by both' : `found by ${d.discovery}`}</span>
          <span className={`chip sev-${d.severity}`}>{d.severity}</span>
          {d.awaitingReview && <span className="chip risk-medium">awaiting review</span>}
        </div>
      </header>
      <p className="muted small">{d.id} · {d.requirementId ?? 'no requirement'} · account {d.account.alias} ({d.account.role}) · confidence {d.confidence}</p>
      {d.reviewReason && d.awaitingReview && <p className="warn">{d.reviewReason}</p>}
      <div className="ea">
        <div><strong>Expected</strong><p>{d.expected}</p></div>
        <div><strong>Actual</strong><p>{d.actual}</p></div>
      </div>
      {d.steps.length > 0 && (
        <details>
          <summary>Reproduction steps ({d.steps.length})</summary>
          <ul className="small">{d.preconditions.map((p) => <li key={p}>{p}</li>)}</ul>
          <ol>{d.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        </details>
      )}
      {d.evidence.length > 0 && (
        <details>
          <summary>Screenshots ({d.evidence.length})</summary>
          {d.evidence.map((e) => <img key={`${e.executionId}/${e.file}`} className="evidence" src={api.evidenceUrl(e)} alt={`${d.id}: ${e.caption}`} loading="lazy" />)}
        </details>
      )}
      {(d.console.length > 0 || d.network.length > 0) && (
        <details>
          <summary>Console and network evidence</summary>
          <pre tabIndex={0}>{[...d.console, ...d.network].join('\n')}</pre>
        </details>
      )}
      {!running && (
        <div className="review-actions">
          <button type="button" className="ghost small" aria-label={`Confirm ${d.id}`} onClick={() => onReview({ target: 'defect', id: d.id, action: 'approve' })}>Confirm defect</button>
          <button type="button" className="ghost small" aria-label={`Reject ${d.id}`} onClick={() => onReview({ target: 'defect', id: d.id, action: 'reject' })}>Reject</button>
          <select aria-label={`New classification for ${d.id}`} value={classification} onChange={(e) => setClassification(e.target.value as typeof classification)}>
            {CLASSIFICATIONS.map((c) => <option key={c} value={c}>{words(c)}</option>)}
          </select>
          <button type="button" className="ghost small" aria-label={`Reclassify ${d.id}`} onClick={() => onReview({ target: 'defect', id: d.id, action: 'reclassify', classification })}>Reclassify</button>
          {keys.length > 0 && <button type="button" className="ghost small" aria-label={`Investigate ${d.id}`} onClick={() => onInvestigate(keys)}>Investigate</button>}
        </div>
      )}
    </article>
  );
}
