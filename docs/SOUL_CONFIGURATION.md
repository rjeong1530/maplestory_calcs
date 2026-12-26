# KMS Soul configuration

`backend/data/soul_kms.json` is the centralized offline configuration. Use
`load_soul_config('KMS')` from `backend.calc.soul_configuration`; loading validates
the data and returns an isolated copy. Unknown regions, including GMS, fail explicitly.
Additional verified regional files can be registered in `REGIONAL_CONFIGS` without
changing consumers. The amplification engine below consumes this configuration;
equipment integration is described in [EQUIPMENT_SOUL.md](EQUIPMENT_SOUL.md).

## Sources (verified 2026-12-22)

- [Soul probability disclosure](https://maplestory.nexon.com/Guide/OtherProbability/cube/Soulpotential):
  tier-up/pity, line rank distributions, and all 16 rank/amplification searches.
  Its public `GetSoulPotentialProbList` endpoint accepts `nGrade=1..4`, `nLevel=1..4`.
- [Soul guide](https://maplestory.nexon.com/Guide/N23GameInformation/Articles/416) and
  [KMS 1.2.419 update](https://maplestory.nexon.com/News/Update/813): amplification,
  failure bonuses, materials, mesos and reroll costs. The guide's amplification UI
  explicitly shows one Ether consumed; each step uses its matching Ether level.
- [2026-11-22 Miracle Time](https://maplestory.nexon.com/News/Event/1418), including
  its linked probability-table image: Soul tier-ups **3.0000%, 1.1751%, 0.6645%**.
  These are transcribed directly, not calculated by doubling rounded base rates.

## Representation and boundaries

- Amplification 0 means unamplified: no new Soul Potential, no roll distribution,
  and `null` option values. Levels 1–4 activate the new three-line system.
  Legacy boss-soul bonuses are separate and are not invented as level-0 lines.
- Amplification entries are keyed by **target** level. Failure bonuses are additive
  percentage points. `pity_failures` is the accumulated failure threshold; the next
  attempt is guaranteed. Do not derive pity from the rounded gauge percentages.
  A success resets the amplification failure counter. Legendary has no next tier
  and uses zero tier-up rates with a `null` pity threshold.
- Option identity is `source_rank:effect`, independent of numerical value. For
  example, Normal and Rare SPEED options remain distinct even when both give +1.
  A line is prime when its option's source rank equals the potential's rank.
  There are 85 identities (11 Normal, 22 Rare, 14 Epic, 19 Unique, 19 Legendary).
- Option values contain amounts, original Korean labels and, for recovery options,
  a separate attack-trigger percentage. All four amplification values were fetched;
  recovery amounts do not scale with amplification. Individual line probabilities
  are unconditional, already including rank selection. **Do not multiply them by
  rank probabilities again.** All four amplification levels disclose the same
  probabilities; the importer verifies this before storing them once per rank/line.
- Probabilities are percentage decimal **strings**, retaining all published digits
  and trailing zeroes. Nexon explicitly rounds its disclosures; no hidden weights
  or greater internal precision are available. Rare/Unique secondary rank totals
  are 100.00002%. Validation allows only the summed half-last-place rounding bounds
  and checks each option-rank subtotal. It does not normalize published values.
- Nexon rejects rerolls identical to the existing three-line result. These are
  disclosed line tables, not an implementation of that conditional reroll process.
  Initial Rare rank is shown in the guide UI; initial option generation probabilities
  are not separately disclosed. No initial-roll model is supplied.
- Verification is against official publications, not a live KMS client. Ether counts
  for later steps follow the matching-material rule; the provided screenshot directly
  demonstrates the count for step 1 only. GMS mechanics remain unverified.

## Refresh and validation

Run `python -m backend.scripts.fetch_soul_data` to refresh option tables. It validates
all responses before replacing the JSON and rejects changed ordering, missing options,
or amplification-dependent probabilities. Mechanics, Miracle Time rates and source
notes require manual source review. For saved HTML, pass `--source-dir DIRECTORY`.

Run `python -m unittest backend.tests.test_soul_configuration -v` for offline tests.
The validator checks level/rank coverage, economics, option identities, complete values,
three-line coverage, probability totals and agreement with rank distributions.

## Amplification service and API

For tier-up and option rolling, see [SOUL_POTENTIAL_ENGINE.md](SOUL_POTENTIAL_ENGINE.md).

`backend.calc.soul_amplification` exposes `stage_attempt_distribution`,
`SoulAmplificationEngine`, and `estimate_soul_amplification`. Equipment upgrade
calculations can call these directly without HTTP or FastAPI dependencies:

```python
from backend.calc.soul_amplification import SoulAmplificationEngine

engine = SoulAmplificationEngine(
    0, 4, region='KMS', failed_attempts=12,
    ether_prices={1: 100_000_000, 2: 200_000_000, 3: 300_000_000, 4: 400_000_000},
)
result = engine.estimate(budget=150_000_000_000, attempt_limit=90)
chance = engine.probability_within_budget(150_000_000_000)
for mesos, probability in engine.distributions['total_cost'].items():
    pass  # Lazy, sorted, complete PMF; identical costs are combined.
```

- `failed_attempts` conditions the first unfinished stage only; later stages begin
  at zero failures. At the configured pity count, one additional paid attempt and
  one Ether are still required. Previous expenses/materials are sunk and excluded.
- Ether prices are nonnegative integer mesos, keyed by target level (1–4). Missing
  prices default to zero valuation; material quantities are still reported. Response
  `ether_prices` makes those assumptions explicit. Prices are capped at 10^15 each.
- Equal current/target levels return a deterministic zero-attempt, zero-cost outcome;
  prior failures must then be zero. Decreasing targets and overfilled pity are invalid.
- Results separate `enhancement_cost`, `material_cost`, `total_cost`, and `attempts`.
  Each has mean, median, standard deviation, minimum, maximum, P75/P90/P95/P99.
  Quantiles are the smallest integer value whose inclusive CDF reaches the requested
  probability. Total-cost statistics retain the correlation between enhancement and
  material expenses on the same attempts.
- `current_success_probability` describes the next attempt (null if already done).
  Each stage and the overall attempt distribution include a cumulative probability.
  Budget success uses total remaining cost, including Ether purchases, with equality
  included. `attempt_limit` similarly counts additional attempts over all stages.
- Calculations enumerate the finite probability model analytically, without Monte
  Carlo, cost bins, or discarded tails. Probability arithmetic uses IEEE double
  precision (ordinary rounding error remains); meso support uses exact integers.
  Means/standard deviations are floats. Full-range support is 4–155 attempts.
  Two partial convolutions provide cost CDFs and quantiles without materializing
  up to 1,983,696 combinations. The full PMF uses a sorted merge iterator.

Both POST endpoints use existing request-body/admission limits and return 422 for
invalid input. `region` is required and currently only accepts `KMS`.

`POST /api/soul-amplification-estimate`:

```json
{
  "region": "KMS", "current_level": 0, "target_level": 4,
  "failed_attempts": 12,
  "ether_prices": {"1": 100000000, "2": 200000000, "3": 300000000, "4": 400000000},
  "budget": 150000000000, "attempt_limit": 90
}
```

Returns all summaries, per-stage PMFs, the complete overall attempt PMF, expected
Ether consumption per level, and optional budget/attempt-limit probabilities.
Omitted `budget` or `attempt_limit` returns null for its corresponding probability.

`POST /api/soul-amplification-distribution` takes the same calculation settings
(without budget/attempt_limit), plus `metric` (default `total_cost`), `limit`
(default 500, maximum 1000), and optional `after_value`. Metrics are `attempts`,
`enhancement_cost`, `material_cost`, `total_cost`. Returns `rows` with `value`,
`probability`, `cumulative_probability`, and `next_after_value`. Pass that cursor
with unchanged settings for the next page; null means complete. Cumulative values
cover the entire distribution, not just the page. This pagination does not sample
or truncate the underlying distribution. Large integer costs may exceed JavaScript's
safe-integer range; clients must preserve integer precision when handling cursors.

Tests: `python -m unittest backend.tests.test_soul_amplification backend.tests.test_soul_amplification_api backend.tests.test_soul_configuration`.
