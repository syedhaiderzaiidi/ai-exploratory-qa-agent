import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RunReportSchema, type RunReport } from '../shared/schemas.ts';

/** Local JSON persistence: data/runs/<id>/report.json plus screenshots. */
export class RunStore {
  readonly root: string;
  private readonly saveQueue = new Map<string, Promise<void>>();
  constructor(root: string) {
    this.root = root;
  }

  runDir(id: string): string {
    if (!/^[a-z0-9-]{8,64}$/i.test(id)) throw new Error('Invalid run id');
    return path.join(this.root, 'runs', id);
  }

  artifactsDir(id: string): string {
    return path.join(this.runDir(id), 'screenshots');
  }

  save(report: RunReport): Promise<void> {
    const prev = this.saveQueue.get(report.id) ?? Promise.resolve();
    const run = async () => {
      const dir = this.runDir(report.id);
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

  async load(id: string): Promise<RunReport | null> {
    try {
      const raw = await readFile(path.join(this.runDir(id), 'report.json'), 'utf8');
      const parsed = RunReportSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async list(): Promise<RunReport[]> {
    let ids: string[] = [];
    try {
      ids = await readdir(path.join(this.root, 'runs'));
    } catch {
      return [];
    }
    const reports = await Promise.all(ids.map((id) => this.load(id).catch(() => null)));
    return reports.filter((r): r is RunReport => !!r).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** On startup, runs left "running" by a previous process are marked interrupted. */
  async markInterrupted(): Promise<number> {
    let n = 0;
    for (const r of await this.list()) {
      if (r.status === 'running' || r.status === 'queued') {
        r.status = 'interrupted';
        r.error = 'The server stopped while this run was in progress.';
        r.summary.stopReason = 'Interrupted by server restart';
        await this.save(r);
        n += 1;
      }
    }
    return n;
  }

  /** A person's decisions about this run's findings, appended beside the report and never inside it. */
  async addReview(id: string, review: Record<string, unknown>): Promise<void> {
    await mkdir(this.runDir(id), { recursive: true });
    await appendFile(path.join(this.runDir(id), 'reviews.jsonl'), `${JSON.stringify(review)}\n`, 'utf8');
  }

  async reviews<T = Record<string, unknown>>(id: string): Promise<T[]> {
    try {
      const raw = await readFile(path.join(this.runDir(id), 'reviews.jsonl'), 'utf8');
      const out: T[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          out.push(JSON.parse(trimmed) as T);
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
}
