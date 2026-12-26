"""Soul probability, identity, pity, and no-repeat regression tests."""
from math import fsum, prod
import unittest

from backend.calc.soul_potential import (
    NoRepeatHittingTime, SoulPotentialEngine, estimate_soul_potential,
    estimate_soul_tier_up, resolve_soul_lines,
)


class SoulTierUpTests(unittest.TestCase):
    def test_geometric_pity_mean_and_budget(self):
        p, maximum = .015, 101
        result = estimate_soul_tier_up('rare', 'epic', region='KMS', budget=200_000_000)
        self.assertAlmostEqual(result['rerolls']['mean'], (1 - (1 - p) ** maximum) / p)
        self.assertAlmostEqual(result['probability_within_budget'], 1 - (1 - p) ** 10)
        self.assertEqual(result['rerolls']['maximum'], 101)
        probabilities = [(1 - p) ** (n - 1) * (p if n < maximum else 1) for n in range(1, maximum + 1)]
        mean = fsum(n * prob for n, prob in enumerate(probabilities, 1))
        variance = fsum((n - mean) ** 2 * prob for n, prob in enumerate(probabilities, 1))
        self.assertAlmostEqual(result['rerolls']['variance'], variance)

    def test_all_pity_boundaries(self):
        for rank, target, pity, cost in [('rare', 'epic', 100, 20_000_000),
                                        ('epic', 'unique', 256, 40_000_000),
                                        ('unique', 'legendary', 451, 65_000_000)]:
            for miracle in (False, True):
                result = estimate_soul_tier_up(rank, target, region='KMS', pity_count=pity,
                                              miracle_time=miracle, budget=cost)
                self.assertEqual(result['rerolls']['mean'], 1)
                self.assertEqual(result['rerolls']['variance'], 0)
                self.assertEqual(result['costs']['median'], cost)
                self.assertEqual(result['probability_within_budget'], 1)
            with self.assertRaises(ValueError):
                estimate_soul_tier_up(rank, target, region='KMS', pity_count=pity + 1)

    def test_miracle_rates_use_disclosed_digits(self):
        normal = estimate_soul_tier_up('epic', 'legendary', region='KMS')
        miracle = estimate_soul_tier_up('epic', 'legendary', region='KMS', miracle_time=True)
        self.assertAlmostEqual(miracle['stages'][0]['next_attempt_probability'], .011751, places=15)
        self.assertAlmostEqual(miracle['stages'][1]['next_attempt_probability'], .006645, places=15)
        self.assertLess(miracle['costs']['mean'], normal['costs']['mean'])
        self.assertEqual(miracle['rerolls']['maximum'], normal['rerolls']['maximum'])

    def test_multistage_statistics_and_reset(self):
        combined = estimate_soul_tier_up('rare', 'legendary', region='KMS', pity_count=100)
        parts = [estimate_soul_tier_up('rare', 'epic', region='KMS', pity_count=100),
                 estimate_soul_tier_up('epic', 'unique', region='KMS'),
                 estimate_soul_tier_up('unique', 'legendary', region='KMS')]
        for metric in ('rerolls', 'costs'):
            for key in ('mean', 'variance'):
                expected = fsum(part[metric][key] for part in parts)
                self.assertAlmostEqual(combined[metric][key] / expected, 1)
        self.assertEqual([stage['pity_count'] for stage in combined['stages']], [100, 0, 0])
        self.assertEqual(combined['rerolls']['maximum'], 710)

    def test_two_stage_quantiles_against_enumeration(self):
        result = estimate_soul_tier_up('rare', 'unique', region='KMS', pity_count=99)
        paths = []
        for a, pa in [(1, .015), (2, .985)]:
            for b in range(1, 258):
                pb = (1 - .005875) ** (b - 1) * (.005875 if b < 257 else 1)
                paths.append((a * 20_000_000 + b * 40_000_000, pa * pb))
        for key, target in [('median', .5), ('p75', .75), ('p90', .9), ('p95', .95), ('p99', .99)]:
            cumulative = 0
            for cost, p in sorted(paths):
                cumulative += p
                if cumulative >= target:
                    self.assertEqual(result['costs'][key], cost)
                    break

    def test_completed_and_invalid_states(self):
        result = estimate_soul_tier_up('legendary', 'legendary', region='KMS', budget=0)
        self.assertEqual(result['probability_within_budget'], 1)
        self.assertEqual(result['costs']['maximum'], 0)
        for kwargs in [dict(current_rank='normal'), dict(target_rank='rare', current_rank='epic'),
                       dict(pity_count=True), dict(miracle_time=1), dict(budget=-1), dict(region='GMS')]:
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                estimate_soul_tier_up(**{'current_rank': 'rare', 'target_rank': 'epic', 'region': 'KMS', **kwargs})


