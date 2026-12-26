import copy
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from backend.api.main import app, EquipmentUpgradePlanRequest
from backend.calc.equipment_soul import (validate_equipment_soul, equipment_soul_stats,
                                         combine_soul_stats, soul_upgrade_candidates)
from backend.calc.equipment_upgrade import equipment_upgrade_plan
from backend.calc.soul_amplification import SoulAmplificationEngine
from backend.calc.soul_potential import SoulPotentialEngine


def weapon(level=3, rank='legendary', ids=None):
    ids = ids or ['legendary:STR', 'unique:STR', 'unique:STR']
    return {'name': 'Destiny Battle Axe', 'slot': 'weapon', 'equipment_type': 'weapon',
            'equipment_level': 250, 'destiny_transcendence': 2, 'current_star_force': 22,
            'max_star_force': 23, 'base_weapon_offense': 358, 'boss_equipment': True,
            'soul': {'region': 'KMS', 'magnificent': True, 'amplification': level, 'rank': rank,
                     'lines': [{'option_id': key, 'source_rank': key.split(':')[0]} for key in ids],
                     'ether_prices': {4: 123_000_000}, 'magnificent_stats': [{'effect': 'ATT_PCT', 'value': 3}]}}


def request(item, categories=None):
    return {'equipment': [item], 'main_stat': 'STR', 'secondary_stats': ['DEX'], 'offense_stat': 'ATT',
            'categories': categories or ['soul'], 'include_overall': True, 'cube_type': 'black',
            'soul_amplification_enabled': True,
            'flame_weights': {'attack_value': 3, 'secondary_stat_value': .1,
                             'all_stat_pct_value': 10, 'boss_damage_pct_value': 10},
            'potential_weights': {'base_stat_pct_value': 10, 'attack_pct_value': 10, 'crit_damage_pct_value': 8}}


