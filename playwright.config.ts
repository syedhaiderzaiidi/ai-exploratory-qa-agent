import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests for the dashboard and the demo store. Fully offline:
 * the dashboard uses the deterministic provider and a loopback demo store.
 * Requires `npm run build` first (the server serves dist/web).
 * The external SauceDemo smoke test lives in playwright.smoke.config.ts.
 */
const PORT = 4400;
const DEMO_PORT = 4410;

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './test-results/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/e2e' }]],
  use: {
    browserName: 'chromium',
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node scripts/start.ts',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      DEMO_PORT: String(DEMO_PORT),
      DATA_DIR: 'test-results/e2e-data',
      AUTHORIZED_TARGETS: `http://127.0.0.1:${DEMO_PORT}`,
      SANDBOX_TARGETS: `http://127.0.0.1:${DEMO_PORT}`,
      DEMO_DEFECTS: 'cart-total-drops-line,checkout-accepts-invalid-email',
      LIVE_MODE_ENABLED: '0',
      ANTHROPIC_API_KEY: '',
    },
  },
});
