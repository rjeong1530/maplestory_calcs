# Soul Potential backend

The standalone `backend.calc.soul_potential` module consumes the centralized KMS
configuration described in [SOUL_CONFIGURATION.md](SOUL_CONFIGURATION.md). It does
not use normal/Bonus Potential option tables, GMS scaling, equipment levels, or
normal-potential restriction caps. Planner persistence is unchanged. The standalone
frontend is available at `/calculators/soul-potential`.

## Direct services

```python
from backend.calc.soul_potential import (
    SoulPotentialEngine, estimate_soul_tier_up, resolve_soul_lines,
)

tier = estimate_soul_tier_up(
    'rare', 'legendary', region='KMS', pity_count=50,
    miracle_time=True, budget=20_000_000_000,
)
engine = SoulPotentialEngine('legendary', 4, region='KMS')
roll = engine.estimate(
    {'minimum_totals': {'ATT_PCT': 8, 'BOSS_DAMAGE_PCT': 8}},
    current_lines=['legendary:STR', 'unique:STR', 'unique:STR'],
    budget=10_000_000_000,
)
scaled = resolve_soul_lines(
    ['legendary:ATT_PCT', 'unique:ATT_PCT', 'unique:ALL_STATS_PCT'],
    4, region='KMS',
)
```

`estimate_soul_potential(rank, amplification_level, target, *, region,
current_lines=None, budget=None)` is the equivalent single-call rolling service.
`engine.outcomes()` yields ordered identity-preserving combinations and proposal
probabilities for upgrade optimizers. `resolve_soul_lines` changes values without
changing IDs, including options that happen to share the same visible value.

Both modes return `rerolls` and `costs` summaries with `mean`, `variance`,
`standard_deviation`, `median`, `p75`, `p90`, `p95`, `p99`. Tier-up also includes
minimum/maximum. Costs are remaining meso expenses; previous rolls are sunk.
Budgets are inclusive, nonnegative integer mesos, at most 10^30. Probabilities
are fractions, not percentages. Unverified regions, including GMS, are rejected.

## Tier-up

Each rank uses its configured cost and normal/Miracle Time rate. The current
rank's accumulated failure count is conditioned on; subsequent ranks start at
zero. After the configured number of failures, the **next paid roll** guarantees
promotion. Miracle Time changes the probability, not pity thresholds or costs.
The published event rates are used directly, including 1.1751% and 0.6645%.

Bounded geometric PMFs are combined using the existing Soul `SumDistribution`
helper. Means, variances, discrete percentiles and budget CDFs are analytical,
without simulation, truncation or cost bins (floating-point rounding remains).
Each stage reports both event and normal probabilities. Already at the target
returns zero cost and 100% success; a nonzero pity count is invalid in that state.

## Rolling targets and probability model

`target` accepts these fields, with totals and line constraints combined by AND:

- `minimum_totals`: mapping of effect to threshold. Supported effects are ATT%,
  MATT% (`MAGIC_ATT_PCT` or `MATT_PCT`), STR/DEX/INT/LUK%, ALL_STATS%, boss damage,
  damage, IED, HP/MP%, and critical rate using the centralized effect names.
  `MAIN_STAT_PCT` requires `main_stat` of STR, DEX, INT or LUK. All Stats% contributes
  to those four stats. Flat stats never count as percentages. IED combines as
  `100 * (1 - product(1 - line_IED / 100))`, not addition.
- `lines`: up to three predicates, each with `option_id`, `effect`, `minimum`,
  and/or `prime`. Option IDs allow every configured type, including flat stats and
  recovery options. Effect predicates accept matching All Stats contributions;
  use `option_id` for an exact identity. A null predicate is a wildcard.
- `order`: `ordered` (default) matches predicates to their specified positions;
  shorter lists constrain the first positions. `unordered` assigns predicates to
  distinct positions, counting each successful combination once even when multiple
  assignments match. Example: two ATT% predicates require two distinct ATT lines.

Option probabilities already contain prime/non-prime selection; they are **not**
multiplied by rank probabilities again. Configuration strings retain published
precision. At calculation time each full line pool is normalized by its sum, as
in the existing Potential calculator, to reconcile Nexon's rounded disclosures.
The response retains each `published_probability_percent` alongside the normalized
`probability`, `option_id`, `source_rank`, `prime`, `effect`, and amplified amount.
Thus the enumeration is exact for the normalized disclosed model, not a claim to
know unpublished internal precision. No extra line caps are assumed.

Rolling is explicitly a **fixed-rank** calculation. Automatic tier-ups during
non-Legendary rolling are not simulated or combined with target acquisition; use
the tier-up service separately. This condition appears as `model.rank_behavior`.
Amplification 0 has no new Soul Potential and is rejected.

