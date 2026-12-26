"""Repeatable Soul benchmarks; no network, simulation, or database access."""
import argparse
import cProfile
import json
import pstats
from statistics import median
from time import perf_counter

from backend.calc.soul_amplification import estimate_soul_amplification
from backend.calc.soul_potential import estimate_soul_potential, estimate_soul_tier_up
from backend.calc.equipment_soul import soul_upgrade_candidates, _cached_candidates


def cases():
    weapon = {'name': 'Destiny Axe', 'slot': 'weapon', 'equipment_level': 250,
              'equipment_type': 'weapon', 'soul': {'region': 'KMS', 'magnificent': True,
              'amplification': 0, 'rank': 'rare', 'lines': []}}
    return {
        'amplification_0_to_4': lambda: estimate_soul_amplification(0, 4, region='KMS',
            ether_prices={1: 123456789, 2: 234567891, 3: 345678913, 4: 456789137}, budget=100_000_000_000),
        'tier_rare_to_legendary': lambda: estimate_soul_tier_up('rare', 'legendary', region='KMS', budget=30_000_000_000),
        'rolling_mixed_unordered': lambda: estimate_soul_potential('legendary', 4, region='KMS',
            target={'order': 'unordered', 'lines': [{'effect': 'ATT_PCT'}, {'effect': 'BOSS_DAMAGE_PCT'}],
                    'minimum_totals': {'ATT_PCT': 8, 'BOSS_DAMAGE_PCT': 20}}, budget=100_000_000_000),
        'equipment_all_soul_bundles': lambda: soul_upgrade_candidates(weapon,
            {'ATT_PCT': 10, 'STR_PCT': 10, 'BOSS_DAMAGE_PCT': 10, 'ATT': 3, 'STR': 1}),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repeats', type=int, default=5)
    parser.add_argument('--profile', action='store_true')
    args = parser.parse_args()
    results = {}
    for name, run in cases().items():
        times = []
        for _ in range(max(2, args.repeats)):
            start = perf_counter()
            run()
            times.append((perf_counter() - start) * 1000)
        results[name] = {'first_ms': round(times[0], 3), 'repeat_median_ms': round(median(times[1:]), 3)}
    print(json.dumps(results, indent=2))
    if args.profile:
        _cached_candidates.cache_clear()
        profile = cProfile.Profile()
        profile.runcall(cases()['equipment_all_soul_bundles'])
        pstats.Stats(profile).sort_stats('cumulative').print_stats(14)


if __name__ == '__main__':
    main()
