"""Independent audit checks for probabilities, accounting and cache isolation."""
from collections import Counter
from copy import deepcopy
from math import fsum, prod
from unittest import TestCase
from unittest.mock import patch
from pydantic import ValidationError
from backend.api.main import EquipmentUpgradePlanRequest

from backend.calc.soul_amplification import stage_attempt_distribution, SumDistribution
from backend.calc.soul_configuration import load_soul_config
from backend.calc.soul_potential import SoulPotentialEngine, NoRepeatHittingTime, estimate_soul_tier_up
from backend.calc.equipment_soul import _cached_candidates, soul_upgrade_candidates, validate_equipment_soul
from backend.tests.test_equipment_soul import weapon, request


class SoulAuditTests(TestCase):
    def test_every_amplification_failure_state_against_survival_formula(self):
        for level, (base, bonus, cap) in enumerate(((.05, .01, 25), (.03, .006, 33), (.02, .004, 43), (.015, .003, 50)), 1):
            for failed in range(cap + 1):
                pmf = stage_attempt_distribution(level, failed, region='KMS')
                expected_survival = [prod(1 - base - bonus * n for n in range(failed, failed + attempts))
                                     for attempts in range(cap - failed + 1)]
                self.assertAlmostEqual(fsum(pmf.values()), 1, places=13)
                self.assertAlmostEqual(fsum(n * p for n, p in pmf.items()), fsum(expected_survival), places=12)
                self.assertEqual(max(pmf), cap - failed + 1)
                self.assertAlmostEqual(pmf[max(pmf)], expected_survival[-1], places=13)

    def test_tier_costs_at_all_ranks_miracle_and_boundary_counts(self):
        config = load_soul_config('KMS')
        for rank in ('rare', 'epic', 'unique'):
            row = config['potential'][rank]
            for miracle in (False, True):
                p = float(row['miracle_time_tier_up_percent' if miracle else 'tier_up_percent']) / 100
                for count in (0, 1, row['pity_failures'] - 1, row['pity_failures']):
                    result = estimate_soul_tier_up(rank, row['next_rank'], region='KMS', pity_count=count, miracle_time=miracle)
                    maximum = row['pity_failures'] - count + 1
                    mean = fsum((1 - p) ** n for n in range(maximum))
                    self.assertAlmostEqual(result['rerolls']['mean'], mean, places=11)
                    self.assertAlmostEqual(result['costs']['mean'] / row['reroll_meso_cost'], mean, places=11)
                    for key, probability in [('median', .5), ('p75', .75), ('p90', .9), ('p95', .95), ('p99', .99)]:
                        n = result['rerolls'][key]
                        self.assertGreaterEqual(1 if n == maximum else 1 - (1 - p) ** n, probability)
                        self.assertLess(1 - (1 - p) ** (n - 1), probability)

    def test_single_factor_integer_cost_quantiles(self):
        dist = SumDistribution([{123456789: .1, 987654321: .7, 987654322: .2}])
        self.assertEqual(dist.quantile(.1), 123456789)
        self.assertEqual(dist.quantile(.75), 987654321)
        self.assertEqual(dist.quantile(.99), 987654322)
        self.assertEqual(dist.quantile(1), dist.maximum)

    def test_zero_prefix_no_repeat_model_does_not_claim_immediate_certainty(self):
        model = NoRepeatHittingTime(.2, {.3: 1, .5: 1}, prefix_limit=0)
        self.assertEqual(model.cdf(0), 0)
        self.assertGreater(model.cdf(1), 0)
        self.assertLess(model.cdf(1), 1)
        self.assertLess(model.cdf(1), model.cdf(2))

    def test_api_does_not_coerce_magnificent_flags_or_bonuses(self):
        item = weapon()
        item['soul']['magnificent'] = 1
        with self.assertRaises(ValidationError):
            EquipmentUpgradePlanRequest(**request(item))
        item['soul']['magnificent'] = True
        item['soul']['magnificent_stats'][0]['value'] = True
        with self.assertRaises(ValidationError):
            EquipmentUpgradePlanRequest(**request(item))

    def test_tiny_positive_total_still_requires_a_stat_line(self):
        engine = SoulPotentialEngine('legendary', 4, region='KMS')
        small = engine.estimate({'minimum_totals': {'ATT_PCT': 1e-12}})
        normal = engine.estimate({'minimum_totals': {'ATT_PCT': 1}})
        self.assertAlmostEqual(small['target_probability'], normal['target_probability'])
        self.assertLess(small['target_probability'], 1)

    def test_no_repeat_grouping_against_individual_state_recurrence(self):
        failures, q = [.1, .1, .3], .5
        for previous in (None, 0, 2):
            model = NoRepeatHittingTime(q, Counter(failures), None if previous is None else failures[previous], prefix_limit=100)
            state = None if previous is None else [float(i == previous) for i in range(3)]
            survival = [1.0]
            for n in range(1, 101):
                state = failures[:] if state is None else [fsum(state[i] * p / (1 - failures[i]) for i in range(3) if i != j) for j, p in enumerate(failures)]
                survival.append(fsum(state))
                self.assertAlmostEqual(model.cdf(n), 1 - survival[-1], places=13)
            mean = fsum(survival)
            self.assertAlmostEqual(model.mean, mean, places=12)
            self.assertAlmostEqual(model.variance, fsum((2 * n + 1) * p for n, p in enumerate(survival)) - mean ** 2, places=12)

    def test_cached_plans_are_isolated_and_ignore_only_unrelated_stats(self):
        _cached_candidates.cache_clear()
        item, weights = weapon(), {'STR': 1}
        first = soul_upgrade_candidates(item, weights)
        expected = deepcopy(first)
        next(row for row in first if row['soul_action'] == 'Amplification')['retained_lines'].clear()
        item['current_star_force'] = 23
        self.assertEqual(soul_upgrade_candidates(item, weights), expected)
        self.assertEqual(_cached_candidates.cache_info().hits, 1)
        item['soul']['amplification_pity'] = 50
        self.assertNotEqual(soul_upgrade_candidates(item, weights), expected)
        self.assertEqual(_cached_candidates.cache_info().misses, 2)

    def test_multiple_materials_per_attempt_are_not_double_counted(self):
        _cached_candidates.cache_clear()
        config = load_soul_config('KMS')
        config['amplification']['4']['soul_ether_count'] = 2
        item = weapon()
        item['soul']['amplification_pity'] = 50
        try:
            with patch('backend.calc.soul_amplification.load_soul_config', return_value=config):
                row = next(row for row in soul_upgrade_candidates(item, {'STR': 1}) if row['soul_action'] == 'Amplification')
            self.assertEqual(row['expected_attempts'], 1)
            self.assertEqual(row['expected_material_consumption'], {4: 2})
            self.assertEqual(row['enhancement_cost_mesos'], 2_750_000_000)
            self.assertEqual(row['material_cost_mesos'], 246_000_000)
        finally:
            _cached_candidates.cache_clear()

    def test_sealed_genesis_requires_quest_confirmation_and_ied_is_bounded(self):
        item = weapon()
        item['name'] = 'Sealed Genesis Axe'
        with self.assertRaises(ValueError):
            validate_equipment_soul(item)
        item['soul']['genesis_liberated'] = True
        validate_equipment_soul(item)
        item['soul']['magnificent_stats'] = [{'effect': 'IED_PCT', 'value': 101}]
        with self.assertRaises(ValueError):
            validate_equipment_soul(item)
