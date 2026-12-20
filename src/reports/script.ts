import type { DefectRecord } from '../quality/records.ts';

/**
 * A way to repeat a defect. Where a deterministic check can already fail on it,
 * the script is a Playwright test that runs that check: no model, no cost, no
 * credentials in the file (they come from the environment). Where only written
 * steps exist, the script is those steps as a numbered procedure, and says so.
 */

export interface ReproductionScript {
  kind: 'automated' | 'manual';
  language: 'typescript' | 'text';
  /** Where to save it, for an automated script. */
  suggestedFile: string | null;
  script: string;
  note: string;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const q = (s: string) => JSON.stringify(s);

export function reproductionScript(r: DefectRecord, requirementText?: (id: string) => string | undefined): ReproductionScript {
  if (r.checkId) {
    const text = (r.requirementId && requirementText?.(r.requirementId)) || r.title;
    const requirement = r.requirementId ? `${r.requirementId}: ${oneLine(text)}` : oneLine(text);
    const comment = (label: string, lines: string[]) => (lines.length ? [`  // ${label}:`, ...lines.map((l) => `  //   ${oneLine(l)}`)] : []);
    const script = [
      `// Reproduction of ${r.id}: ${oneLine(r.title)}`,
      '// Runs a deterministic check with no AI, so it costs nothing.',
      '// Save as tests/regression/<name>.spec.ts, then: npm run test:regression',
      '// Set TARGET_URL, TEST_USERNAME and TEST_PASSWORD for the application under test.',
      "import { expect, test } from '@playwright/test';",
      ...(r.adapterId ? ["import { adapterById } from '../../src/agent/adapters/index.ts';"] : []),
      "import { runCheck } from '../../src/agent/verify/engine.ts';",
      '',
      '// oxlint-disable-next-line no-empty-pattern',
      `test(${q(`${r.id}: ${oneLine(r.title)}`)}, async ({}, testInfo) => {`,
      ...comment('Preconditions', r.preconditions),
      ...comment('Steps', r.steps),
      ...comment('Expected', [r.expected]),
      `  const results = await runCheck(${q(r.checkId)}, {`,
      `    requirement: ${q(requirement)},`,
      `    targetUrl: process.env.TARGET_URL ?? ${q(r.environment.url)},`,
      '    username: process.env.TEST_USERNAME,',
      '    password: process.env.TEST_PASSWORD,',
      ...(r.adapterId ? [`    adapter: adapterById(${q(r.adapterId)}),`] : []),
      '    artifactsDir: testInfo.outputDir,',
      '  });',
      "  expect(results.length, 'the check could not be carried out').toBeGreaterThan(0);",
      '  // While the defect exists this test fails: that is the reproduction.',
      "  for (const r of results) expect(r.outcome, `${r.expected}. ${r.actual}`).toBe('pass');",
      '});',
      '',
    ].join('\n');
    return {
      kind: 'automated',
      language: 'typescript',
      suggestedFile: `tests/regression/${r.id}.spec.ts`,
      script,
      note: 'The test fails while the defect is present and passes once it is fixed. It runs the same deterministic check that verified this defect.',
    };
  }

  const lines = [
    `Reproduction of ${r.id}: ${oneLine(r.title)}`,
    `Application: ${r.environment.url}${r.environment.browser ? `  Browser: ${r.environment.browser}` : ''}${r.environment.viewport ? `  Viewport: ${r.environment.viewport}` : ''}`,
    `Test account: ${r.account ? `${r.account.alias}${r.account.role ? ` (${r.account.role})` : ''}` : 'Not recorded'}  (credentials are never part of a report)`,
    '',
    ...(r.preconditions.length ? ['Preconditions:', ...r.preconditions.map((p) => `  - ${oneLine(p)}`), ''] : []),
    'Steps:',
    ...(r.steps.length ? r.steps.map((s, i) => `  ${i + 1}. ${oneLine(s)}`) : ['  Not recorded.']),
    '',
    `Expected: ${oneLine(r.expected) || 'Not recorded'}`,
    `Actual:   ${oneLine(r.actual) || 'Not recorded'}`,
  ];
  return {
    kind: 'manual',
    language: 'text',
    suggestedFile: null,
    script: lines.join('\n'),
    note: 'No deterministic check exists for this defect, so these are the steps the agent recorded, written to be followed by hand. Promote it to a regression test after review if it should be automated.',
  };
}