class SoulRollingTests(unittest.TestCase):
    def setUp(self):
        self.engine = SoulPotentialEngine('legendary', 4, region='KMS')

    def test_all_rank_amplification_line_distributions(self):
        for rank in ('rare', 'epic', 'unique', 'legendary'):
            for level in range(1, 5):
                engine = SoulPotentialEngine(rank, level, region='KMS')
                for line in engine.lines:
                    self.assertAlmostEqual(fsum(o['probability'] for o in line), 1, places=14)
                    self.assertEqual(len(line), len({o['option_id'] for o in line}))
                    self.assertTrue(all(o['prime'] == (o['source_rank'] == rank) for o in line))
                self.assertTrue(all(o['prime'] for o in engine.lines[0]))

    def test_ordered_exact_option_target(self):
        keys = ['legendary:ATT_PCT', 'unique:ATT_PCT', 'unique:ATT_PCT']
        result = self.engine.estimate({'lines': [{'option_id': key} for key in keys]})
        expected = prod(next(o['probability'] for o in line if o['option_id'] == key)
                        for line, key in zip(self.engine.lines, keys))
        self.assertAlmostEqual(result['target_probability'], expected, places=15)

    def test_unordered_overlapping_targets_use_distinct_lines(self):
        target = {'lines': [{'effect': 'ATT_PCT'}, {'effect': 'ATT_PCT'}], 'order': 'unordered'}
        result = self.engine.estimate(target)
        ps = [fsum(o['probability'] for o in line if o['effect'] == 'ATT_PCT') for line in self.engine.lines]
        expected = prod(ps) + fsum((1 - ps[i]) * prod(ps[j] for j in range(3) if j != i) for i in range(3))
        self.assertAlmostEqual(result['target_probability'], expected, places=14)
        ordered = self.engine.estimate({**target, 'order': 'ordered'})
        self.assertAlmostEqual(ordered['target_probability'], ps[0] * ps[1], places=14)

    def test_all_stats_main_stat_alias_and_matt(self):
        main = self.engine.estimate({'minimum_totals': {'MAIN_STAT_PCT': 12}, 'main_stat': 'STR'})
        explicit = self.engine.estimate({'minimum_totals': {'STR_PCT': 12}})
        self.assertEqual(main['target_probability'], explicit['target_probability'])
        expected = fsum(p for combo, p in self.engine.outcomes() if sum(
            o['amount'] for o in combo if o['effect'] in ('STR_PCT', 'ALL_STATS_PCT')) >= 12)
        self.assertAlmostEqual(main['target_probability'], expected)
        self.assertEqual(self.engine.estimate({'minimum_totals': {'MATT_PCT': 8}})['target_probability'],
                         self.engine.estimate({'minimum_totals': {'MAGIC_ATT_PCT': 8}})['target_probability'])

    def test_ied_multiplicative_and_mixed_targets(self):
        result = self.engine.estimate({'minimum_totals': {'IED_PCT': 20}})
        expected, additive = [], []
        for combo, p in self.engine.outcomes():
            values = [o['amount'] if o['effect'] == 'IED_PCT' else 0 for o in combo]
            if 100 * (1 - prod(1 - v / 100 for v in values)) + 1e-9 >= 20:
                expected.append(p)
            if sum(values) >= 20:
                additive.append(p)
        self.assertAlmostEqual(result['target_probability'], fsum(expected))
        self.assertLess(result['target_probability'], fsum(additive))
        mixed = self.engine.estimate({'minimum_totals': {'ATT_PCT': 8, 'BOSS_DAMAGE_PCT': 8, 'DAMAGE_PCT': 6}})
        expected = fsum(p for combo, p in self.engine.outcomes() if all(
            sum(o['amount'] for o in combo if o['effect'] == key) >= minimum
            for key, minimum in [('ATT_PCT', 8), ('BOSS_DAMAGE_PCT', 8), ('DAMAGE_PCT', 6)]))
        self.assertAlmostEqual(mixed['target_probability'], expected)

    def test_equal_values_keep_prime_identity_and_scale(self):
        engine = SoulPotentialEngine('rare', 1, region='KMS')
        options = {o['option_id']: o for o in engine.lines[1]}
        self.assertEqual(options['normal:SPEED']['amount'], options['rare:SPEED']['amount'])
        self.assertNotEqual(options['normal:SPEED']['prime'], options['rare:SPEED']['prime'])
        result = engine.estimate({'lines': [None, {'option_id': 'rare:SPEED', 'prime': True}]})
        self.assertAlmostEqual(result['target_probability'], options['rare:SPEED']['probability'])
        keys = ['legendary:ATT_PCT', 'unique:ALL_STATS_PCT', 'unique:HP_RECOVERY_ON_ATTACK']
        low, high = (resolve_soul_lines(keys, level, region='KMS') for level in (1, 4))
        self.assertEqual([o['option_id'] for o in low], [o['option_id'] for o in high])
        self.assertEqual((low[0]['amount'], high[0]['amount']), ('2', '8'))
        self.assertEqual(low[2]['amount'], high[2]['amount'])

    def test_known_failed_result_prevention(self):
        target = {'minimum_totals': {'ATT_PCT': 16}}
        current = ['legendary:STR', 'unique:STR', 'unique:STR']
        unknown = self.engine.estimate(target)
        known = self.engine.estimate(target, current_lines=current, budget=88_000_000)
        previous_mass = prod(next(o['probability'] for o in line if o['option_id'] == key)
                             for line, key in zip(self.engine.lines, current))
        self.assertAlmostEqual(known['probability_within_budget'], unknown['target_probability'] / (1 - previous_mass))
        self.assertAlmostEqual(unknown['rerolls']['mean'] - known['rerolls']['mean'], previous_mass)
        self.assertLess(known['rerolls']['mean'], 1 / known['target_probability'])
        self.assertTrue(known['model']['approximation_used'])
        self.assertEqual(known['model']['moments'], 'exact_no_repeat')

    def test_completed_impossible_and_guaranteed_targets(self):
        current = ['legendary:ATT_PCT', 'unique:ATT_PCT', 'unique:ATT_PCT']
        reached = self.engine.estimate({'minimum_totals': {'ATT_PCT': 16}}, current_lines=current, budget=0)
        self.assertEqual(reached['costs']['mean'], 0)
        self.assertEqual(reached['probability_within_budget'], 1)
        impossible = self.engine.estimate({'minimum_totals': {'ATT_PCT': 1000}}, budget=10**15)
        self.assertFalse(impossible['reachable'])
        self.assertIsNone(impossible['costs']['mean'])
        self.assertIsNone(impossible['costs']['p99'])
        self.assertEqual(impossible['probability_within_budget'], 0)
        guaranteed = self.engine.estimate({'lines': [{'prime': True}]}, budget=88_000_000)
        self.assertEqual(guaranteed['rerolls']['mean'], 1)
        self.assertEqual(guaranteed['probability_within_budget'], 1)

    def test_budget_floor_and_cost_scaling(self):
        target = {'minimum_totals': {'ATT_PCT': 8}}
        before = self.engine.estimate(target, budget=87_999_999)
        after = self.engine.estimate(target, budget=88_000_000)
        self.assertEqual(before['probability_within_budget'], 0)
        self.assertAlmostEqual(after['probability_within_budget'], after['target_probability'])
        for key in ('mean', 'median', 'p75', 'p90', 'p95', 'p99'):
            self.assertEqual(after['costs'][key], after['rerolls'][key] * 88_000_000)
        self.assertEqual(after['costs']['variance'], after['rerolls']['variance'] * 88_000_000 ** 2)

    def test_target_and_state_validation(self):
        for target in [{}, {'minimum_totals': {'BAD': 1}}, {'minimum_totals': {'ATT_PCT': float('nan')}},
                       {'minimum_totals': {'MAIN_STAT_PCT': 1}}, {'lines': [{ 'option_id': 'bad'}]},
                       {'lines': [{'effect': {}}]}, {'lines': [{'minimum': 1}]},
                       {'lines': [{'prime': 1}]}, {'lines': [None] * 4}, {'order': 'bad'}]:
            with self.subTest(target=target), self.assertRaises(ValueError):
                self.engine.estimate(target)
        with self.assertRaises(ValueError):
            self.engine.estimate({'minimum_totals': {'ATT_PCT': 8}}, current_lines=['unique:ATT_PCT'] * 3)
        with self.assertRaises(ValueError):
            SoulPotentialEngine('legendary', 0, region='KMS')
        with self.assertRaises(ValueError):
            SoulPotentialEngine('legendary', 1, region='GMS')


