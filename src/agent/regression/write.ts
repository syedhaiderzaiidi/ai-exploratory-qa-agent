import { defectMarkdown, defects, metrics, reportHtml, reportMarkdown, summaryMarkdown } from './report.ts';
import type { RegressionReport } from './runner.ts';
import type { RegressionStore } from './store.ts';

/** Write every output of a run. Called after each case, so a crash still leaves results. */
export function writeReports(store: RegressionStore, report: RegressionReport) {
  store.write('results.json', JSON.stringify({ ...report, metrics: metrics(report), defects: defects(report) }, null, 2));
  store.write('summary.md', summaryMarkdown(report));
  store.write('report.md', reportMarkdown(report));
  store.write('report.html', reportHtml(report, store.images()));
  for (const d of defects(report)) store.write(`defects/${d.id}.md`, defectMarkdown(d));
}
