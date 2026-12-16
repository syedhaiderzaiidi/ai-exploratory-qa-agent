import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentAction, Observation, ObservedElement, RunConfig, TestPlan } from '../../src/shared/schemas.ts';
import { RunConfigSchema } from '../../src/shared/schemas.ts';
import { ZERO_USAGE, type AgentProvider, type DecisionContext, type ProviderResult } from '../../src/agent/providers/types.ts';
import { DEMO_DEFAULT_PASSWORD, DEMO_DEFAULT_USERNAME } from '../../src/demo-store/server.ts';

/** Test data management: one place for fixture values and builders. */

export const DEMO_CREDENTIALS = { username: DEMO_DEFAULT_USERNAME, password: DEMO_DEFAULT_PASSWORD };

export function demoRequirements(): string {
  const doc = readFileSync(new URL('../../docs/demo-store-requirements.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  return /```text\n([\s\S]*?)```/.exec(doc)![1]!.trim();
}

export function tempDir(prefix = 'qa-agent-test-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function runConfig(targetUrl: string, overrides: Partial<RunConfig> = {}): RunConfig {
  return RunConfigSchema.parse({
    targetUrl,
    requirements: demoRequirements(),
    credentials: DEMO_CREDENTIALS,
    maxSteps: 120,
    ...overrides,
  });
}

export function el(ref: string, role: string, name: string, extra: Partial<ObservedElement> = {}): ObservedElement {
  return { ref, tag: role === 'link' ? 'a' : role === 'button' ? 'button' : 'input', role, name, ...extra };
}

export function observation(partial: Partial<Observation> = {}): Observation {
  return {
    url: 'http://127.0.0.1:4310/catalog',
    title: 'Page',
    headings: [],
    alerts: [],
    statusMessages: [],
    textExcerpt: '',
    elements: [],
    tables: [],
    listItems: [],
    viewport: { width: 1280, height: 800 },
    horizontalOverflowPx: 0,
    newConsoleErrors: [],
    newNetworkFailures: [],
    ...partial,
  };
}

/** A provider that replays a fixed list of actions (mock AI responses). */
export class ScriptedProvider implements AgentProvider {
  readonly id = 'deterministic' as const;
  readonly label = 'Scripted test provider';
  readonly live: boolean;
  readonly model = undefined;
  private i = 0;
  readonly seen: DecisionContext[] = [];
  private readonly script: Array<AgentAction | ((ctx: DecisionContext) => AgentAction | Promise<AgentAction>)>;
  private readonly usage: typeof ZERO_USAGE;

  constructor(script: Array<AgentAction | ((ctx: DecisionContext) => AgentAction | Promise<AgentAction>)>, opts: { live?: boolean; usage?: typeof ZERO_USAGE } = {}) {
    this.script = script;
    this.live = opts.live ?? false;
    this.usage = opts.usage ?? ZERO_USAGE;
  }

  async plan(): Promise<ProviderResult<TestPlan>> {
    return {
      value: { items: [{ id: 'S01', title: 'Scripted', requirementIds: ['REQ-AUTH-01'], technique: 'positive', risk: 'high', rationale: 'test' }] },
      usage: { ...this.usage },
    };
  }

  async decide(ctx: DecisionContext): Promise<ProviderResult<AgentAction>> {
    this.seen.push(ctx);
    const next = this.script[this.i++] ?? { type: 'finish', summary: 'done', rationale: 'end of script' };
    const action = typeof next === 'function' ? await next(ctx) : next;
    return { value: action, usage: { ...this.usage } };
  }
}

export const finishAction: AgentAction = { type: 'finish', summary: 'done', rationale: 'done' };
