# Soul implementation audit — 2026-12-24

Scope: centralized KMS data, both calculation engines/APIs, equipment persistence,
stat scoring and planning, optional community reporting, and affected calculator UI.

## Verified source data

Fetched all **16 live KMS rank/amplification option responses** and compared them
without replacing the bundled configuration. All **85 option identities**, all
four amplified values per identity, and every ordered line probability matched.
Rank distributions, amplification success/failure increments, costs and pity
thresholds also matched the official disclosures. Published decimal strings are
preserved; in-memory normalization resolves disclosed rounding error only.

Sources checked:

- [KMS Soul probability disclosure](https://maplestory.nexon.com/Guide/OtherProbability/cube/Soulpotential)
- [Soul weapon guide](https://maplestory.nexon.com/Guide/N23GameInformation/Articles/416)
- [KMS 1.2.419 update](https://maplestory.nexon.com/News/Update/813)
- [November 22 Miracle Time event](https://maplestory.nexon.com/News/Event/1418)
  and its [probability table](https://lwi.nexon.com/maplestory/2026/1122_sundaymaple/261122_DFWIODJF12SKDJF.png)

The Miracle Time image confirms **3.0000%, 1.1751%, 0.6645%**, with one pity
increment per reroll. These are not obtained by doubling rounded normal rates.
Option-generation probabilities for the first amplification are not separately
published. No GMS Soul probabilities were assumed.

## Confirmed issues fixed

| Finding | Correction / regression |
| --- | --- |
| Tiny positive total targets could match zero stats because of an absolute `1e-9` tolerance. | Relative-only floating-point tolerance; `ATT% >= 1e-12` now requires an ATT% line. |
| All Sealed Genesis weapons were rejected, although the official restriction is conditional on the second liberation quest. | Both Sealed Genesis and Genesis require explicit quest confirmation. |
| Soul JSON imports accepted some extra line fields/null counters rejected by the API, while missing optional defaults and `soul: null` were rejected. | Normalize omitted defaults, accept absent/null Soul, reject extra fields and invalid explicit types. API no longer coerces numeric Magnificent flags or boolean bonuses. |
| Legacy Soul IED could exceed 100%, creating invalid multiplicative totals. | Frontend/backend validation and editor bounds enforce 0–100% IED. |
| Editing the first Magnificent bonus type discarded other recorded original bonuses. | Retain the other entries. Amplification still preserves original bonuses separately. |
| Community mean confidence intervals used subtraction of large squared costs, losing small variations. | Mongo `$stdDevSamp` supplies stable sample deviations; tests cover equal huge costs and a one-meso spread near `10^15`. |
| Missing community storage produced a misleading “Bug reporting” message. | Soul-specific unavailable message; theoretical calculations remain independent. |
| Planner accounting multiplied expected Ether quantities by per-attempt costs. It happened to be correct for KMS's one Ether, but doubled costs for a configurable two-Ether stage. | Price attempts and Ether consumption separately; two-material regression included. |
| A zero-prefix no-repeat model reported certainty immediately when the previous result was unknown. | Initialize its approximate tail with full survival and the exact mean. Default 1,024-step exact-prefix behavior is unchanged. |
| Existing Firefox assertions omitted the new Soul category and page headings. | Update fixtures while retaining existing calculator, persistence and navigation assertions. |

## Calculation checks

- Exhaustively checked every allowed amplification failure state against an
  independent survival-product formula, including the guaranteed next attempt.
- Checked tier-up mean costs, variance, budget boundaries and percentiles across
  ranks, normal/Miracle settings and pity boundaries. Multi-stage probabilities
  use finite convolutions; no Monte Carlo or cost binning is introduced.
- Existing tests enumerate multi-level cost distributions and check PMF/CDF
  agreement, pagination, minimum/maximum costs and quantile inversion.
- Confirmed ordered/unordered target unions, mixed targets, multiplicative IED,
  all-stat contributions and prime/non-prime identity preservation. Independent
  state recurrences verify no-repeat means, variance and exact-prefix CDFs.
- Equipment comparisons preserve recorded line identities during amplification,
  include all priced prerequisites, distinguish material/enhancement costs,
  count original Soul bonuses once, and retain class-specific offense handling.
  Star Force results remain unchanged by Soul state. Soul alternatives cannot
  be counted as consecutive upgrades for one weapon.
- JSON/localStorage and existing profiles round-trip. Existing category choices
  remain intact. Original calculator tests cover Potential, Flames, Star Force,
  native Star Force acceleration, laddering, transfers and API admission limits.
- Community checks cover server-derived probabilities, weighted expected rates,
  full-history-only averages, partial-history counts, pity validation, idempotent
  retries, conflicting/concurrent reports and per-process request limits.

Reference enhancement costs below start at zero failures, exclude Ether purchase
costs, and are rounded to six decimals of a billion mesos:

| Amplification target | Expected attempts | Mean B mesos | Median B | P95 B | Guaranteed maximum B |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 9.178244 | 4.589122 | 4 | 10 | 13 |
| 2 | 12.624290 | 12.624290 | 12 | 27 | 34 |
| 3 | 16.135231 | 28.236655 | 26.25 | 59.5 | 77 |
| 4 | 19.110570 | 52.554069 | 49.5 | 110 | 140.25 |

Normal tier-up references from zero pity:

| Transition | Mean B mesos | Median B | P95 / maximum B |
| --- | ---: | ---: | ---: |
| Rare → Epic | 1.043600 | .92 | 2.02 |
| Epic → Unique | 5.310938 | 4.72 | 10.28 |
| Unique → Legendary | 15.218262 | 13.585 | 29.38 |

## Performance

Reproduce with `python -m backend.benchmark_soul --repeats 5 --profile`.
Windows/Python 3.11 measurements on this workspace; timings are not production
capacity guarantees. The profile identified repeated tier-up distributions and
approximately 361,000 outcome/stat evaluations in a complete equipment plan.

| Workload | Before, repeat median | After, repeat median |
| --- | ---: | ---: |
| Amplification 0→4, distinct Ether prices | 68.45 ms | 68.32 ms |
| Rare→Legendary tier-up | 27.66 ms | 30.41 ms |
| Mixed unordered potential target | 39.87 ms | 46.10 ms |
| Complete equipment Soul bundles | 1,128.28 ms | 0.25 ms |

Standalone timing differences are small run-to-run variation, not claimed
speedups. The complete plan's cold timing was about 1,121 ms before and 1,056 ms
after. New Soul state/weights still require a cold calculation.

Changes: bounded 32-entry plan memoization; isolated returned copies; cache keys
exclude unrelated Star Force/flame settings; tier estimates reused across
amplification targets; direct single-factor quantile lookup; no retained unused
outcome-combination references; zero-weight plans avoid outcome enumeration.
The existing Cython kernel handles binned Star Force transitions, not Soul target
matching or finite-sum distributions. Reusing it would change semantics; no new
native dependency was justified by these measurements.

## Validation and readiness

- Backend: 252 affected tests passed, including existing calculators and native
  acceleration. Frontend: 264 unit regressions passed.
- Chrome: Soul Amplification/community retry flow, Soul Potential modes and
  equipment integration passed, including both themes and 390/1280px layouts.
- Firefox: existing calculator/navigation/persistence regression passed with
  updated Soul category/page fixtures.
- Frontend lint and production build passed; eight public pages prerendered.
- No merge, deployment, production database write or live game-client test.

KMS calculators are suitable for deployment with the documented model limits:
fixed-rank rolling excludes automatic rank-ups; tail percentiles/budget odds past
1,024 rerolls are explicitly marked approximations; unknown initial lines require
the labeled paid-rolling projection. Spare-copy Soul preparation remains blocked
with an explanation. No GMS, Safari or Edge-specific validation is claimed.

**Community reporting is conditional on a real MongoDB integration check.** The
local Docker executable exists but its daemon was unavailable, and no local
MongoDB server was supplied. Database tests therefore use mocks, not a live
server. Before enabling reporting, verify unique multikey indexes, atomic retry
behavior and aggregation on the deployment's MongoDB, plus resolved-client rate
limiting behind its proxy. Limits are per worker, not cluster-wide. Browser IDs
are not verified people; data remain self-reported, and confidence intervals are
labeled approximations subject to reporting bias and within-history dependence.
