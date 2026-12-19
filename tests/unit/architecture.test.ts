import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Guardrails that keep fixture internals away from the agent. */

const root = path.resolve(import.meta.dirname, '../..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

describe('architecture boundaries', () => {
  const agentAndServer = [...files(path.join(root, 'src/agent')), ...files(path.join(root, 'src/server')), ...files(path.join(root, 'web/src'))];

  it('agent, server and dashboard never import seeded-defect switches or evaluator ground truth', () => {
    for (const f of agentAndServer) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/demo-store\/defects|evaluator\//);
      expect(src, f).not.toMatch(/cart-total-drops-line|bulk-quantity-subtotal|search-case-sensitive|checkout-postal-optional/);
    }
  });

  it('the runtime agent has no shell or filesystem tool surface', () => {
    const agentRuntime = files(path.join(root, 'src/agent')).filter((f) => !f.endsWith('store.ts') && !f.endsWith('budget.ts') && !f.endsWith('versions.ts'));
    for (const f of agentRuntime) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/child_process|node:vm|\beval\(|new Function\(/);
      if (!f.endsWith('executor.ts')) expect(src, f).not.toMatch(/from 'node:fs/);
    }
  });

  it('benchmark integrity: no known benchmark application is named in the agent logic or prompts', () => {
    // budget.ts only records the history of the owner's spending cap; it holds no testing logic.
    const logic = files(path.join(root, 'src/agent')).filter((f) => !f.endsWith('budget.ts'));
    for (const f of [...logic, ...files(path.join(root, 'src/shared'))]) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/ponto/i);
    }
  });

  it('the quality engine and reports are pure: no answer keys, no I/O, no application names', () => {
    for (const f of [...files(path.join(root, 'src/quality')), ...files(path.join(root, 'src/reports'))]) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/from '[^']*(demo-store\/defects|evaluator\/|ground-truth)[^']*'/);
      expect(src, f).not.toMatch(/ponto|cart-total-drops-line|bulk-quantity-subtotal|search-case-sensitive|checkout-postal-optional/i);
      if (f.includes(`${path.sep}quality${path.sep}`)) expect(src, f).not.toMatch(/from 'node:(fs|http|net|child_process)/);
    }
  });

  it('the external SauceDemo smoke test is excluded from normal test runs', () => {
    const cfg = readFileSync(path.join(root, 'playwright.config.ts'), 'utf8');
    expect(cfg).toMatch(/testDir: '\.\/tests\/e2e'/);
  });
});
