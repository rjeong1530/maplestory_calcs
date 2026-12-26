# Equipment Soul integration

Soul progression is an optional `soul` object on equipment. Version-1 equipment
JSON and existing localStorage profiles remain compatible; absent Soul data means
unamplified, with no assumed Magnificent Soul or potential bonuses. Existing
saved upgrade-category selections are preserved. New settings include Soul.

The frontend reads the same `backend/data/soul_kms.json` used by the backend.
Only explicitly selected KMS rules are supported; no GMS Soul rates are inferred.
Eligibility requires a permanent level-200+ primary weapon and a Magnificent Soul.
Both Sealed Genesis and Genesis require explicit confirmation of the second
liberation quest. See [configuration sources](SOUL_CONFIGURATION.md).

## Persistence and stats

```json
{
  "region": "KMS",
  "magnificent": true,
  "amplification": 3,
  "rank": "legendary",
  "lines": [
    {"option_id": "legendary:ATT_PCT", "source_rank": "legendary"},
    {"option_id": "unique:ATT_PCT", "source_rank": "unique"},
    {"option_id": "unique:ALL_STATS_PCT", "source_rank": "unique"}
  ],
  "amplification_pity": 12,
  "tier_up_pity": 0,
  "ether_prices": {"4": 123000000},
  "miracle_time": false,
  "genesis_liberated": false,
  "magnificent_stats": [{"effect": "ATT_PCT", "value": 3}]
}
```

Three lines are ordered; an empty array means unrecorded, not a zero-stat roll.
Partial UI selections are not saved. Imports validate each line against its
position-specific pool and source rank. Displayed amounts are always resolved
from identity and amplification, never saved as Soul Potential line values.
Levels 1–4 preserve selected identities. Selecting unamplified level 0 removes
the potential configuration; changing rank clears lines for re-entry.

`equipment_soul_stats` returns combined Soul bonuses, expanding all-stat once
and combining IED multiplicatively. The original Magnificent bonus is a separate
source counted once; it does not scale as a Soul Potential line. Main/secondary
stats, class offense and existing weights are reused. Additional IED, damage,
critical rate and utility weights are configurable and default to zero. Scores
remain weighted equipment points, not a full character damage simulation.

Setup saves retain explicit Soul/Transcendence edits while preserving unrelated
stats edited in the stats tab. Soul data is independent of Star Force and remains
unchanged during standard destruction recovery and Destiny Transcendence changes.

## Planner mechanics and limitations

The existing equipment-plan API accepts `soul` per weapon, optional `soul_weights`,
and the `soul` category. It returns Soul rankings and `soul_stats`. Services can
also be called directly through `equipment_soul.py` without HTTP.
Complete Soul candidate plans use a bounded 32-entry cache, keyed only by Soul
state, weapon eligibility and scoring weights. Returned plans are isolated copies.
Tier-up estimates are reused across amplification targets within each plan.

- Amplification-only candidates preserve exact recorded lines and evaluate their
  new values. Costs and matching Ether quantities use `SoulAmplificationEngine`,
  including current pity and all prerequisite levels. Ether price 0 excludes its
  purchase cost; material and enhancement costs remain separate.
- Tier-up bundles use `estimate_soul_tier_up`, current pity, Miracle Time and all
  intermediate ranks. Changed ranks do not retain old potential lines.
- Rolling stops at a weighted score strictly above the current score (or retained
  amplified score). It enumerates `SoulPotentialEngine` outcomes and reuses
  `NoRepeatHittingTime` for exact mean spending under its stated fixed-rank model.
  All-stat and multiplicative IED are included in the stopping score.
- Initial lines after first amplification and rank changes are unknown. No
  undisclosed initial-generation distribution or free qualifying result is
  assumed. These bundles include a paid rolling phase using the existing
  unconditioned-first-roll model. This is an explicitly labeled projection, not
  an exact prediction conditioned on unknown generated lines.
- Automatic rank-ups during rolling are not modeled by the existing fixed-rank
  engine. Tier-up and rolling phases are separate. An actual intervening rank-up
  requires recalculation.
- The planner compares complete bundles against existing upgrades using total
  gain per meso. Bundles for the same weapon are alternatives; after one Soul
  bundle is selected, further Soul actions require actual outcomes. This avoids
  treating a conditional mean score as a fabricated set of retained identities.
- Spare-copy Soul acquisition/preparation is not modeled. Soul-bearing weapons
  block laddering swaps with an explanatory note; ordinary Star Force recovery
  remains available when laddering is disabled. Other equipment is unaffected.
- Comparisons retain existing Star Force/flame/potential regional assumptions.
  Selecting KMS Soul does not silently switch those other calculation rules.

## Verification

Regression coverage includes JSON/localStorage, legacy profiles, retained
identities and values, eligibility, pity boundaries, original bonuses, all-stat,
IED, engine parity, multi-stage Ether/cost accounting, tier-up conditions,
exclusive recommendations and unchanged Star Force estimates. The isolated
Chrome test exercises real setup saving and backend planning, reloads, both
themes, and desktop/mobile widths:

```text
python -m unittest backend.tests.test_equipment_soul
node --test frontend/scripts/equipment-soul-browser.test.mjs
```

No live KMS client or production deployment was used for validation.
