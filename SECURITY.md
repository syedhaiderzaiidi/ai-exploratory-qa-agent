# Security

## Reporting a vulnerability

Please report security issues privately through GitHub's **Report a vulnerability** button on this repository (Security → Advisories). Do not open a public issue. Include steps to reproduce and the impact you expect. You should receive an acknowledgement within seven days.

## Intended deployment

This is a local, single-user tool. The server binds to `127.0.0.1` and has no user authentication. Do not expose it on a network interface or behind a public proxy.

## Threat model

| Threat | Mitigation |
|---|---|
| The agent is steered to a site you did not authorize (prompt injection, redirects, pop-ups) | Origin allow-list enforced in the policy layer and in Playwright's request router; redirects checked hop by hop; pop-ups closed and recorded; WebSockets and service workers outside the allow-list blocked |
| The agent performs destructive actions | Closed action set; destructive-looking controls refused outside the local sandbox; form submission can be disabled per run |
| Page content manipulates the model | Page data is sent as labelled untrusted data; the model can only propose typed actions that are reviewed in code; verdicts come from deterministic oracles |
| Credential leakage | Placeholders replace credentials before page data reaches a provider; real values are substituted only in the executor; password fields are masked in screenshots; the redactor masks keys, tokens and sensitive query parameters in logs and reports |
| API key exposure | The key stays server-side; the dashboard never receives it; `.env` is git-ignored; `npm run scan:secrets` checks the tree before publication |
| Runaway spend | Live mode off by default; explicit opt-in, verified funds and a positive budget required; worst-case reservation before every request; persistent ledger; lifetime ceiling that you must set explicitly (`LIVE_AGGREGATE_CAP_USD`, default 0) |
| DNS rebinding and cross-site requests against the local API | `Host` allow-list (421), `Origin` check for writes (403), JSON-only bodies (415), 256 KB limit (413), strict CSP and security headers |
| Malicious content in exported reports | HTML exports escape all page-derived text; screenshots are embedded as data URIs |

## Out of scope

Running against production systems, multi-user deployments, and targets you do not own or have permission to test. Only test applications you are authorized to test.
