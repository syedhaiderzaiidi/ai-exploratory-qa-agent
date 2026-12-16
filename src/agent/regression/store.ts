import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Files of one regression execution. Everything here stays on this machine. */
export class RegressionStore {
  readonly dir: string;
  readonly shotsDir: string;

  constructor(dataDir: string, executionId: string) {
    this.dir = path.resolve(dataDir, 'regression', executionId);
    this.shotsDir = path.join(this.dir, 'screenshots');
    mkdirSync(this.shotsDir, { recursive: true });
  }

  log(event: string, detail: unknown) {
    appendFileSync(path.join(this.dir, 'log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), event, detail })}\n`, 'utf8');
  }

  screenshot(name: string, image: Buffer): string {
    const file = `${name.replace(/[^a-z0-9-]/gi, '-').slice(0, 60)}.png`;
    writeFileSync(path.join(this.shotsDir, file), image);
    return file;
  }

  /** Every screenshot as a data URI, for the self-contained HTML report. */
  images(): Record<string, string> {
    const files = readdirSync(this.shotsDir).filter((f) => f.endsWith('.png'));
    return Object.fromEntries(files.map((f) => [f, `data:image/png;base64,${readFileSync(path.join(this.shotsDir, f)).toString('base64')}`]));
  }

  /** Written whole and renamed, so an interrupted run never leaves half a file. */
  write(relative: string, content: string) {
    const file = path.join(this.dir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, content, 'utf8');
    renameSync(`${file}.tmp`, file);
  }
}
