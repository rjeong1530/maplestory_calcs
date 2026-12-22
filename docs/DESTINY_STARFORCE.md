# Destiny Weapon second Transcendence

Implemented on 2026-12-18. No deployment or storage-version migration is required
to review this change. Publishing the feature requires both frontend and backend.

## Configuration and compatibility

- First Transcendence is fixed at 22 stars and produces no Starforce upgrade actions.
- Second Transcendence is level 250, starts at 22, accepts recorded stars 12–25,
  and cannot target above 25. The calculator exposes the same state selection as
  Equipment Setup and Stats & upgrades. Changing state resets current/target stars
  to the state's defaults while retaining potential, flames, scrolling, modes,
  safeguards, replacement overrides, and stored laddering settings. First-state
  laddering settings are retained but inactive.
- New second-state configurations default to 10,000,000,000 mesos per replacement.
  Existing explicit replacement costs, including zero in an older saved profile,
  are preserved. The existing replacement-cost control permits overrides.
- Version-1 JSON adds optional `destiny_transcendence` (1 or 2) and
  `scrolling_weapon_offense` (nonnegative integer, default zero). The localStorage
  key and format version are unchanged. Old Destiny records without a state
  restore as first Transcendence; historical 0–30-star inputs/limits are accepted
  for compatibility and normalized to the fixed 22-star state/cap. They never
  silently opt into second Transcendence. Explicit new states receive strict
  range validation.
- OCR explicitly reading `Max 25` on a Destiny weapon identifies second
  Transcendence, including at 22 stars. A state-only change is shown in Review
  Changes and can be applied even when stars, flames and potentials are unchanged.
  A 22-star reading without that maximum preserves its Transcendence state.
  Existing first-state fixtures sometimes print the generic `Max 30` heading;
  that does not unlock enhancements. A valid 12–21 or 23–25 count is sufficient
  evidence for second Transcendence, because first Transcendence is fixed at 22.
  Such a proposal still goes through Review Changes and Save. Manual numeric
  corrections use the same validation. A 22-star rescan without Max 25 preserves an explicitly
  configured second-state item. Counts outside 12–25 are rejected.

## Stat calculations

The existing weapon metadata supplies canonical base offense for the selected
class and weapon kind; individual Destiny weapons do not have separate formulas.
Through 15 stars the existing cumulative weapon-stat function now uses integer
division: `gain = current_eligible_attack // 50 + 1`, recursively from zero.
Eligible offense starts at base plus the configured scrolling offense, then adds
previous Starforce gains. Heroic uses zero scrolling. Flames, potentials, souls,
and external bonuses never enter this input. A zero base offense receives zero
Starforce offense, even if a scrolling input exists. Scores use the class's
configured ATT or MATT; existing class-stat weighting remains unchanged.

The existing cumulative weapon table now has a level-250 column. Resulting stars
16–25 add respectively `16, 16, 17, 17, 18, 19, 20, 36, 37, 38` ATT/MATT.
The existing class-stat table adds 17 per star at 16–22 and zero at 23–25.
For base ATT 358 with no scrolling, total ATT at stars 12–25 is:

| Stars | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ATT | 461 | 471 | 481 | 491 | 507 | 523 | 540 | 557 | 575 | 594 | 614 | 650 | 687 | 725 |

Thus 22→25 adds exactly 111 offense and zero class stats. Level bands below 250
retain their existing tables. Weapon stats above level 250 or above 25 stars
remain unavailable rather than extrapolated. Existing HP-based scoring
limitations remain in place.

## Probability, costs, and assumptions

No Destiny probability/cost engine was added. Estimates, budgets, strategy search,
Pareto frontiers, marginal rankings and overall plans reuse the existing level-250
GMS engine. The default recovery mapping is unchanged: destruction at ≤19 returns
to 12, at 20 to 15, at 21–22 to 17, and at 23–25 to 19. Starting a recovery estimate
at 12 does not force all booms to recover at 12. Modes remain available at 15–21;
safeguard remains available at 15–17. Existing Shining Sunday and MVP rules apply.
Replacement spending is included once in expected total cost, on destruction
transitions. Planner rows use that total without adding replacements again.

