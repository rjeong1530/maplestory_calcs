# Soul Amplification calculator and optional community reports

The public `/calculators/soul-amplification` route uses existing Workshop controls,
system light/dark themes and the keyboard-accessible probability chart. It is
lazy-loaded, linked in the calculator navigation, and included in prerendering,
metadata and the generated sitemap.

The calculator reads `/api/soul-amplification-rules` and calls the existing estimate
endpoint with `include_budget_distribution: true`. The engine returns 161 exact
CDF evaluations at evenly spaced integer budgets, including the full cost range;
the displayed steps are sampled visualization, not a binned probability engine.
The separate budget result evaluates the user's precise budget. Input edits cancel
stale requests and clear their results. Ether prices are per-item mesos and default
to zero valuation. The UI caps Ether prices at 1T and budgets at JS safe integers
to preserve integer precision. No community data enters this calculation.

## Optional MongoDB feature

Uses the existing `MONGODB_URI` and `MONGODB_DATABASE` settings and connection pool.
No additional service or secret is required. Without MongoDB, rules and calculations
still work; reporting/statistics return an availability error. Runtime credentials
need collection/index creation plus read/write rights for `soul_amplification_runs`.
The first access creates an index on region/ruleset and a unique multikey index on
`attempts.request_id`.

- `POST /api/soul-amplification-attempts`: UUID contributor, run and request IDs;
  region, ruleset version, target level, failures before the attempt, actual outcome,
  and per-Ether price. Success probability, pity guarantee, enhancement cost and
  total cost are derived by the server, never accepted from the client.
- `GET /api/soul-amplification-community`: anonymous aggregates for the current KMS
  amplification ruleset only; cached for up to 30 seconds. No raw-report or ID
  listing endpoint exists.
- `/api/soul-amplification-rules` identifies the explicit centralized
  `amplification_ruleset_version`. Bump this version whenever amplification mechanics
  change; restart workers after a configuration update. Previous cohorts remain
  stored, excluded from the current-ruleset aggregate.

One Mongo document holds an upgrade's ordered history, bounded by its pity length.
A history may start partway through a stage, but subsequent failure counts must be
contiguous and the history closes on success. New first-attempt inserts and later
conditional appends are atomic. Request UUIDs prevent duplicates across histories;
identical retries return success, conflicting reuse returns 409. Concurrent requests
cannot advance the same failure state twice. Guaranteed failures, overfilled pity,
unknown rulesets and unverified regions are rejected. At most 60 reporting requests
per client IP per minute are admitted per worker, reusing the existing limiter.

Participation starts only when the user opts in and explicitly submits an actual
attempt. A browser-local anonymous UUID identifies contributors. Pending request
IDs/payloads are persisted **before** transmission and retained on failure/reload;
retry sends the same report. Successful failure reports advance the local history;
success closes it. A user may explicitly abandon a local pending/unfinished history.
No calculator usage event is written to the community collection. Existing site
usage analytics, if any, are independent of this feature.

## Statistics and interpretation

The page displays anonymous-browser contributor counts, recorded attempts, completed
upgrades, successes/failures, rates, per-pity sample sizes, completed-history averages
and comparisons to theoretical attempts/enhancement cost.

Expected aggregate success is `sum(recorded per-attempt probability) / sample size`,
not the stage's base rate. Pity guarantees contribute 1. Completed-upgrade averages
include only contiguous histories starting at zero failures and ending in success.
Partial histories still contribute to attempt/rate statistics. In-progress and
partial counts are shown separately. Total costs include the user-recorded Ether
prices; enhancement-only costs offer a consistent theoretical comparison.

Observed rates show Wilson 95% intervals; overall mixed-pity intervals are descriptive
approximations, not an exact homogeneous-binomial inference. Mean attempts/costs show
normal-approximation 95% intervals based on sample variance, only with at least two
complete histories. Small samples, voluntary participation, missing/false reports,
price selection and completion censoring can bias all comparisons. Theoretical
results remain independent. These are explicitly labeled **self-reported** data.

Anonymous IDs count browser identities, not verified people. Basic rate limits and
idempotency do not prevent determined Sybil/fabricated reporting; limits are per
process, not distributed. No account names or raw IP addresses are stored in this
collection. A report's timestamps, UUIDs and actual-attempt fields are persisted.

## Verification

- Backend tests use an in-memory storage double and mocked Mongo failures/aggregates
  to exercise atomic query conditions, duplicate retries, conflicts, privacy,
  sequences, weighted expected rates, intervals, unavailable storage and limits.
- Frontend unit tests validate contracts/persistence. `npm run test:soul-browser`
  runs isolated Chrome with mock reporting, a lost-response/reload retry, chart
  keyboard controls, desktop/mobile widths and both themes. It never writes to MongoDB.
- Run `npm test`, `npm run lint`, `npm run build` in `frontend`.
- Run `python -m unittest backend.tests.test_soul_community backend.tests.test_bug_reports backend.tests.test_soul_amplification_api`.

Live Mongo deployment/index permissions and live cross-worker behavior have not been
verified. No production database records were created and nothing was deployed.
