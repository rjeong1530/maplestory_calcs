"""Regression coverage for the official KMS Soul disclosure and offline loader."""
from decimal import Decimal
import unittest

from backend.calc.soul_configuration import load_soul_config, validate_soul_config
from backend.scripts.fetch_soul_data import parse_option, parse_tables


class SoulConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.config = load_soul_config('KMS')

    def test_complete_catalog_and_distributions(self):
        validate_soul_config(self.config)
        options = self.config['options']
        self.assertEqual(len(options), 85)
        for rank, count in [('normal', 11), ('rare', 22), ('epic', 14),
                            ('unique', 19), ('legendary', 19)]:
            self.assertEqual(sum(o['source_rank'] == rank for o in options.values()), count)
        for option in options.values():
            self.assertEqual(set(option['values']), set('01234'))
            self.assertIsNone(option['values']['0'])

    def test_amplification_economics_and_pity(self):
        self.assertEqual(self.config['amplification']['0'], {'potential_available': False})
        expected = [
            ('5', '1', 25, 500_000_000), ('3', '0.6', 33, 1_000_000_000),
            ('2', '0.4', 43, 1_750_000_000), ('1.5', '0.3', 50, 2_750_000_000),
        ]
        for level, values in enumerate(expected, 1):
            step = self.config['amplification'][str(level)]
            self.assertEqual(tuple(step[k] for k in ('base_success_percent',
                             'failure_bonus_percentage_points', 'pity_failures', 'meso_cost')), values)
            self.assertEqual((step['soul_ether_level'], step['soul_ether_count']), (level, 1))

    def test_tier_up_rates_pity_costs_and_miracle_precision(self):
        expected = {
            'rare': ('1.5000', '3.0000', 100, 20_000_000),
            'epic': ('0.5875', '1.1751', 256, 40_000_000),
            'unique': ('0.3322', '0.6645', 451, 65_000_000),
            'legendary': ('0', '0', None, 88_000_000),
        }
        for rank, values in expected.items():
            tier = self.config['potential'][rank]
            self.assertEqual(tuple(tier[k] for k in ('tier_up_percent', 'miracle_time_tier_up_percent',
                                                     'pity_failures', 'reroll_meso_cost')), values)

    def test_equal_values_preserve_prime_identity(self):
        options = self.config['options']
        self.assertEqual(options['normal:SPEED']['values'], options['rare:SPEED']['values'])
        for line in ('2', '3'):
            probabilities = self.config['potential']['rare']['lines'][line]['option_probabilities_percent']
            self.assertEqual(probabilities['normal:SPEED'], '10.8932')
            self.assertEqual(probabilities['rare:SPEED'], '0.1153')

    def test_amplification_values_and_fixed_recovery_options(self):
        options = self.config['options']
        for key, expected in {
            'rare:ATT_PCT': ['0.5', '1', '1.5', '2'],
            'legendary:ATT_PCT': ['2', '4', '6', '8'],
            'legendary:BOSS_DAMAGE_PCT': ['3', '6', '9', '12'],
            'epic:HP_RECOVERY_ON_ATTACK': ['53'] * 4,
            'unique:MP_RECOVERY_ON_ATTACK': ['95'] * 4,
        }.items():
            self.assertEqual([options[key]['values'][level]['amount'] for level in '1234'], expected)
        self.assertEqual(options['unique:MP_RECOVERY_ON_ATTACK']['values']['4']['trigger_chance_percent'], '15')

    def test_disclosed_rounding_is_preserved(self):
        line = self.config['potential']['rare']['lines']['2']
        self.assertEqual(sum(map(Decimal, line['rank_probabilities_percent'].values())), Decimal('100.00002'))
        self.assertEqual(line['option_probabilities_percent']['rare:ATT'], '0.07689')
        self.assertEqual(self.config['potential']['unique']['lines']['3']
                         ['option_probabilities_percent']['unique:STR'], '0.09120')

    def test_reject_corrupt_probability_total(self):
        self.config['potential']['rare']['lines']['1']['option_probabilities_percent']['rare:STR'] = '10.8824'
        with self.assertRaisesRegex(ValueError, 'Probability total'):
            validate_soul_config(self.config)

    def test_reject_wrong_rank_mass_even_when_total_unchanged(self):
        probabilities = self.config['potential']['rare']['lines']['2']['option_probabilities_percent']
        probabilities['normal:SPEED'] = '9.8932'
        probabilities['rare:SPEED'] = '1.1153'
        with self.assertRaisesRegex(ValueError, 'source rank'):
            validate_soul_config(self.config)

    def test_reject_missing_option_and_level(self):
        del self.config['options']['normal:SPEED']
        with self.assertRaisesRegex(ValueError, 'Incomplete option'):
            validate_soul_config(self.config)
        self.config = load_soul_config('KMS')
        del self.config['options']['legendary:ATT_PCT']['values']['4']
        with self.assertRaisesRegex(ValueError, 'Incomplete amplification'):
            validate_soul_config(self.config)

    def test_reject_missing_line_option(self):
        del self.config['potential']['rare']['lines']['2']['option_probabilities_percent']['rare:SPEED']
        with self.assertRaisesRegex(ValueError, 'Incomplete line options'):
            validate_soul_config(self.config)

    def test_reject_invalid_cost_and_numeric_probabilities(self):
        self.config['amplification']['1']['meso_cost'] = -1
        with self.assertRaisesRegex(ValueError, 'Invalid integer'):
            validate_soul_config(self.config)
        for value in (0.5875, 'NaN', '-1', '101'):
            config = load_soul_config('KMS')
            config['potential']['epic']['tier_up_percent'] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_soul_config(config)

    def test_region_is_explicit_and_loaded_settings_are_isolated(self):
        with self.assertRaisesRegex(ValueError, 'No verified Soul configuration'):
            load_soul_config('GMS')
        self.config['potential']['rare']['reroll_meso_cost'] = 1
        self.assertEqual(load_soul_config('KMS')['potential']['rare']['reroll_meso_cost'], 20_000_000)

    def test_importer_retains_duplicate_labels_and_probability_digits(self):
        table = ('<table><tr><td>이동속도 +1</td><td>10.8932%</td></tr>'
                 '<tr><td>이동속도 +1</td><td>0.1153%</td></tr>'
                 '<tr><td>공격력 +2</td><td>0.07689%</td></tr></table>')
        tables = parse_tables(table * 3)
        self.assertEqual(tables[1], [('이동속도 +1', '10.8932'), ('이동속도 +1', '0.1153'),
                                     ('공격력 +2', '0.07689')])
        self.assertEqual(parse_option('공격 시 3% 확률로 53의 HP 회복')[1]['trigger_chance_percent'], '3')
        with self.assertRaises(ValueError):
            parse_tables('<html>maintenance</html>')
        with self.assertRaises(ValueError):
            parse_option('unrecognized option')


if __name__ == '__main__':
    unittest.main()
