# V2.2 baseline and validation record

Windows 10, Node v26.15.0, Playwright 1.66 (Chromium). All runs offline: no API key, no paid call.

## Baseline (V2.1 at 734fe42, before any V2.2 change)

| Check | Result |
|---|---|
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run test:unit` | 17 files, 230 tests passed |
| `npm run test:api` | 2 files, 17 tests passed |
| `npm run test:integration` | 8 files, 61 tests passed (about 1,003 s) |
| `npm run test:e2e` (Playwright) | 20 passed (2.4 min). Measured afterwards in a clean checkout of 734fe42; it was not run before development began |

## After V2.2 (`v2.2/development`)

| Check | Result |
|---|---|
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run test:unit` | 26 files, 363 tests passed |
| `npm run test:api` | 4 files, 33 tests passed (includes a real PDF export) |
| `npm run test:integration` | 8 files, 61 tests passed (about 997 s) |
| `npm run build` | passes |
| `npm run test:e2e` | 37 passed (2.7 min): the 20 V2.1 tests, rewritten where the V2.1 dashboard labels changed, plus new dashboard tests |
| `npm run scan:secrets` | 18 findings, the same 18 as before V2.2 (the owner's name in public documents; no new finding) |

### What the new tests cover

Severity weights and partial credit; gate thresholds and their boundaries; missing ground truth (live metrics have no recall field; ratios are *Unavailable*, not zero); incorrect passes, including a check that also failed elsewhere; unique and duplicate findings; lifecycle transitions and review timing; discovery attribution; report completeness (every field, *Not recorded*, AI confidence never shown as proof); redaction across HTML, Markdown, JSON, PDF and CSV; CSV formula injection; report HTML escaping; historical data compatibility (V2.1 runs and hybrids read unchanged); the dashboard's filters, defect review and exports; empty and error states; phone and tablet widths for every new view (no sideways scrolling); axe checks on every view; the offline replay script (no key, no network, no provider import); and architecture guardrails for `src/quality` and `src/reports`.

### Known gaps in validation

- The PDF layout was checked through its source HTML and by a test that confirms a real PDF is produced; a page-by-page look at the PDF itself was not possible here (no PDF rasteriser).
- Screenshots were taken from stored real data in Chromium only; other browsers were not tried.
- Two live Ponto executions were made and scored (see BENCHMARK-RESULTS.md); both were judged by one evaluator against a key that was already known. No SauceDemo execution was made for V2.2.

## Screenshots

`docs/v2.2/screenshots/after-*.png` show the V2.2 dashboard and exported reports on stored runs of the bundled demo store (a Claude benchmark run with its offline-replay evaluation attached), at desktop, tablet and phone widths; long pages are cropped to their first screens. They contain no third-party application. `scripts/capture-v22-screenshots.ts` regenerates them from a running dashboard; it reads only and starts no execution.
