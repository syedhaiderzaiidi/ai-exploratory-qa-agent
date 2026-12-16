import type { AgentAction, RunReport, TestPlan } from '../../shared/schemas.ts';
import { MalformedResponseError, type AgentProvider, type DecisionContext, type ProviderResult } from './types.ts';

const FREE = { inputTokens: 0, outputTokens: 0, reservedUsd: 0, actualUsd: 0 };

/** Plays back the decisions of a saved run. Elements are found again by role and name. */
export class RecordedProvider implements AgentProvider {
  readonly id = 'deterministic' as const;
  readonly label: string;
  readonly live = false;
  readonly model = undefined;
  private next = 0;
  private readonly source: RunReport;

  constructor(source: RunReport) {
    this.source = source;
    this.label = `Recorded decisions of ${source.provider.label} (replayed, no AI)`;
  }

  async plan(): Promise<ProviderResult<TestPlan>> {
    if (!this.source.plan) throw new MalformedResponseError('The saved run has no test plan.');
    return { value: this.source.plan, usage: { ...FREE } };
  }

  async decide(ctx: DecisionContext): Promise<ProviderResult<AgentAction>> {
    const step = this.source.steps[this.next++];
    if (!step) return { value: { type: 'finish', summary: 'End of the recorded run.', rationale: 'replay' }, usage: { ...FREE } };
    let action = step.action;
    if ((action.type === 'click' || action.type === 'fill') && step.target) {
      const t = step.target;
      const found = ctx.observation.elements.find((e) => e.role === t.role && e.name === t.name);
      action = { ...action, ref: found?.ref ?? 'e999999' };
    }
    return { value: action, usage: { ...FREE } };
  }
}
