import { defineConfig } from '@playwright/test';

/**
 * Optional external smoke tests against the public SauceDemo practice site.
 * Not part of `npm test`, `npm run test:e2e` or CI. Run explicitly with:
 *   npm run test:smoke:external
 * One worker keeps the load on the shared public site low.
 */
export default defineConfig({
  testDir: './tests',
  testMatch: ['smoke.spec.ts', 'external/**/*.spec.ts'],
  outputDir: './test-results/smoke',
  workers: 1,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report/smoke' }],
    ['json', { outputFile: 'playwright-report/smoke-results.json' }],
  ],
  use: { browserName: 'chromium', testIdAttribute: 'data-test' },
});
