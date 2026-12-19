import { chromium } from '@playwright/test';

export interface PdfOptions {
  executablePath?: string;
  headless?: boolean;
}

/** Renders report HTML to a PDF with the browser that already runs the tests. No network is used: the HTML is self-contained. */
export async function htmlToPdf(html: string, opts: PdfOptions = {}): Promise<Buffer> {
  const browser = await chromium.launch({ headless: opts.headless ?? true, executablePath: opts.executablePath });
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    return await page.pdf({ format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' }, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#586379"><span class="pageNumber"></span> / <span class="totalPages"></span></div>' });
  } finally {
    await browser.close();
  }
}