class EquipmentSoulTests(unittest.TestCase):
    def test_amplification_toggle_preserves_current_level_potential_candidates(self):
        ids = [pool[0]['option_id'] for pool in SoulPotentialEngine('unique', 2, region='KMS').lines]
        item = weapon(level=2, rank='unique', ids=ids)
        payload = request(item)
        payload.pop('soul_amplification_enabled')
        rows = equipment_upgrade_plan(payload)['rankings']['soul']['gain_per_meso_first']
        self.assertTrue(rows)
        self.assertTrue(all(row['target_amplification'] == 2 for row in rows))
        self.assertTrue(any(row['target_rank'] == 'legendary' for row in rows))
        tier_up = next(row for row in rows if row['target_rank'] == 'legendary')
        self.assertEqual(tier_up['soul_steps'], ['tier_up', 'rolling'])
        target = tier_up['minimum_settle']
        self.assertEqual(len(target['lines']), 3)
        self.assertGreater(target['score'], tier_up['current_score'])
        pool = SoulPotentialEngine('legendary', 2, region='KMS')
        for line, options in zip(target['lines'], pool.lines):
            option = next(option for option in options if option['option_id'] == line['option_id'])
            self.assertEqual(line['value'], option['amount'])
        self.assertTrue(all(row['enhancement_cost_mesos'] == 0 and row['material_cost_mesos'] == 0 for row in rows))
        payload['soul_amplification_enabled'] = True
        rows = equipment_upgrade_plan(payload)['rankings']['soul']['gain_per_meso_first']
        self.assertTrue(any(row['target_amplification'] > 2 for row in rows))
        unamplified = weapon(level=0, rank='rare')
        unamplified['soul']['lines'] = []
        self.assertEqual(soul_upgrade_candidates(unamplified, {'ATT_PCT': 10}, allow_amplification=False), [])
        self.assertFalse(EquipmentUpgradePlanRequest(**{key: value for key, value in payload.items()
                                                       if key != 'soul_amplification_enabled'}).soul_amplification_enabled)

    def test_planner_damage_uses_boss_weight_and_only_ied_is_optional(self):
        payload = request(weapon())
        payload['flame_weights']['boss_damage_pct_value'] = 12
        for extra, expected_ied in [({}, 0), ({'IED_PCT': 4, 'DAMAGE_PCT': 999,
                                             'CRIT_RATE_PCT': 999, 'DEF': 999}, 4)]:
            payload['soul_weights'] = extra
            with patch('backend.calc.equipment_upgrade.soul_upgrade_candidates', return_value=[]) as candidates:
                equipment_upgrade_plan(payload)
            weights = candidates.call_args.args[1]
            self.assertEqual(weights['DAMAGE_PCT'], 12)
            self.assertEqual(weights['BOSS_DAMAGE_PCT'], 12)
            self.assertEqual(weights['IED_PCT'], expected_ied)
            self.assertNotIn('CRIT_RATE_PCT', weights)
            self.assertNotIn('DEF', weights)

    def test_stats_expand_all_stat_combine_ied_and_count_original_once(self):
        item = weapon(ids=['legendary:ALL_STATS_PCT', 'unique:IED_PCT', 'unique:IED_PCT'])
        validate_equipment_soul(item)
        stats = equipment_soul_stats(item['soul'])
        self.assertEqual(stats['ATT_PCT'], 3)
        self.assertEqual(stats['STR_PCT'], stats['LUK_PCT'])
        self.assertNotIn('ALL_STATS_PCT', stats)
        self.assertAlmostEqual(combine_soul_stats([{'effect': 'IED_PCT', 'value': 30}] * 2)['IED_PCT'], 51)
        before = copy.deepcopy(item['soul']['lines'])
        item['soul']['amplification'] = 4
        self.assertGreater(equipment_soul_stats(item['soul'])['STR_PCT'], stats['STR_PCT'])
        self.assertEqual(before, item['soul']['lines'])

    def test_amplification_cost_pity_materials_and_identity(self):
        item = weapon()
        item['soul']['amplification_pity'] = 50
        rows = soul_upgrade_candidates(item, {'STR': 1, 'ATT_PCT': 10})
        amp = next(row for row in rows if row['soul_action'] == 'Amplification')
        self.assertEqual(amp['retained_lines'], item['soul']['lines'])
        self.assertEqual(amp['soul_steps'], ['amplification'])
        self.assertIsNone(amp['minimum_settle'])
        self.assertEqual(amp['expected_material_consumption'], {4: 1})
        self.assertEqual(amp['enhancement_cost_mesos'], 2_750_000_000)
        self.assertEqual(amp['action_cost_mesos'], 2_873_000_000)
        self.assertGreater(amp['expected_score_gain'], 0)
        self.assertEqual(amp['expected_attempts'], 1)
        self.assertEqual(amp['expected_stat_gains']['ATT_PCT'], 0)
        self.assertGreater(amp['expected_stat_gains']['STR'], 0)
        self.assertEqual(set(amp['scored_stat_gains']), {'STR', 'ATT_PCT'})
        self.assertEqual(amp['scored_stat_gains']['STR'], amp['expected_stat_gains']['STR'])

    def test_magic_boss_damage_and_flat_stats_remain_distinct(self):
        item = weapon(ids=['legendary:MAGIC_ATT_PCT', 'unique:BOSS_DAMAGE_PCT', 'unique:DAMAGE_PCT'])
        stats = equipment_soul_stats(item['soul'])
        self.assertGreater(stats['MAGIC_ATT_PCT'], 0)
        self.assertGreater(stats['BOSS_DAMAGE_PCT'], 0)
        self.assertGreater(stats['DAMAGE_PCT'], 0)
        self.assertEqual(stats['ATT_PCT'], 3)
        self.assertEqual(combine_soul_stats([{'effect': 'ALL_STATS', 'value': 4}, {'effect': 'INT', 'value': 2}]),
                         {'STR': 4, 'DEX': 4, 'INT': 6, 'LUK': 4})

    def test_hp_class_weight_is_not_overridden_by_zero_utility_default(self):
        item = weapon(ids=['legendary:MAX_HP_PCT', 'unique:MAX_HP_PCT', 'unique:MAX_HP_PCT'])
        payload = request(item)
        payload.update(main_stat='HP', secondary_stats=[], soul_weights={'MAX_HP_PCT': 0})
        rows = equipment_upgrade_plan(payload)['rankings']['soul']['gain_per_meso_first']
        amp = next(row for row in rows if row['soul_action'] == 'Amplification')
        self.assertGreater(amp['expected_score_gain'], 0)

    def test_reroll_uses_existing_no_repeat_engine(self):
        item = weapon(level=4)
        item['soul']['magnificent_stats'] = []
        row = soul_upgrade_candidates(item, {'ATT_PCT': 10})[0]
        expected = SoulPotentialEngine('legendary', 4, region='KMS').estimate(
            {'minimum_totals': {'ATT_PCT': 1}}, current_lines=[line['option_id'] for line in item['soul']['lines']])
        self.assertAlmostEqual(row['expected_rerolls'], expected['rerolls']['mean'])
        self.assertAlmostEqual(row['action_cost_mesos'], expected['costs']['mean'])
        self.assertFalse(row['model']['unknown_initial_lines'])

    def test_multistep_bundles_price_prerequisites_without_free_initial_probability(self):
        item = weapon(level=0, rank='rare')
        item['soul']['lines'] = []
        rows = soul_upgrade_candidates(item, {'ATT_PCT': 10})
        row = next(row for row in rows if row['target_amplification'] == 4 and row['target_rank'] == 'legendary')
        amp = SoulAmplificationEngine(0, 4, region='KMS', ether_prices={4: 123_000_000})
        self.assertAlmostEqual(row['enhancement_cost_mesos'] + row['material_cost_mesos'], amp.distributions['total_cost'].summary()['mean'], delta=.001)
        self.assertGreater(row['tier_up_cost_mesos'], 0)
        self.assertGreater(row['reroll_cost_mesos'], 0)
        self.assertTrue(row['model']['unknown_initial_lines'])
        self.assertFalse(row['model']['initial_line_probability_assumed'])
        self.assertEqual(set(row['expected_material_consumption']), {1, 2, 3, 4})

    def test_miracle_and_tier_pity_reduce_bundle_cost(self):
        item = weapon(level=4, rank='unique', ids=['unique:STR', 'epic:STR_PCT', 'epic:STR_PCT'])
        def cost():
            return next(row['tier_up_cost_mesos'] for row in soul_upgrade_candidates(item, {'ATT_PCT': 10}) if row['target_rank'] == 'legendary')
        normal = cost()
        item['soul']['miracle_time'] = True
        self.assertLess(cost(), normal)
        item['soul']['tier_up_pity'] = 451
        self.assertEqual(cost(), 65_000_000)

    def test_eligibility_region_ordered_identities_and_pity_validation(self):
        for patch in ({'equipment_level': 150}, {'slot': 'secondary'}, {'time_limited': True},
                      {'name': 'Sealed Genesis Axe'}, {'name': 'Genesis Axe'}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                validate_equipment_soul({**weapon(), **patch})
        for patch in ({'region': 'GMS'}, {'amplification': 5}, {'amplification_pity': 51},
                      {'tier_up_pity': 1}, {'magnificent': False}, {'lines': [{'option_id': 'unique:STR', 'source_rank': 'unique'}] * 3}):
            item = weapon()
            item['soul'].update(patch)
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                validate_equipment_soul(item)

    def test_overall_alternatives_and_starforce_recovery_preserve_soul(self):
        item = weapon()
        original = copy.deepcopy(item)
        parsed = EquipmentUpgradePlanRequest(**request(item, ['starforce', 'soul'])).model_dump()
        plan = equipment_upgrade_plan(parsed)
        self.assertEqual(item, original)
        self.assertEqual(sum(row['category'] == 'soul' for row in plan['overall_upgrade_order']['steps']), 1)
        old = copy.deepcopy(parsed)
        old['equipment'][0]['soul'] = None
        self.assertEqual(plan['rankings']['starforce'], equipment_upgrade_plan(old)['rankings']['starforce'])
        self.assertEqual(plan['soul_stats']['weapon'], equipment_soul_stats(item['soul']))

    def test_unrecorded_lines_unavailable_and_legacy_profiles_unchanged(self):
        item = weapon()
        item['soul']['lines'] = []
        self.assertTrue(equipment_upgrade_plan(request(item))['rankings']['soul']['unavailable'])
        del item['soul']
        plan = equipment_upgrade_plan(request(item))
        self.assertEqual(plan['soul_stats'], {})
        self.assertEqual(plan['rankings']['soul']['gain_per_meso_first'], [])

    def test_spare_copy_does_not_inherit_the_equipped_soul(self):
        item = weapon()
        item['laddering'] = {'start_star': 22}
        payload = EquipmentUpgradePlanRequest(**request(item, ['starforce', 'soul'])).model_dump()
        plan = equipment_upgrade_plan(payload)['overall_upgrade_order']
        self.assertFalse(any(row.get('laddering') for row in plan['steps']))
        self.assertTrue(any('Spare-copy Soul' in row['note'] for row in plan['unavailable']))

    def test_api_parity_and_invalid_configurations(self):
        with TestClient(app) as client:
            payload = request(weapon(level=4))
            response = client.post('/api/equipment-upgrade-plan', json=payload)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['soul_stats'], equipment_upgrade_plan(payload)['soul_stats'])
            payload['categories'] = ['starforce', 'flames', 'potential', 'soul']
            self.assertEqual(len(EquipmentUpgradePlanRequest(**payload).categories), 4)
            payload['equipment'][0]['soul']['lines'][0]['source_rank'] = 'normal'
            self.assertEqual(client.post('/api/equipment-upgrade-plan', json=payload).status_code, 422)


if __name__ == '__main__':
    unittest.main()