Second Transcendence defaults to modes **2, 2, 3, 1, 1, 3, 3** at current stars
15–21. The single preset source is `backend/data/destiny_starforce_policy.json`,
read by Python and imported by the frontend. Stars 12–14 and 22–24 retain standard
rules. The full recovery path uses the preset even when starting at 22 or higher.
It is the requested minimum-cost preset for Shining Sunday, no MVP discount,
standard GMS recovery and a 10B replacement; it is not reoptimized when settings
change. Strategy comparison continues to search its existing policy space.

Only absent mode configuration selects the preset. Explicit saved or API mode
maps—including empty/partial maps—retain their existing standard fallbacks.
Explicit API band-mode settings also suppress the preset. Manual edits preserve
the other displayed modes and safeguards. Saving records the effective policy,
so subsequent loads do not replace it with a new default. Other equipment keeps
its existing defaults. Deployment must include the shared JSON with the backend.

The requested state limits, fixed level-250 increments and reference ATT values
are the implementation specification. The replacement default was updated to
10B on 2026-12-21 at the user's request. The
[Destiny Weapon reference](https://maplestorywiki.net/w/Destiny_Weapon) corroborates
the 25-star second-state limit but lists a **10B** replacement purchase price.
The [KMS Crown notes](https://orangemushroom.net/2026/02/14/kms-ver-1-2-412-maplestory-crown-geardrak-jupiter-guild-castle/)
also describe 10B. Existing explicit overrides, including the former 1B default
in saved profiles, are retained; edit their replacement cost to use 10B. The general
[Starforce stat reference](https://maplestorywiki.net/w/Star_Force_Enhancement/Stat_Tables)
supports class-relevant stat handling and nonzero-base offense eligibility;
the supplied level-250 weapon increments were not independently verified in-game.
No regional special restoration system or additional Sunday event was introduced.

## Verification

Focused backend tests cover all supplied ATT values, class-stat deltas, scrolling
and zero-base eligibility, state/cap/API validation, 12-star recovery, replacement
accounting, discounts, modes, safeguards, budget CDFs, actual strategy frontiers,
and marginal/overall planner compatibility. Frontend tests cover state changes,
legacy/new JSON, restoration, metadata-based requests, spare defaults and OCR
state preservation. A local browser regression exercises estimates, strategy
comparison, setup, Save, restoration and both themes with the real local API.

Final results: **101 affected backend tests**, **243 frontend tests**, lint,
production build (six prerendered routes), and the local Destiny browser
regression passed. All **21 original Firefox OCR fixtures** matched supported
fields: 21 IDs, 19 star counts, 56 flame pairs and 60 ordered potential lines.

2026-12-21 follow-up: explicit `Max 25` now identifies Part 2 at 22 stars, and
state-only review changes can be applied. All **244 frontend tests**, lint and
production build passed. This rule was tested with synthetic OCR text and the
review/import flow; no real second-Transcendence screenshot was available to
verify image-to-text recognition.

2026-12-22 preset follow-up: **245 frontend tests**, **102 affected backend tests**,
lint, production build and the local browser regression passed. Coverage includes
recovery from 22/24 stars, explicit empty/partial/band overrides, unchanged other
equipment, actual UI selection and manual edits, and saved effective modes.

From the repository root:

```powershell
.\.venv\Scripts\python.exe -m unittest backend.tests.test_destiny_starforce backend.tests.test_equipment_upgrade backend.tests.test_starforce backend.tests.test_overall_upgrade backend.tests.test_starforce_strategies backend.tests.test_api backend.tests.test_strategy_api
```

From `frontend`: `npm test`, `npm run lint`, `npm run build`.
With the local API on port 8000: `npm run test:destiny-browser` and
`npm run test:ocr-firefox`. These are local regressions, not live-game or mobile
verification. No merge or deployment was performed.
