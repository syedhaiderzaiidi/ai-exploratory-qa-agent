/**
 * CLI: run the agent once against a fresh in-process demo store.
 *
 *   node scripts/run-agent.ts --steps 90 [--defects all|id,id] [--out data]
 *
 * Defect switches are passed to the store only, never to the agent.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createDemoStore, DEMO_DEFAULT_PASSWORD, DEMO_DEFAULT_USERNAME } from '../src/demo-store/server.ts';
import { parseDefects } from '../src/demo-store/defects.ts';
import { executeRun } from '../src/agent/runner.ts';
import { DeterministicProvider } from '../src/agent/providers/deterministic.ts';
import { RunStore } from '../src/agent/store.ts';
import { RunConfigSchema } from '../src/shared/schemas.ts';
import { toMarkdown } from '../src/agent/reporting.ts';

const { values } = parseArgs({
  options: {
    steps: { type: 'string', default: '20' },
    defects: { type: 'string', default: '' },
    out: { type: 'string', default: 'data' },
    headed: { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
  },
});

const requirementsDoc = readFileSync(new URL('../docs/demo-store-requirements.md', import.meta.url), 'utf8');
const requirements = /```text\n([\s\S]*?)```/.exec(requirementsDoc)?.[1] ?? requirementsDoc;

const store = createDemoStore({ port: 0, defects: parseDefects(values.defects) });
const url = await store.listen();
const runs = new RunStore(values.out!);
const id = randomUUID();
const config = RunConfigSchema.parse({
  targetUrl: `${url}/`,
  requirements,
  credentials: { username: DEMO_DEFAULT_USERNAME, password: DEMO_DEFAULT_PASSWORD },
  maxSteps: Number(values.steps),
  provider: 'deterministic',
  label: 'CLI run',
});
const origin = new URL(url).origin;
try {
  const report = await executeRun(id, config, {
    provider: new DeterministicProvider(),
    authorizedTargets: [origin],
    sandboxOrigins: [origin],
    artifactsDir: runs.artifactsDir(id),
    headless: !values.headed,
    onEvent: values.quiet ? undefined : (e) => console.log(`[${e.type}] ${e.message}`),
  });
  await runs.save(report);
  console.log(toMarkdown(report).split('## Findings')[0]);
  console.log(`Findings: ${report.findings.map((f) => `${f.classification}:${f.requirementId ?? '-'}`).join(', ') || 'none'}`);
  console.log(`Saved ${runs.runDir(id)}`);
} finally {
  await store.close();
}
