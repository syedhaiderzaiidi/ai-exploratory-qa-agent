# External validation: SauceDemo

Recorded 2026-12-13 against <https://www.saucedemo.com/>, an independently developed practice shop published by Sauce Labs. It tests whether the agent adapts to an application its author did not write.

**Status:** compatibility work, scripted smoke tests, a no-AI agent run and two live Claude runs are complete.

## Permitted use

- `robots.txt` allows all paths. The [source repository](https://github.com/saucelabs/sample-app-web) is MIT-licensed; its README states no restriction on automated testing of the hosted site, but documents its own test suite against a local copy.
- The Sauce Labs legal page we tried returned HTTP 404, so this is "no stated prohibition found", not explicit permission.
- Testing was light functional checking with one browser at a time. No load, security or destructive testing. Only the account published on the site's login page (`standard_user`) was used.

## No ground truth

There is no independent defect list for this site, so **no precision, recall or detection-accuracy figure is reported or claimed**. Results are requirements exercised, checks run and findings with their evidence.

## Scripted smoke tests (no AI)

`npm run test:smoke:external`: 14 of 14 passed in 9.6 s, one worker. Each test attaches a screenshot and its expected and actual values to the Playwright report (`playwright-report/smoke`).

| Flow | Expected | Actual | Time |
|---|---|---|---|
| Valid login | Products page with products | 6 products at `/inventory.html` | 0.57 s |
| Invalid password | Error, stays on login | "Username and password do not match…" | 0.37 s |
| Product details | Same name and price as list | Match | 0.55 s |
| Sorting (4 orders) | List in the chosen order | Ordered correctly in all four | 0.47–0.53 s |
| Add and remove | One of two remains | 2, then 1 | 0.57 s |
| Cart persistence | Kept across navigation and reload | Kept | 0.75 s |
| Mandatory fields | Each missing field rejected | First name, last name, postal code each rejected | 0.73 s |
| Order totals and confirmation | Item total = sum; total = item total + tax; confirmation | 39.98 + 3.20 = 43.18; confirmed | 0.78 s |
| Logout | Protected page refused | "You can only access '/inventory.html' when you are logged in" | 1.5 s |

### Reproducible observations

| Observation | Expected | Actual | Steps | Assessment |
|---|---|---|---|---|
| Console error on load | No console errors | `Permissions policy violation: unload is not allowed in this document.` | Open the site with the console open | Real, low user impact. Seen both in plain Playwright and through the agent. |
| Deep link status | HTTP 200 for a page that renders | HTTP 404, page still renders | Log in, request `/inventory.html` directly | Probably a static-hosting fallback. Affects monitoring and crawlers more than users. |

## What worked without modification

- Target authorization: SauceDemo was already an opt-in origin (`ALLOW_SAUCEDEMO=1`).
- The request router, redirect guard, third-party blocking and destructive-action refusal.
- Credential placeholders, redaction and screenshot masking.
- Error-message detection (the site uses `role=alert`).
- Run loop, replay, classification, reports, budget ledger and dashboard.

## Compatibility gaps and changes

Found by running the engine's own observer against the live site.

| Gap | Effect before the change | Change | Where |
|---|---|---|---|
| Views re-render about 400 ms after the URL changes | The agent kept seeing the previous screen, including the login page after logging in | Wait for the DOM to be still | Adapter setting |
| Page titles are not `h1`–`h3` | No headings observed | Extra heading selector | Adapter |
| Cart and order summary are not `<table>`s | Money oracles returned "blocked" | Adapter exposes line items and totals as a table | Adapter |
| Repeated "Add to cart" / "Remove" buttons | Buttons indistinguishable; replay could press the wrong one | Item name appended to the button name | Adapter + executor |
| Image links with no text | Unnamed controls | Fallback naming attribute | Adapter |
| Sort order is a dropdown | `fill` cannot operate a `<select>`; options invisible | `fill` selects options; options are observed | Engine (generic) |
| Submit inputs named by their `name` attribute | Login button read as "login-button" | Named by visible value | Engine (generic) |
| Aborted image requests counted as failures | Would create false network findings | Cancellations ignored | Engine (generic) |
| No oracle for ordering or removal | Sorting and removal could not be judged | `list_order` and `text_absent` checks | Engine (generic) |
| Summary shows no per-line subtotal, and lists tax | Totals could not be checked | Price × quantity; total = items + tax | Engine (generic) |

The adapter ([`src/agent/adapters/saucedemo.ts`](src/agent/adapters/saucedemo.ts)) is five declarative settings (selectors and one timing value) plus its ID and origin. It contains no expected results, no steps and no defect knowledge, and applies only to that origin. The demo store runs without an adapter, and its 27-run harness benchmark was repeated after these changes with identical results (TP 42, FN 0, FP 0, 9/9 consistent).

## Agent run without AI (deterministic harness)

`node scripts/run-external.ts`, also run from the dashboard's *SauceDemo · external* preset.

| Measure | Result |
|---|---|
| Requirements exercised | 4 of 13 |
| Scenarios | 13 planned: 3 passed, 1 failed, 9 blocked |
| Confirmed / suspected defects | 1 / 0 (the console error above) |
| Reproduction | 1 of 1 |
| Actions / time | 60 / 49 s |
| Tokens / cost | 0 / $0 |
| Manual intervention | None during the run |

This is the expected limit of the rule-based harness: it derives steps from the wording and labels of the demo store. It marks what it cannot do as blocked and invents no results. Adapting to an unfamiliar application is the job of the model provider.

## Live AI evaluation

Two runs on 2026-12-13. Total for both: $3.51.

### First run: `standard_user`

 Claude Opus 5.5 at low effort, `standard_user`, the 13 requirements in [`docs/saucedemo-requirements.md`](docs/saucedemo-requirements.md) (business statements only), a $3.00 cap on the shared spend ledger. The model chose its own steps; it was given no defect list, expected results or test steps.

```bash
node scripts/run-external.ts --provider anthropic --steps 110 --budget 3
```

| Measure | Result |
|---|---|
| Requirements exercised | 13 of 13 |
| Scenarios | 13 attempted: 12 passed, 1 failed, 0 blocked |
| Confirmed / suspected defects | 1 / 0 (plus 1 observation: the deep-link HTTP 404) |
| Reproduction | 1 of 1, in a fresh session |
| Actions / refused or failed | 54 of 110 allowed / 0 |
| Time | 4 min 50 s |
| Model calls / tokens | 55 / 264,177 input, 23,150 output |
| Cost | $1.52 |
| Manual intervention | Spend approval only |

The one confirmed finding is the console error already listed above, which the scripted tests and the harness had also seen. **The model found no defect that they had not.** `standard_user` is the account meant to behave normally.

#### How strong the passes are

"Exercised" means at least one check ran against the requirement. It does not mean the check covered the whole statement. Reading each check against its requirement:

| Verdict | Requirements | Notes |
|---|---|---|
| Checked as stated (8) | AUTH-01, AUTH-02, AUTH-03, SORT-01, CART-01, CHK-01, CHK-02, CHK-03 | All four sort orders; all three missing checkout fields; $79.98 + tax = $86.38 |
| Failed (1) | UI-01 | Console error |
| Passed on partial evidence (4) | INV-01, INV-02, CART-02, RESP-01 | INV-01: one product name checked, not every name, price and button. INV-02: price of one product, not its name. CART-02: one of the carted items. RESP-01: products and login pages, not cart or checkout, although the plan named the cart |

The model's closing summary says all requirements other than UI-01 passed, without these qualifications. The engine does not judge whether a check is sufficient for a requirement, so a reviewer has to.

### Second run: `problem_user`

Same day, same model and requirements, account `problem_user` (also published on the login page, and meant to misbehave), $2.50 cap. The model was told nothing about the account.

| Measure | Result |
|---|---|
| Requirements exercised | 11 of 13 (CHK-02 and CHK-03 blocked: checkout cannot get past step one) |
| Scenarios | 13 attempted: 8 passed, 4 failed, 1 blocked |
| Confirmed / suspected defects | 4 / 7 (the 7 suspected are repeated notes about one of the 4) |
| Reproduction | 4 of 4, in a fresh session |
| Actions / refused or failed | 68 / 0 |
| Time | 6 min 50 s |
| Tokens / cost | 326,188 input, 34,127 output / $1.99 |

Each confirmed finding was then checked with a separate Playwright script that uses no engine code:

| Confirmed by the agent | Seen by the script |
|---|---|
| Sorting: 3 of 4 orders wrong | The list never changes order |
| Product details do not match the list | All six products open a different item or "ITEM NOT FOUND" |
| Valid checkout data rejected | Typing in Last Name overwrites First Name; "Last Name is required" |
| Console error | Same as for `standard_user` |

**What the agent missed.** The same script saw faults that the run did not report:

- "Add to cart" does nothing for three of the six products. INV-01 passed because the agent only checked that the button text was visible.
- "Remove" on the products page does nothing. CART-01 passed because the agent removed an item from the cart page, where it works.
- All six product images are the same placeholder. No check can judge images.

This list is what one script happened to probe, not ground truth, so no recall figure is derived from it.

**Report defect found by this run.** The written reproduction steps listed only actions from the failing check's own scenario, so some omitted a needed click (the product details finding read "open the site, observe"). The replay itself always used every action, so the "reproduced" verdicts stand. The steps now include all earlier actions, with a regression test; the two recorded reports predate the fix.

### Closing the gaps: control sweep

The three misses showed that a model decides what gets exercised, and a narrow check can pass. A **control sweep** now runs after exploration, without a model, wherever an adapter identifies items: it clicks every product's add control, then its remove control, and compares the product pictures. The rules are generic (a control must change something; different products should not share one picture) and contain no SauceDemo expectations.

The recorded decisions of both live runs were replayed against the site with no model call (`node scripts/reverify.ts <runId>`, $0):

| Run replayed | Sweep findings |
|---|---|
| `problem_user` | Add to cart does nothing (confirmed), Remove does nothing on the product list (confirmed), all products share one picture (suspected: no requirement covers pictures) |
| `standard_user` | None |

**This is not new independent evidence.** The sweep was designed after the misses were known, so finding them again shows the gap is closed, not that the agent would have found them unaided. It covers add and remove controls and shared images only; a wrong but distinct picture would still pass.

## Defect report format

Every finding names the test account by a safe alias and role (never a password), lists preconditions, and gives numbered plain-language steps from a fresh browser. Where a shorter path through the run replays to the same failure, the report uses it; "These exact steps were replayed" is shown only when that is true. Confirmed findings carry before-and-after screenshots of the last interactions. The same content appears in the dashboard and in the Markdown, HTML and JSON exports.

On the replayed runs, confirmed findings have 5 to 12 steps (the checkout defect previously took 36).

Verifying shorter paths and capturing screenshots costs browser time, not API money: the demo-store harness runs with defects now take about 11 to 48 s instead of 5 to 7 s. Its scores are unchanged (27 runs, TP 42, FN 0, FP 0, 9/9 consistent); the recorded benchmark files were not rewritten.

## Comparison with the demo store

| | Demo store | SauceDemo |
|---|---|---|
| Author | This project | Sauce Labs |
| Ground truth | 7 seeded defects, hidden from the agent | None |
| Adapter needed | No | Yes (5 settings) plus generic engine additions |
| Harness requirement coverage | 100% | 30.8% (4 of 13) |
| Live model | 6 of 7 defects, 0 false positives ([details](BENCHMARK-RESULTS.md)) | `standard_user`: 13/13 exercised, 1 confirmed. `problem_user`: 11/13, 4 confirmed. Accuracy not measurable |
| Live actions / time / cost (no seeded defects) | 63–70 / 250–317 s / $1.57–1.78 (clean store) | 54 / 290 s / $1.52 (`standard_user`) |

The live demo-store numbers were measured before the two new check types and the dropdown instruction were added to the model's prompt, so they describe the earlier prompt.

## Hybrid verification (added later)

Independent Playwright checks, built from the same requirements and run with no AI, were compared with the two original live runs ($0 extra). On `problem_user` they reported the dead Add to cart, the dead Remove and the identical pictures that the AI had missed; on `standard_user` they raised nothing beyond the console error the AI had also found. These checks were written after those defects were known, so they show the framework closes the gap, not that it would have found unknown defects. No live AI reinvestigation was run. Figures: [HYBRID-VERIFICATION.md](HYBRID-VERIFICATION.md).

## Limitations

- One external application, two public accounts, one live run each, one browser (Chromium). Run-to-run variation is unmeasured.
- Model notes are now merged into one suspected finding per requirement. The recorded runs predate this, so the second shows 7 suspected findings; two different faults noted under one requirement would share a finding.
- A requirement can pass on a narrow check (see "How strong the passes are").
- The console-error check is cumulative over the run, so it does not say which page raised the error.
- The adapter was written by inspecting the site, so onboarding a new application takes engineering time.
- Oracles still cannot judge images, layout, styling or wording quality. A wrong product image, for example, would go unnoticed.
- The observation is capped (60 controls, 1,500 characters of text). Larger pages would be truncated.
- A third-party site can change at any time, so these results can stop being reproducible. CI therefore tests the adapter against an offline fixture ([`tests/support/spa-shop.ts`](tests/support/spa-shop.ts)), not the live site.

## Reusability and enterprise adoption

A conventional server-rendered app with semantic HTML should need no adapter. A client-rendered app will likely need a short profile like this one. Verdicts are limited to the 13 check types, so a new business domain may need new oracles.

For enterprise use it would still need: authentication and roles on the dashboard, database storage and concurrent workers, SSO and secret-manager integration for test accounts, environment-specific allow-lists with approval, CI and issue-tracker integration, accessibility and visual oracles, data-handling review before page content is sent to a model provider, and accuracy measurement on several applications with independently established defects.
