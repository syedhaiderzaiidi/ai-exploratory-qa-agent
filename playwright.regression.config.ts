import { defineConfig } from '@playwright/test';

/**
 * Regression tests promoted from hybrid verification after human approval.
 * No model is used, so running them costs nothing. Set TARGET_URL,
 * TEST_USERNAME and TEST_PASSWORD for the application under test.
 */
export default defineConfig({
  testDir: 'tests/regression',
  timeout: 120_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results/regression',
});
