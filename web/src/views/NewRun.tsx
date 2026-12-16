import { useState, type FormEvent } from 'react';
import { api, ApiError, type ServerConfig } from '../api.ts';
import sauceDoc from '../../../docs/saucedemo-requirements.md?raw';

// The same business requirements the CLI and EXTERNAL-VALIDATION.md use.
export const SAUCEDEMO_REQUIREMENTS = (/```text\r?\n([\s\S]*?)```/.exec(sauceDoc)?.[1] ?? '').replace(/\r/g, '').trim();

interface FormState {
  targetUrl: string;
  requirements: string;
  gherkin: string;
  objectives: string;
  username: string;
  accountAlias: string;
  accountRole: string;
  password: string;
  maxSteps: number;
  budgetUsd: number;
  pathPrefixes: string;
  allowFormSubmission: boolean;
  checkResponsive: boolean;
  provider: 'deterministic' | 'anthropic';
  label: string;
}

export function NewRunView({ config, onStarted }: { config: ServerConfig; onStarted: (id: string) => void }) {
  const demoTarget = config.authorizedTargets.find((t) => config.sandboxOrigins.includes(t)) ?? config.authorizedTargets[0] ?? '';
  const sauce = config.authorizedTargets.find((t) => t.includes('saucedemo.com'));
  const [f, setF] = useState<FormState>({
    targetUrl: demoTarget ? `${demoTarget}/` : '',
    requirements: config.demoRequirements,
    gherkin: '',
    objectives: '',
    username: '',
    accountAlias: '',
    accountRole: '',
    password: '',
    maxSteps: config.defaults.maxSteps,
    budgetUsd: config.defaults.budgetUsd,
    pathPrefixes: '',
    allowFormSubmission: true,
    checkResponsive: true,
    provider: 'deterministic',
    label: '',
  });
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));

  const presetDemo = (steps: number) =>
    setF((s) => ({
      ...s,
      targetUrl: `${demoTarget}/`,
      requirements: config.demoRequirements,
      username: 'shopper',
      password: 'demo-pass-123',
      accountAlias: 'demo-buyer',
      accountRole: 'Shopper',
      maxSteps: steps,
      label: steps > 20 ? 'Demo store — full exploration' : 'Demo store — quick run',
    }));
  const presetSauce = () =>
    setF((s) => ({ ...s, targetUrl: `${sauce}/`, requirements: SAUCEDEMO_REQUIREMENTS, username: 'standard_user', password: 'secret_sauce', accountAlias: '', accountRole: '', maxSteps: 120, label: 'SauceDemo — external demo' }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { id } = await api.start({
        targetUrl: f.targetUrl,
        requirements: f.requirements,
        gherkin: f.gherkin || undefined,
        objectives: f.objectives || undefined,
        credentials: f.username && f.password ? { username: f.username, password: f.password } : undefined,
        account: f.accountAlias || f.accountRole ? { alias: f.accountAlias || undefined, role: f.accountRole || undefined } : undefined,
        maxSteps: f.maxSteps,
        budgetUsd: f.budgetUsd,
        scope: {
          pathPrefixes: f.pathPrefixes.split(',').map((s) => s.trim()).filter(Boolean),
          allowFormSubmission: f.allowFormSubmission,
          checkResponsive: f.checkResponsive,
        },
        provider: f.provider,
        label: f.label || undefined,
      });
      onStarted(id);
    } catch (err) {
      const a = err as ApiError;
      setError({ message: a.message, details: a.details ?? [] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="new-h">
      <div className="section-head">
        <h1 id="new-h">New test execution</h1>
        <div className="presets" role="group" aria-label="Presets">
          <button type="button" className="ghost" onClick={() => presetDemo(20)}>Demo store · quick (20 steps)</button>
          <button type="button" className="ghost" onClick={() => presetDemo(120)}>Demo store · full (120 steps)</button>
          <button type="button" className="ghost" onClick={presetSauce} disabled={!sauce} title={sauce ? '' : 'Enable ALLOW_SAUCEDEMO=1 on the server'}>SauceDemo · external</button>
        </div>
      </div>
      <form className="grid-form" onSubmit={submit}>
        <div className="card span2">
          <h2>Target and requirements</h2>
          <label>
            Website URL
            <input name="targetUrl" value={f.targetUrl} onChange={(e) => set('targetUrl', e.target.value)} required list="targets" />
            <datalist id="targets">{config.authorizedTargets.map((t) => <option key={t} value={`${t}/`} />)}</datalist>
            <small>Only operator-authorized origins can be tested: {config.authorizedTargets.join(', ')}</small>
          </label>
          <label>
            Business requirements
            <textarea name="requirements" rows={9} value={f.requirements} onChange={(e) => set('requirements', e.target.value)} required />
            <small>One per line. Use stable IDs such as <code>REQ-CART-01: …</code>; other lines get sequential IDs.</small>
          </label>
          <details>
            <summary>Optional Gherkin scenarios and objectives</summary>
            <label>
              Gherkin scenarios
              <textarea name="gherkin" rows={4} value={f.gherkin} onChange={(e) => set('gherkin', e.target.value)} placeholder="Scenario: Guest cannot check out" />
            </label>
            <label>
              Testing objectives
              <textarea name="objectives" rows={2} value={f.objectives} onChange={(e) => set('objectives', e.target.value)} />
            </label>
          </details>
        </div>
        <div className="card">
          <h2>Test account</h2>
          <label>
            Username
            <input name="username" autoComplete="off" value={f.username} onChange={(e) => setF((s) => ({ ...s, username: e.target.value, accountAlias: '', accountRole: '' }))} />
          </label>
          <label>
            Password
            <input name="password" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set('password', e.target.value)} />
          </label>
          <label>
            Account alias (shown in reports)
            <input name="accountAlias" maxLength={60} value={f.accountAlias} onChange={(e) => set('accountAlias', e.target.value)} placeholder="e.g. buyer-basic" />
          </label>
          <label>
            Account role
            <input name="accountRole" maxLength={80} value={f.accountRole} onChange={(e) => set('accountRole', e.target.value)} placeholder="e.g. Shopper" />
          </label>
          <small>Held in server memory for the run only. Never stored, never sent to a model, masked in screenshots and reports.</small>
        </div>
        <div className="card">
          <h2>Scope and budget</h2>
          <label>
            Maximum steps
            <input name="maxSteps" type="number" min={1} max={150} value={f.maxSteps} onChange={(e) => set('maxSteps', Number(e.target.value))} />
          </label>
          <label>
            Maximum API budget (USD)
            <input name="budgetUsd" type="number" min={0} max={15} step={0.05} value={f.budgetUsd} onChange={(e) => set('budgetUsd', Number(e.target.value))} />
          </label>
          <label>
            Allowed path prefixes
            <input name="pathPrefixes" placeholder="/ (whole origin)" value={f.pathPrefixes} onChange={(e) => set('pathPrefixes', e.target.value)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={f.allowFormSubmission} onChange={(e) => set('allowFormSubmission', e.target.checked)} /> Allow form submission
          </label>
          <label className="check">
            <input type="checkbox" checked={f.checkResponsive} onChange={(e) => set('checkResponsive', e.target.checked)} /> Include responsive checks
          </label>
        </div>
        <fieldset className="card span2">
          <legend>Decision provider</legend>
          <label className="radio">
            <input type="radio" name="provider" checked={f.provider === 'deterministic'} onChange={() => set('provider', 'deterministic')} />
            <span><strong>Deterministic harness</strong> — rule-based, no AI, $0. Used for offline demos and CI.</span>
          </label>
          <label className="radio">
            <input type="radio" name="provider" checked={f.provider === 'anthropic'} onChange={() => set('provider', 'anthropic')} />
            <span>
              <strong>Anthropic Claude (live)</strong> — {config.live.model}.{' '}
              {config.live.available ? <span className="ok">Available · ${config.live.remainingAggregateUsd.toFixed(2)} allowance left</span> : <span className="warn">Blocked</span>}
            </span>
          </label>
          {f.provider === 'anthropic' && !config.live.available && (
            <div className="banner warn" role="status">
              <strong>Live mode is blocked.</strong> A run will not start, and no mock result will be substituted.
              <ul>{config.live.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            </div>
          )}
          <label>
            Run label
            <input name="label" value={f.label} onChange={(e) => set('label', e.target.value)} placeholder="Optional" />
          </label>
        </fieldset>
        {error && (
          <div className="banner error span2" role="alert">
            <strong>{error.message}</strong>
            {error.details.length > 0 && <ul>{error.details.map((d) => <li key={d}>{d}</li>)}</ul>}
          </div>
        )}
        <div className="actions span2">
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Starting…' : 'Start test execution'}</button>
        </div>
      </form>
    </section>
  );
}
