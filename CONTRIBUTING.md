# Contributing

Thanks for your interest. Issues and pull requests are welcome. Maintainer: Syed Haider Zaidi. By contributing you agree your work is released under the repository's MIT license.

Only test applications you own or are authorised to test, and never commit credentials, run data, spending ledgers, screenshots of private applications, or third-party benchmark material (answer keys, source code).

## Setup

```bash
npm ci
npx playwright install chromium
npm run build
npm test
```

Node 24 or later is required; Node 26 runs the TypeScript sources directly. The code uses only erasable TypeScript syntax (no enums, namespaces or constructor parameter properties) so that Node can strip types without a build step.

## Before opening a pull request

```bash
npm run lint
npm run typecheck
npm test
npm run build && npm run test:e2e
npm run bench -- --quick --repeats 1
npm run scan:secrets
```

## Guidelines

- **No paid calls in tests.** Use `ScriptedProvider` or the fake `MessagesClient`. Live runs belong in the manual `live-eval` workflow.
- **Keep verdicts deterministic.** New checks go in `src/agent/validator.ts` with expected and actual text, plus unit tests for pass, fail and error.
- **Keep the evaluator separate.** Code in `src/agent`, `src/server` and `web` must not import `src/evaluator` or `src/demo-store/defects.ts`; the architecture test enforces this.
- **New seeded defects** need an entry in `src/demo-store/defects.ts`, an implementation in the store, a ground-truth entry, and a benchmark run. Do not describe the defect in requirements text or anywhere the agent can read.
- **Do not weaken containment.** Changes to `policy.ts`, `executor.ts` routing or `redact.ts` need tests for the refusal path.
- Report real results only. If something was not run, say so.

## Commit messages

Short imperative summary (`fix: …`, `feat: …`, `test: …`, `docs: …`), with detail in the body when useful.