## Consecutive identical result prevention

The model rejects a proposal equal to the previous ordered triple of **option
identities**, then redraws without an extra paid reroll. This identity-based
interpretation is an assumption: the official disclosure does not specify whether
equal displayed values from different source ranks are treated as identical.

If `current_lines` is supplied, it must contain three valid ordered IDs. A target
already satisfied returns zero cost. Otherwise its exact next-roll probability
is `q / (1 - p_current)`, where `q` is target proposal mass. Without current lines,
the first paid roll is unconditioned; subsequent rolls reject their predecessor.

For a failing identity `i`, the transition probability to a different identity
`j` is `p_j / (1 - p_i)`. Equal-probability failing identities can be grouped
without losing state information. This gives exact means and second moments:
`E_i = 1 - p_i + S`, with
`S = (sum_failure(p_i) - sum_failure(p_i^2)) / q`. The second-moment equations are
solved similarly. They include identical-result prevention for the entire horizon.

CDFs are propagated exactly through 1,024 paid rolls. For larger counts, a
geometric tail is matched to the exact remaining conditional mean and survival
mass at that boundary. **Long-tail percentiles and budget probabilities are
approximations**, with no claimed numerical error bound. The response exposes
`exact_cdf_through_rerolls`, `approximate_percentiles`,
`budget_probability_approximate`, and `approximation_used`. Means and variances
remain exact for the stated model even when its tail outputs are approximate.

Impossible targets return `reachable: false`, zero success probability and null
cost/reroll estimates rather than JSON Infinity. Missing budget returns a null
budget probability. A guaranteed fresh roll still costs one reroll.

## HTTP interface

- `GET /api/soul-potential-options?region=KMS`: rank metadata, supported effects,
  normalized line pools, and stable option IDs with all amplification values.
  Probability pools are amplification-independent, as checked by the importer.
- `POST /api/soul-potential-tier-up`: `region`, `current_rank`, `target_rank`,
  optional `pity_count` (0), `miracle_time` (false), `budget`.
- `POST /api/soul-potential-roll`: `region`, `rank`, `amplification_level`, `target`,
  optional `current_lines`, `budget`.

Ranks are lowercase `rare`, `epic`, `unique`, `legendary`. Both endpoints use the
existing calculation admission/body limits, reject extra fields, and return 422
for invalid states. The service functions are usable without internal HTTP calls.

Rolling responses include `example_lines`: ordered IDs of a highest-probability
matching outcome, or null for impossible targets. The browser does not generate
outcomes or evaluate target probabilities.

## Standalone calculator page

`/calculators/soul-potential` reuses the Potential target row, Workshop controls,
loading components and calculation-request hook. Navigation, metadata and prerendering
include this route. Both modes call the existing backend services exclusively.

Tier-up exposes ranks, pity, Miracle Time, budgets, expected rolls/costs, percentiles
and guaranteed maximum cost. Rolling combines ordered/unordered exact identities
with minimum stat totals and optional known current lines. All Stats and IED retain
backend semantics. Results label approximations and explain fixed-rank rolling.

Prime/non-prime labels distinguish equal-valued identities. Amplification changes
preserve selected IDs and read new values from the backend catalog. Rank/order
changes clear unavailable IDs. The preview shows every amplification level, using
selected exact targets before calculation and a backend matching example afterwards.
Examples are possibilities, not promised outcomes.

Input changes cancel and clear requests, including when reverting to previous inputs.
Hidden-mode fields are disabled to avoid blocking native form validation. Options
and calculations offer retry actions. Both themes and mobile layouts are supported;
the preview table scrolls horizontally on narrow screens.

`npm run test:soul-potential-browser` runs isolated Chrome with real backend service
outputs behind a local test transport. It covers both modes, failure/retry behavior,
identity scaling, mixed targets, previews, canceled responses, hidden-field validation,
desktop/mobile widths and both themes. No production or community services are used.

## Reuse and verification

The existing geometric-percentile algorithm now lives in `calc.probability` and
remains available through the normal Potential module's original public name.
The Soul amplification sum-distribution helper is reused for tier-up. The only
existing native kernel is specialized for binned Starforce state transitions;
it cannot accelerate these calculations without importing unrelated mechanics.
No new Cython dependency is needed for the small three-line outcome space.

Run `python -m unittest backend.tests.test_soul_potential backend.tests.test_soul_potential_api backend.tests.test_potential backend.tests.test_api`.
Tests cover every rank/amplification line pool, rational/geometric references,
multi-tier costs and pity resets, exact line unions, All Stats, IED, identity
scaling, explicit no-repeat transition matrices, tail metadata, API validation,
and direct-service parity. Verification is against bundled disclosures and
analytical models, not a live KMS client.
