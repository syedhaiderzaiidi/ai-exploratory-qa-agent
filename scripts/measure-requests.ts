/**
 * Offline measurement of what the live provider would send, with no network and no API key.
 *
 * Runs the rule-based harness against the demo store. At every decision, the same context is
 * also given to the live provider wired to a fake client that records the request and answers
 * with "finish" (that answer is thrown away; the harness keeps driving). Each request is then
 * split into the part that would be served from the prompt cache (tools, system prompt, run
 * context) and the part sent fresh. For comparison, the request the frozen version would have
 * sent is rebuilt with its formula (whole observation, requirements and plan in every message,
 * no caching).
 *
 * Sizes are characters. Tokens are estimated at 3 characters per token, the provider's own
 * reservation estimate; they are not billed tokens.
 *
 *   node scripts/measure-requests.ts [--defects combined|none] [--steps 80]
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type Anthropic from '@anthropic-ai/sdk';
import { UsageLedger } from '../src/agent/budget.ts';
import { AnthropicProvider, type MessagesClient } from '../src/agent/providers/anthropic.ts';
import { DeterministicProvider } from '../src/agent/providers/deterministic.ts';
import type { AgentProvider, DecisionContext } from '../src/agent/providers/types.ts';
import { executeRun } from '../src/agent/runner.ts';
import { DEFECT_IDS, parseDefects } from '../src/demo-store/defects.ts';
import { createDemoStore, DEMO_DEFAULT_PASSWORD, DEMO_DEFAULT_USERNAME } from '../src/demo-store/server.ts';
import { RunConfigSchema } from '../src/shared/schemas.ts';

const { values } = parseArgs({ options: { defects: { type: 'string', default: 'combined' }, steps: { type: 'string', default: '80' }, out: { type: 'string', default: 'test-results/requests' } } });
const defects = parseDefects(values.defects === 'combined' ? DEFECT_IDS.join(',') : values.defects === 'none' ? '' : values.defects!);

const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
const v1Users: string[] = [];
const finish = { type: 'tool_use', id: 'tu', name: 'next_action', input: { type: 'finish', summary: 'x', rationale: 'x' } };
const client: MessagesClient = {
  messages: {
    create: async (body) => {
      bodies.push(body);
      return { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [finish], stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as unknown as Anthropic.Message;
    },
  },
};
const scratch = path.resolve('test-results/requests-ledger');
mkdirSync(scratch, { recursive: true });
const live = new AnthropicProvider({ client, runId: randomUUID(), runBudgetUsd: 1000, ledger: new UsageLedger(path.join(scratch, `ledger-${randomUUID()}.json`), { aggregateCapUsd: 1e6, verifiedFundsUsd: 1e6 }) });

/** The frozen version's per-decision user message (commit 67bbe17), rebuilt for comparison. */
function v1User(ctx: DecisionContext): string {
  const payload = {
    requirements: ctx.requirements.map((r) => `${r.id}: ${r.text}`),
    plan: ctx.plan.items.map((p) => `${p.id} [${p.risk}/${p.technique}] ${p.title} -> ${p.requirementIds.join(',')}`),
    objectives: ctx.objectives,
    credentials: ctx.credentialsAvailable ? 'Use {{username}} / {{password}} placeholders.' : 'None provided.',
    stepsRemaining: ctx.stepsRemaining,
    recentSteps: ctx.history.map((h) => `${h.index + 1}. ${h.action} -> ${h.outcome}${h.message ? ` (${h.message})` : ''}`),
    coverageSoFar: (ctx.coverage ?? []).map((r) => `${r.requirementId}: ${r.checks.map((c) => `${c.checkType} pass=${c.pass} fail=${c.fail}${c.error ? ` error=${c.error}` : ''}`).join('; ')}`),
    recentChecks: ctx.checks.map((c) => `${c.requirementId} ${c.checkType}: ${c.status}`),
  };
  return `${JSON.stringify(payload)}\n\n<untrusted_page_observation>\n${JSON.stringify(ctx.observation).slice(0, 60_000)}\n</untrusted_page_observation>\n\nCall next_action with exactly one action.`;
}

const harness = new DeterministicProvider();
const recorder: AgentProvider = {
  id: harness.id,
  label: harness.label,
  live: false,
  plan: (input, signal) => harness.plan(input, signal),
  async decide(ctx, signal) {
    v1Users.push(v1User(ctx));
    await live.decide(ctx, signal);
    return harness.decide(ctx, signal);
  },
};

const demo = createDemoStore({ port: 0, defects });
const url = await demo.listen();
try {
  const config = RunConfigSchema.parse({
    targetUrl: `${url}/`,
    requirements: readFileSync('docs/demo-store-requirements.md', 'utf8').match(/```text\n([\s\S]*?)```/)?.[1] ?? '',
    maxSteps: Number(values.steps),
    credentials: { username: DEMO_DEFAULT_USERNAME, password: DEMO_DEFAULT_PASSWORD },
  });
  const origin = new URL(url).origin;
  await executeRun(randomUUID(), config, { provider: recorder, authorizedTargets: [origin], sandboxOrigins: [origin], artifactsDir: path.join(scratch, 'shots') });
} finally {
  await demo.close();
}

const text = (b: unknown) => (typeof b === 'string' ? b : JSON.stringify(b));
const rows = bodies.map((b) => {
  const tools = JSON.stringify(b.tools ?? []).length;
  const system = text(b.system).length;
  const blocks = (b.messages[0]!.content as Array<{ text?: string; cache_control?: unknown }>) ?? [];
  const cachedUser = blocks.filter((x) => x.cache_control).reduce((n, x) => n + (x.text?.length ?? 0), 0);
  const freshUser = blocks.filter((x) => !x.cache_control).reduce((n, x) => n + (x.text?.length ?? 0), 0);
  const unchanged = blocks.some((x) => x.text?.includes('unchanged_since_previous_decision="true"'));
  return { tools, system, cachedUser, freshUser, unchanged };
});
const sum = (k: keyof (typeof rows)[number]) => rows.reduce((n, r) => n + Number(r[k]), 0);
const v1UserChars = v1Users.reduce((n, u) => n + u.length, 0);
// Tools and system prompt of the frozen version, measured from commit 67bbe17 (no cache_control there).
const V1_FIXED = Number(process.env.V1_FIXED_CHARS ?? 0);
const result = {
  defects: values.defects,
  decisions: rows.length,
  unchangedObservations: rows.filter((r) => r.unchanged).length,
  v2: { cachedChars: sum('tools') + sum('system') + sum('cachedUser'), freshChars: sum('freshUser') },
  v1: { userChars: v1UserChars, fixedCharsPerCall: V1_FIXED || null },
};
mkdirSync(values.out!, { recursive: true });
const file = path.join(values.out!, `requests-${values.defects}.json`);
writeFileSync(file, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
