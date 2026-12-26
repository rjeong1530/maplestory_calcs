"""Analytical Soul Amplification regressions, including exhaustive small cases."""
from collections import defaultdict
from fractions import Fraction
from itertools import product
from math import fsum, sqrt
import unittest

from backend.calc.soul_amplification import (
    SoulAmplificationEngine, estimate_soul_amplification, stage_attempt_distribution,
)


class SoulAmplificationTests(unittest.TestCase):
    def test_stage_pmfs_against_rational_reference(self):
        for level, base, bonus, pity in [(1, '0.05', '0.01', 25), (2, '0.03', '0.006', 33),
                                         (3, '0.02', '0.004', 43), (4, '0.015', '0.003', 50)]:
            with self.subTest(level=level):
                pmf = stage_attempt_distribution(level, region='KMS')
                survival = Fraction(1)
                for failures in range(pity + 1):
                    chance = Fraction(1) if failures == pity else Fraction(base) + failures * Fraction(bonus)
                    self.assertAlmostEqual(pmf[failures + 1], float(survival * chance), places=14)
                    survival *= 1 - chance
                self.assertEqual(max(pmf), pity + 1)
                self.assertAlmostEqual(fsum(pmf.values()), 1, places=14)

    def test_pity_is_next_attempt_and_consumes_one_ether(self):
        for level, pity, cost in [(1, 25, 500_000_000), (2, 33, 1_000_000_000),
                                  (3, 43, 1_750_000_000), (4, 50, 2_750_000_000)]:
            result = estimate_soul_amplification(level - 1, level, region='KMS', failed_attempts=pity,
                                                 ether_prices={level: 17}, budget=cost + 16)
            self.assertEqual(result['current_success_probability'], 1)
            self.assertEqual(result['statistics']['attempts']['mean'], 1)
            self.assertEqual(result['statistics']['total_cost']['minimum'], cost + 17)
            self.assertEqual(result['statistics']['total_cost']['standard_deviation'], 0)
            self.assertEqual(result['expected_material_consumption'][level], 1)
            self.assertEqual(result['probability_within_budget'], 0)

    def test_one_failure_before_pity(self):
        pmf = stage_attempt_distribution(1, 24, region='KMS')
        self.assertAlmostEqual(pmf[1], .29)
        self.assertAlmostEqual(pmf[2], .71)
        result = estimate_soul_amplification(0, 1, region='KMS', failed_attempts=24, attempt_limit=1)
        self.assertAlmostEqual(result['probability_within_attempts'], .29)
        self.assertEqual(result['statistics']['attempts']['median'], 2)

    def test_multi_level_distributions_and_statistics_against_enumeration(self):
        engine = SoulAmplificationEngine(0, 2, region='KMS', failed_attempts=24, ether_prices={1: 7, 2: 11})
        first = stage_attempt_distribution(1, 24, region='KMS')
        second = stage_attempt_distribution(2, region='KMS')
        reference = {metric: defaultdict(float) for metric in engine.distributions}
        for (a, pa), (b, pb) in product(first.items(), second.items()):
            enhancement = a * 500_000_000 + b * 1_000_000_000
            material = a * 7 + b * 11
            for metric, value in [('attempts', a + b), ('enhancement_cost', enhancement),
                                  ('material_cost', material), ('total_cost', enhancement + material)]:
                reference[metric][value] += pa * pb
        for metric, expected in reference.items():
            with self.subTest(metric=metric):
                distribution = engine.distributions[metric]
                actual = dict(distribution.items())
                self.assertEqual(set(actual), set(expected))
                cumulative = 0
                ordered = sorted(expected.items())
                for value, probability in ordered:
                    cumulative += probability
                    self.assertAlmostEqual(actual[value], probability, places=14)
                    self.assertAlmostEqual(distribution.cdf(value), cumulative, places=14)
                stats = distribution.summary()
                mean = fsum(v * p for v, p in ordered)
                sd = sqrt(fsum((v - mean) ** 2 * p for v, p in ordered))
                self.assertAlmostEqual(stats['mean'] / mean, 1, places=14)
                self.assertAlmostEqual(stats['standard_deviation'] / sd, 1, places=14)
                for key, chance in [('median', .5), ('p75', .75), ('p90', .9), ('p95', .95), ('p99', .99)]:
                    cumulative = 0
                    for value, p in ordered:
                        cumulative += p
                        if cumulative >= chance:
                            self.assertEqual(stats[key], value)
                            break
        result = engine.estimate()
        self.assertEqual(result['stages'][1]['previous_failures'], 0)
        self.assertAlmostEqual(result['stages'][1]['current_success_probability'], .03)
        self.assertAlmostEqual(result['expected_material_consumption'][1], 1.71)
        self.assertAlmostEqual(result['statistics']['total_cost']['mean'],
                               result['statistics']['enhancement_cost']['mean'] +
                               result['statistics']['material_cost']['mean'], delta=.0001)

    def test_budget_and_attempt_boundaries(self):
        engine = SoulAmplificationEngine(0, 2, region='KMS', ether_prices={1: 7, 2: 11})
        distribution = engine.distributions['total_cost']
        self.assertEqual(engine.probability_within_budget(distribution.minimum - 1), 0)
        self.assertAlmostEqual(engine.probability_within_budget(distribution.minimum), .05 * .03)
        self.assertEqual(engine.probability_within_budget(distribution.maximum), 1)
        self.assertEqual(engine.estimate(attempt_limit=1)['probability_within_attempts'], 0)
        self.assertEqual(engine.estimate(attempt_limit=60)['probability_within_attempts'], 1)

    def test_complete_target_is_zero_cost_with_probability_one(self):
        for level in range(5):
            result = estimate_soul_amplification(level, level, region='KMS', budget=0, attempt_limit=0)
            self.assertEqual(result['probability_within_budget'], 1)
            self.assertEqual(result['probability_within_attempts'], 1)
            self.assertIsNone(result['current_success_probability'])
            self.assertEqual(result['stages'], [])
            self.assertEqual(result['statistics']['total_cost']['maximum'], 0)
            self.assertEqual(result['attempt_distribution'], [
                {'value': 0, 'probability': 1.0, 'cumulative_probability': 1.0}])

    def test_unpriced_materials_still_count_consumption(self):
        result = estimate_soul_amplification(1, 2, region='KMS')
        self.assertEqual(result['statistics']['material_cost']['maximum'], 0)
        self.assertEqual(result['statistics']['total_cost'], result['statistics']['enhancement_cost'])
        self.assertGreater(result['expected_material_consumption'][2], 1)
        self.assertEqual(result['expected_material_consumption'][1], 0)

    def test_paginated_distribution_merges_equal_costs(self):
        engine = SoulAmplificationEngine(0, 2, region='KMS', ether_prices={1: 1_000_000_000, 2: 500_000_000})
        distribution = engine.distributions['total_cost']
        all_rows, cursor = [], None
        while True:
            page = distribution.page(limit=7, after_value=cursor)
            all_rows.extend(page['rows'])
            cursor = page['next_after_value']
            if cursor is None:
                break
        self.assertEqual(len(all_rows), 59)  # 2..60 total attempts, at 1.5B each.
        self.assertEqual([r['value'] for r in all_rows], sorted(set(r['value'] for r in all_rows)))
        self.assertAlmostEqual(fsum(r['probability'] for r in all_rows), 1)
        for row in all_rows:
            self.assertAlmostEqual(row['cumulative_probability'], distribution.cdf(row['value']))
        self.assertEqual(distribution.page(after_value=distribution.maximum)['rows'], [])

    def test_full_range_support_and_large_integer_prices(self):
        prices = {1: 10**15 - 3, 2: 10**15 - 7, 3: 10**15 - 11, 4: 10**15 - 13}
        engine = SoulAmplificationEngine(0, 4, region='KMS', ether_prices=prices)
        result = engine.estimate()
        self.assertEqual(result['statistics']['attempts']['minimum'], 4)
        self.assertEqual(result['statistics']['attempts']['maximum'], 155)
        self.assertEqual(result['statistics']['total_cost']['minimum'], 6_000_000_000 + sum(prices.values()))
        for distribution in engine.distributions.values():
            self.assertEqual(distribution.cdf(distribution.maximum), 1)
            for p in (.5, .75, .9, .95, .99):
                value = distribution.quantile(p)
                self.assertGreaterEqual(distribution.cdf(value), p)
                self.assertLess(distribution.cdf(value - 1), p)

    def test_service_validation(self):
        invalid = [dict(current_level=True), dict(current_level=-1), dict(target_level=5),
                   dict(current_level=3, target_level=2), dict(failed_attempts=26),
                   dict(failed_attempts=-1), dict(ether_prices={1: -1}), dict(ether_prices={5: 1}),
                   dict(ether_prices={1: 1.5}), dict(ether_prices={1: True}), dict(ether_prices=[]),
                   dict(region='GMS'), dict(current_level=1, target_level=1, failed_attempts=1)]
        for override in invalid:
            with self.subTest(override=override), self.assertRaises(ValueError):
                SoulAmplificationEngine(**{'current_level': 0, 'target_level': 1, 'region': 'KMS', **override})
        engine = SoulAmplificationEngine(0, 1, region='KMS')
        for value in (-1, True, float('nan'), 1.5):
            with self.assertRaises(ValueError):
                engine.probability_within_budget(value)


if __name__ == '__main__':
    unittest.main()
