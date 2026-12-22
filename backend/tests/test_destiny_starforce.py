import unittest

from pydantic import ValidationError
from fastapi.testclient import TestClient
from backend.api.main import app
from backend.api.main import StarForceEstimateRequest, StrategyRequest, UpgradeEquipmentRequest
from backend.calc.starforce_calculator import estimate_starforce, DESTINY_SECOND_MODES
from backend.calc.equipment_upgrade import (
    _weapon_attack_bonus, _class_stat_bonus, equipment_upgrade_plan, starforce_weighted_score,
)


class DestinyStarForceTests(unittest.TestCase):
    def test_default_policy_recovery_and_explicit_overrides(self):
        self.assertEqual(DESTINY_SECOND_MODES, {15: 2, 16: 2, 17: 3, 18: 1, 19: 1, 20: 3, 21: 3})
        for start in (12, 22, 24):
            default = estimate_starforce(250, start, 25, destiny_transcendence=2, shining_starforce_sunday=True)
            explicit = estimate_starforce(250, start, 25, mode_by_star=DESTINY_SECOND_MODES,
                replacement_cost_mesos=10e9, shining_starforce_sunday=True)
            self.assertEqual(default, explicit)
        # Empty and partial maps preserve standard fallbacks, not preset fallbacks.
        for override in ({}, {15: 1, 20: 4}):
            self.assertEqual(estimate_starforce(250, 22, 25, destiny_transcendence=2, mode_by_star=override),
                estimate_starforce(250, 22, 25, replacement_cost_mesos=10e9, mode_by_star=override))
        self.assertEqual(estimate_starforce(250, 22, 25, destiny_transcendence=2, mode_15_17=1),
            estimate_starforce(250, 22, 25, replacement_cost_mesos=10e9))
        self.assertEqual(estimate_starforce(200, 15, 22), estimate_starforce(200, 15, 22, mode_by_star={}))
        args = dict(item_level=250, start_star=22, target_star=25, destiny_transcendence=2)
        self.assertEqual(StarForceEstimateRequest(**args).mode_by_star, DESTINY_SECOND_MODES)
        self.assertEqual(StarForceEstimateRequest(**args, mode_by_star={}).mode_by_star, {})
        self.assertEqual(StarForceEstimateRequest(**args, mode_15_17=1).mode_by_star, {})
        self.assertEqual(UpgradeEquipmentRequest(**self.item()).mode_by_star, DESTINY_SECOND_MODES)
        self.assertEqual(UpgradeEquipmentRequest(**self.item(mode_by_star={})).mode_by_star, {})

    def test_http_boundaries_and_strategy_default(self):
        with TestClient(app) as client:
            for endpoint in ('starforce-estimate', 'starforce-strategies'):
                for stage, start, target in ((1, 22, 23), (2, 22, 26), (2, 11, 25)):
                    response = client.post('/api/' + endpoint, json=dict(item_level=250,
                        destiny_transcendence=stage, start_star=start, target_star=target))
                    self.assertEqual(response.status_code, 422)
            payload = dict(item_level=250, destiny_transcendence=2, start_star=22, target_star=25)
            response = client.post('/api/starforce-estimate', json=payload)
            self.assertEqual(response.status_code, 200)
            self.assertAlmostEqual(response.json()['expected_cost'], estimate_starforce(250, 22, 25, destiny_transcendence=2).expected_cost)
            zero = client.post('/api/starforce-estimate', json={**payload, 'replacement_cost_mesos': 0}).json()
            self.assertEqual(zero['expected_replacement_cost'], 0)
            report = client.post('/api/starforce-strategies', json=payload)
            self.assertEqual(report.status_code, 200)
            for row in report.json()['efficient_frontier']:
                estimate = estimate_starforce(250, 22, 25, destiny_transcendence=2,
                    shining_starforce_sunday=True, mode_by_star={int(k): v for k, v in row['mode_by_star'].items()},
                    safeguard_by_star={int(k): v for k, v in row['safeguard_by_star'].items()})
                self.assertAlmostEqual(row['total_cost_mesos'] / estimate.expected_cost, 1, places=8)

    def item(self, **changes):
        return dict(name='Destiny Axe', slot='weapon', equipment_type='weapon', equipment_level=250,
                    base_weapon_offense=358, current_star_force=22, destiny_transcendence=2, **changes)

    def test_recursive_reference_and_fixed_gains(self):
        expected = [461, 471, 481, 491, 507, 523, 540, 557, 575, 594, 614, 650, 687, 725]
        for star, total in enumerate(expected, 12):
            self.assertEqual(358 + _weapon_attack_bonus(250, 358, star), total)
        self.assertEqual(_weapon_attack_bonus(250, 358, 25) - _weapon_attack_bonus(250, 358, 22), 111)
        for star in range(16, 26):
            self.assertEqual(_class_stat_bonus(250, star) - _class_stat_bonus(250, star - 1), 17 if star <= 22 else 0)
        self.assertEqual(_weapon_attack_bonus(250, 0, 25, 100), 0)
        # Scrolling changes eligible offense, but is not itself a Star Force gain.
        self.assertEqual(_weapon_attack_bonus(250, 399, 1), 8)
        self.assertEqual(_weapon_attack_bonus(250, 399, 1, 1), 9)
        self.assertEqual(_weapon_attack_bonus(250, 445, 2), 19)

    def test_caps_and_first_transcendence_restrictions(self):
        for model in (StarForceEstimateRequest, StrategyRequest):
            for args in ({'destiny_transcendence': 1, 'start_star': 22, 'target_star': 23},
                         {'destiny_transcendence': 2, 'start_star': 22, 'target_star': 26},
                         {'destiny_transcendence': 2, 'start_star': 11, 'target_star': 25}):
                with self.assertRaises(ValidationError):
                    model(item_level=250, **args)
            request = model(item_level=250, start_star=12, target_star=25, destiny_transcendence=2)
            self.assertEqual(request.replacement_cost_mesos, 10_000_000_000)
        item = self.item()
        for changes in ({'current_star_force': 26}, {'max_star_force': 26},
                        {'destiny_transcendence': 1, 'current_star_force': 21}, {'equipment_level': 200}):
            with self.assertRaises(ValidationError):
                UpgradeEquipmentRequest(**{**item, **changes})
        self.assertEqual(UpgradeEquipmentRequest(**{**item, 'destiny_transcendence': 1}).current_star_force, 22)

    def test_cost_recovery_modes_events_and_replacement_accounting(self):
        for settings in ({}, {'shining_starforce_sunday': True, 'mvp_rank': 'gold'},
                         {'mode_by_star': {15: 3, 18: 4, 21: 2}, 'safeguard_by_star': {16: True}}):
            zero = estimate_starforce(250, 12, 25, destiny_transcendence=2, replacement_cost_mesos=0, **settings)
            destiny = estimate_starforce(250, 12, 25, destiny_transcendence=2, **settings)
            self.assertEqual(destiny.expected_booms, zero.expected_booms)
            self.assertEqual(destiny.expected_attempts, zero.expected_attempts)
            self.assertAlmostEqual(destiny.expected_replacement_cost, destiny.expected_booms * 10e9, delta=0.1)
            self.assertAlmostEqual(destiny.expected_cost, zero.expected_cost + destiny.expected_replacement_cost, delta=1)
        budget = estimate_starforce(250, 12, 13, destiny_transcendence=2, percentiles=(.5,), include_budget_distribution=True)
        self.assertIsNotNone(budget.budget_distribution)
        self.assertGreater(budget.meso_estimates[0]['mesos'], 0)
        for kwargs in ({'target_star': 26, 'destiny_transcendence': 2}, {'target_star': 23, 'destiny_transcendence': 1}):
            with self.assertRaises(ValueError):
                estimate_starforce(250, 22, **kwargs)

    def test_planner_gains_costs_and_first_stage(self):
        item = self.item()
        weights = dict(attack_value=3, secondary_stat_value=.1, all_stat_pct_value=10, boss_damage_pct_value=10)
        request = dict(equipment=[item], main_stat='STR', secondary_stats=('DEX',), offense_stat='ATT',
                       categories=['starforce'], cube_type='black', flame_weights=weights,
                       potential_weights=dict(base_stat_pct_value=10, attack_pct_value=10, crit_damage_pct_value=8), include_overall=True)
        result = equipment_upgrade_plan(request)
        rows = sorted(result['rankings']['starforce']['largest_gain_first'], key=lambda row: row['next_star'])
        self.assertEqual([row['next_star'] for row in rows], [23, 24, 25])
        self.assertAlmostEqual(sum(row['expected_score_gain'] for row in rows), 333)
        self.assertTrue(result['overall_upgrade_order'])
        for row in rows:
            expected = estimate_starforce(250, row['start_star'], row['next_star'], destiny_transcendence=2)
            self.assertAlmostEqual(row['action_cost_mesos'], expected.expected_cost)
        item['current_star_force'] = 12
        recovery = equipment_upgrade_plan(request)['rankings']['starforce']['largest_gain_first']
        self.assertEqual(sorted(row['next_star'] for row in recovery), list(range(13, 26)))
        item['current_star_force'] = 22
        item['destiny_transcendence'] = 1
        self.assertEqual(equipment_upgrade_plan(request)['rankings']['starforce']['largest_gain_first'], [])
        # Existing class-stat weighting remains intact; bonuses outside Star Force cannot affect it.
        item.update(destiny_transcendence=2, current_flames=[{'option': 'ATT', 'stage': 7}])
        self.assertAlmostEqual(starforce_weighted_score(item, 25, ('STR', 'DEX', 'LUK'), (), 'ATT', weights)
                         - starforce_weighted_score(item, 22, ('STR', 'DEX', 'LUK'), (), 'ATT', weights), 333)