class NoRepeatTests(unittest.TestCase):
    def test_two_outcomes_prevention_is_exact(self):
        model = NoRepeatHittingTime(.5, {.5: 1}, prefix_limit=10)
        self.assertEqual(model.mean, 1.5)
        self.assertEqual(model.variance, .25)
        self.assertEqual(model.cdf(1), .5)
        self.assertEqual(model.cdf(2), 1)
        known = NoRepeatHittingTime(.5, {.5: 1}, current_probability=.5, prefix_limit=10)
        self.assertEqual(known.mean, 1)
        self.assertEqual(known.variance, 0)

    def test_nonuniform_chain_against_explicit_transition_matrix(self):
        model = NoRepeatHittingTime(.2, {.3: 1, .5: 1}, current_probability=.3, prefix_limit=500)
        state = [1.0, 0.0]
        survival = [1.0]
        for n in range(1, 501):
            state = [state[1] * .3 / .5, state[0] * .5 / .7]
            survival.append(fsum(state))
            self.assertAlmostEqual(model.cdf(n), 1 - survival[-1], places=13)
        mean = fsum(survival)
        variance = fsum((2 * n + 1) * s for n, s in enumerate(survival)) - mean ** 2
        self.assertAlmostEqual(model.mean, mean)
        self.assertAlmostEqual(model.variance, variance)

    def test_tail_is_continuous_and_percentiles_invert_cdf(self):
        model = NoRepeatHittingTime(.001, {.00999: 100}, prefix_limit=5)
        self.assertGreaterEqual(model.cdf(6), model.cdf(5))
        self.assertAlmostEqual(model.cdf(1), .001)
        for p in (.5, .75, .9, .95, .99):
            n = model.quantile(p)
            self.assertGreaterEqual(model.cdf(n) + 1e-14, p)
            self.assertLess(model.cdf(n - 1), p)


if __name__ == '__main__':
    unittest.main()
