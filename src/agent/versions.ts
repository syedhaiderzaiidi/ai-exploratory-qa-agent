import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function appVersion(): string {
  return (require('../../package.json') as { version: string }).version;
}

export function playwrightVersion(): string {
  return (require('@playwright/test/package.json') as { version: string }).version;
}
