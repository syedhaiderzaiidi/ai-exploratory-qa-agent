import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { EvidenceRef, HybridReport, RegressionCandidate, Review, TestResult } from '../../shared/hybrid.ts';
import type { RunStore } from '../store.ts';

/**
 * Persistence for hybrid executions: data/hybrid/<id>/. Original findings are
 * written once and never again; later decisions are appended beside them.
 */
export class HybridStore {
  readonly root: string;
  private readonly saveQueue = new Map<string, Promise<void>>();
  constructor(root: string) {
    this.root = root;
  }

  dir(id: string): string {
    if (!/^[a-z0-9-]{8,64}$/i.test(id)) throw new Error('Invalid execution id');
    return path.join(this.root, 'hybrid', id);
  }

  artifactsDir(id: string): string {
    return path.join(this.dir(id), 'screenshots');
  }

  save(report: HybridReport): Promise<void> {
    const prev = this.saveQueue.get(report.id) ?? Promise.resolve();
    const run = async () => {
      const dir = this.dir(report.id);
      await mkdir(dir, { recursive: true });
      const tmp = path.join(dir, `report.json.${process.pid}.${randomUUID()}.tmp`);
      await writeFile(tmp, JSON.stringify(report, null, 2), 'utf8');
      await rename(tmp, path.join(dir, 'report.json'));
    };
    const next = prev.then(run, run);
    const tail = next.finally(() => {
      if (this.saveQueue.get(report.id) === tail) this.saveQueue.delete(report.id);
    });
    this.saveQueue.set(report.id, tail);
    return next;
  }

  async load(id: string): Promise<HybridReport | null> {
    try {
      const parsed = JSON.parse(await readFile(path.join(this.dir(id), 'report.json'), 'utf8')) as HybridReport;
      return parsed.schemaVersion === 1 && Array.isArray(parsed.comparisons) ? parsed : null;
    } catch {
      return null;
    }
  }

  async list(): Promise<HybridReport[]> {
    let ids: string[] = [];
    try {
      ids = await readdir(path.join(this.root, 'hybrid'));
    } catch {
      return [];
    }
    const reports = await Promise.all(ids.map((id) => this.load(id).catch(() => null)));
    return reports.filter((r): r is HybridReport => !!r).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** An execution left "running" by a stopped server is over; say so. */
  async markInterrupted(): Promise<void> {
    for (const report of await this.list()) {
      if (report.status === 'running') await this.save({ ...report, status: 'failed', stopReason: 'Interrupted: the server stopped during this execution.' });
    }
  }

  /** Writes one source's original results. Fails rather than overwrite. Returns the hash. */
  async snapshot(id: string, side: 'ai' | 'deterministic', results: TestResult[]): Promise<string> {
    await mkdir(this.dir(id), { recursive: true });
    const body = JSON.stringify(results, null, 2);
    await writeFile(path.join(this.dir(id), `${side}-results.json`), body, { encoding: 'utf8', flag: 'wx' });
    return createHash('sha256').update(body).digest('hex');
  }

  async addReview(id: string, review: Review): Promise<void> {
    await mkdir(this.dir(id), { recursive: true });
    await appendFile(path.join(this.dir(id), 'reviews.jsonl'), `${JSON.stringify(review)}\n`, 'utf8');
  }

  async reviews(id: string): Promise<Review[]> {
    try {
      const raw = await readFile(path.join(this.dir(id), 'reviews.jsonl'), 'utf8');
      const out: Review[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          out.push(JSON.parse(trimmed) as Review);
        } catch {
          /* skip a single truncated/corrupt line without losing valid review history */
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  screenshotPath(id: string, file: string): string {
    if (!/^[\w-]+\.png$/.test(file)) throw new Error('Invalid screenshot name');
    return path.join(this.artifactsDir(id), file);
  }

  /** Base64 of an evidence screenshot from either kind of execution. */
  async image(ref: EvidenceRef, runs: RunStore): Promise<string | undefined> {
    try {
      const file = ref.store === 'runs' ? runs.screenshotPath(ref.executionId, ref.file) : this.screenshotPath(ref.executionId, ref.file);
      return (await readFile(file)).toString('base64');
    } catch {
      return undefined;
    }
  }
}

export async function sha256File(file: string): Promise<string | undefined> {
  try {
    return createHash('sha256').update(await readFile(file)).digest('hex');
  } catch {
    return undefined;
  }
}

const oneLine = (s: string) => s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

/**
 * Playwright source for an approved candidate. Everything that came from a page
 * or a model is emitted as a string literal or a single-line comment.
 */
export function regressionSource(c: RegressionCandidate, importBase: string): string {
  const requirement = c.requirementId === 'GENERIC' ? 'REQ-GEN-01: A shopper can add products to the cart.' : `${c.requirementId}: ${c.objective}`;
  const comment = (label: string, lines: string[]) => (lines.length ? [`  // ${label}:`, ...lines.map((l) => `  //   ${oneLine(l)}`)] : []);
  return [
    `// Regression test ${c.id}, generated after human approval. Runs without any AI and costs nothing.`,
    '// Run: npm run test:regression   (credentials come from TEST_USERNAME and TEST_PASSWORD)',
    "import { expect, test } from '@playwright/test';",
    `import { adapterById } from '${importBase}/agent/adapters/index.ts';`,
    `import { runCheck } from '${importBase}/agent/verify/engine.ts';`,
    '',
    '// oxlint-disable-next-line no-empty-pattern',
    `test(${JSON.stringify(`${c.requirementId}: ${oneLine(c.assertions[0] ?? c.expected)}`)}, async ({}, testInfo) => {`,
    ...comment('Preconditions', c.preconditions),
    ...comment('Steps', c.steps),
    ...comment('Expected', [c.expected]),
    `  const results = await runCheck(${JSON.stringify(c.checkId)}, {`,
    `    requirement: ${JSON.stringify(oneLine(requirement))},`,
    `    targetUrl: process.env.TARGET_URL ?? ${JSON.stringify(c.targetUrl)},`,
    '    username: process.env.TEST_USERNAME,',
    '    password: process.env.TEST_PASSWORD,',
    `    adapter: adapterById(${JSON.stringify(c.adapterId ?? '')}),`,
    '    artifactsDir: testInfo.outputDir,',
    '  });',
    "  expect(results.length, 'the check could not be carried out').toBeGreaterThan(0);",
    "  for (const r of results) expect(r.outcome, `${r.expected}. ${r.actual}`).toBe('pass');",
    '});',
    '',
  ].join('\n');
}

/** Writes the test file. Committing it, and so adding it to the suite, is left to a person. */
export async function writeRegressionTest(root: string, c: RegressionCandidate, srcDir: string): Promise<string> {
  if (!c.checkId) throw new Error('This candidate has no deterministic check; the test has to be written by hand.');
  if (!/^C-[a-f0-9]{8}$/.test(c.id)) throw new Error('Invalid candidate id');
  await mkdir(root, { recursive: true });
  const file = path.join(root, `${c.id}.spec.ts`);
  const importBase = path.relative(root, srcDir).split(path.sep).join('/');
  await writeFile(file, regressionSource(c, importBase.startsWith('.') ? importBase : `./${importBase}`), 'utf8');
  return file;
}
