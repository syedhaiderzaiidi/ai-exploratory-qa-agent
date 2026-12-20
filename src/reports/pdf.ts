import { chromium } from '@playwright/test';

export interface PdfOptions {
  executablePath?: string;
  headless?: boolean;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
let queue: Promise<unknown> = Promise.resolve();

/** Renders report HTML to a PDF with the browser that already runs the tests. Serialized and bounded by timeout; no network is used. */
export function htmlToPdf(html: string, opts: PdfOptions = {}): Promise<Buffer> {
  const run = async (): Promise<Buffer> => {
    const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const browser = await chromium.launch({ headless: opts.headless ?? true, executablePath: opts.executablePath, timeout });
    try {
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
      const page = await context.newPage();
      page.setDefaultTimeout(timeout);
      await page.setContent(html, { waitUntil: 'load', timeout });
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#586379"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      });
    } finally {
      await browser.close();
    }
  };
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}
