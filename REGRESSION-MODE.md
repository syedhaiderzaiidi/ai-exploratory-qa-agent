# Guided regression mode (2.1)

Runs a written test suite, case by case, in a browser **you** sign in to. It is separate from exploratory mode, which is unchanged.

## Flow

1. A visible Chromium window opens. You sign in by hand and go to the starting page. The agent reads and records nothing during this time, and never asks for a username or password.
2. You press Enter. The safety guard switches on and the starting page is reloaded once. The terminal lists what the guard refused.
3. You type `START`. Nothing is spent before this.
4. Each case runs in the same browser, starting from the starting page.
5. If the session expires, the run pauses, you sign in again, and the current case restarts.
6. When the run ends, the browser stays open until you press Enter.

## Commands

```powershell
npm run regression -- --config private/regression.json --suite path/to/suite.md --dry-run
```

```powershell
npm run regression -- --config private/regression.json --suite path/to/suite.md --preflight
```

```powershell
npm run regression -- --config private/regression.json --suite path/to/suite.md
```

`--dry-run` launches nothing. `--preflight` signs in and checks the guard without calling a model. `--only TC-001,TC-002` runs part of a suite; try a few cases before a full run.

The target origin must be in `AUTHORIZED_TARGETS`, and live mode must be configured as for exploratory runs (`.env`).

## Suite format

```markdown
## TC-001 — Title
Category: ...
Preconditions: ...
Steps: ...
Expected result: ...
```

Text before the first case is passed to the model as the suite's ground rules.

## Configuration

Start from [docs/regression.example.json](docs/regression.example.json). Keep your real file in `private/` (git-ignored).

| Key | Default | Meaning |
|---|---|---|
| `targetUrl` | required | Where the browser opens |
| `resourceOrigins` | `[]` | API, sign-in refresh and asset hosts the page needs |
| `readOnly` | `true` | No writes at all, whatever the allowlists say |
| `allowRequests` | `[]` | Reads that use POST etc. `graphqlQueriesOnly` refuses mutations |
| `allowWrites`, `allowActions` | `[]` | Writes and write-like buttons for one named case; need `readOnly: false` |
| `ignoreRequests` | `[]` | Telemetry: blocked without affecting results |
| `privacy` | emails, phones, amounts hidden | Also `terms`, `patterns`, `columns`, `selectors` |
| `rowSelector`, `optionSelector` | tables and ARIA roles | For applications that mark records or choices differently |
| `resetBetweenCases` | `true` | Reload the starting page before each case |
| `maxStepsPerCase` | `25` | Model actions per case |
| `budgetUsd` | `0` | Limit for this execution (must be set) |
| `maxCostPerCaseUsd` | `1` | Limit per case |
| `maxMinutes` | `120` | Time limit |

## How a result is decided

The model chooses actions and **checks**; local code runs each check against the real page. A check that fails is read a second time.

- **Pass**: at least one check passed, none failed, and the model declared that the checks cover the whole expected result.
- **Fail**: a check failed.
- **Blocked**: a precondition could not be met, the guard refused something the case needed, or the run was stopped.
- **Inconclusive**: everything else, including subjective expectations.

The model can still choose a check that does not measure what a case means. Review each Pass and Fail against its screenshots.

## Stops

The run stops at the first HTTP 429, a 403 on a page or data request, or a page that asks you to prove you are human. Remaining cases are recorded as Blocked and not executed. A 401 or a sign-in page pauses for you.

## Budget

Every request reserves its worst-case cost in `data/usage-ledger.json` before it is sent. There is no default allowance: live mode stays blocked until you set `LIVE_AGGREGATE_CAP_USD` (lifetime ceiling) and `LIVE_VERIFIED_FUNDS_USD` yourself. Both are totals that include what is already spent, and earlier spending always counts against them. Check the real balance in the Anthropic Console.

## Output

`data/regression/<id>/`: `results.json` (with metrics and token use), `summary.md`, `report.md`, `report.html` (screenshots embedded), `defects/`, `screenshots/`, `log.jsonl`. There is no Excel export.

**These files hold unmasked application data.** Keep them private.

## Limitations

- Not yet run with a live model: tests use a scripted stand-in and a mock application.
- Names of people and companies are not detected. List them in `privacy.terms`, or hide their columns. Test-case text is sent as written.
- A GET request that changes data cannot be recognised (sign-out addresses are refused).
- Controls are guarded by their names; the request guard is the stronger protection.
- WebSockets and service workers are not usable in a guarded session.
- Tabs or windows opened by a control are closed.
- Only rows present in the page are read; virtualised or paged lists show part of the data.
- Some sign-in providers refuse automated browsers. The agent does not work around that.
- A 401 from an application that silently refreshes its token still pauses the run.
