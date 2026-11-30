"""Verify policy search against the calculator's independent linear solver."""
import contextlib
import csv
import io
from itertools import product
import json
from pathlib import Path
import random
import tempfile
import unittest

from backend.calc.starforce_calculator import estimate_starforce
from backend.examples.starforce_strategies import (
    _candidates, _evaluate, _policy, _terms, analyze_all_policies, analyze_strategies, main,
)


class StarforceStrategyTests(unittest.TestCase):
    def test_report_baseline_is_full_mode_one_without_safeguards(self):
        report = analyze_strategies(200, 15, 22, 1_000_000_000)
        row = report['baseline']
        self.assertTrue(all(mode == 1 for mode in row['mode_by_star'].values()))
        self.assertFalse(any(row['safeguard_by_star'].values()))
        expected = estimate_starforce(200, 15, 22, shining_starforce_sunday=True,
                                      replacement_cost_mesos=1_000_000_000)
        self.assertAlmostEqual(row['total_cost_mesos'] / expected.expected_cost, 1, places=10)
        self.assertAlmostEqual(row['expected_spares'], expected.expected_booms)

    def test_shared_prefix_search_preserves_every_policy_and_tie_order(self):
        for start, target in ((0, 10), (17, 18), (0, 22), (22, 25)):
            terms = _terms(200, target)
            count = len(range(15, min(target, 22)))
            expected = [_evaluate(actions + (1,) * (7 - count), start, target, terms)
                        for actions in product(range(1, 5), repeat=count)]
            with self.subTest(start=start, target=target):
                self.assertEqual(_candidates(start, target, terms), expected)

    def test_published_frontier_matches_independent_solver(self):
        # Relative checks accommodate different floating-point operation orders
        # on large meso amounts; compare every displayed frontier policy.
        for start, target, value in ((0, 25, 1e9), (29, 30, 1e15)):
            report = analyze_strategies(250, start, target, value)
            for row in report['efficient_frontier'] + report['recommendations'] + [report['baseline']]:
                reference = estimate_starforce(250, start, target,
                    mode_by_star=row['mode_by_star'], safeguard_by_star=row['safeguard_by_star'],
                    shining_starforce_sunday=True, replacement_cost_mesos=value)
                for actual, expected in ((row['total_cost_mesos'], reference.expected_cost),
                        (row['expected_attempts'], reference.expected_attempts),
                        (row['expected_spares'], reference.expected_booms),
                        (row['expected_replacement_cost_mesos'], reference.expected_replacement_cost)):
                    if expected:
                        self.assertAlmostEqual(actual / expected, 1, places=8)
                    else:
                        self.assertEqual(actual, 0)

    def test_fast_search_matches_calculator_including_recovery_below_start(self):
        rng = random.Random(123)
        for level, start, target in ((150, 0, 17), (200, 17, 22), (250, 22, 25), (200, 29, 30)):
            terms = _terms(level, target)
            policies = [(1,) * 7, (4,) * 7] + [tuple(rng.randint(1, 4) for _ in range(7)) for _ in range(12)]
            for choices in policies:
                with self.subTest(level=level, start=start, target=target, choices=choices):
                    row = _evaluate(choices, start, target, terms)
                    expected = estimate_starforce(level, start, target, **_policy(choices),
                        shining_starforce_sunday=True, mvp_rank='none')
                    for value, reference in ((row['enhancement_cost_mesos'], expected.expected_cost),
                                             (row['expected_spares'], expected.expected_booms),
                                             (row['expected_attempts'], expected.expected_attempts)):
                        self.assertAlmostEqual(value / reference, 1, places=8) if reference else self.assertEqual(value, 0)

    def test_recommended_policies_match_calculator_estimates(self):
        value = 5_000_000_000
        report = analyze_strategies(200, 17, 18, value)
        self.assertEqual(report['assumptions']['policies_evaluated'], 64)
        profiles = [
            ('Cheapest', (1, 1, 1, 1, 1, 1, 1)),
            ('Best budget value', (1, 1, 2, 1, 1, 1, 1)),
            ('Moderate protection', (2, 2, 3, 1, 1, 3, 3)),
            ('Strong protection', (3, 3, 3, 1, 1, 4, 4)),
        ]
        self.assertEqual([row['name'] for row in report['recommendations']],
                         [name for name, _ in profiles])
        for row, (_, choices) in zip(report['recommendations'], profiles):
            expected_policy = _policy(choices)
            self.assertEqual(row['mode_by_star'], expected_policy['mode_by_star'])
            self.assertEqual(row['safeguard_by_star'], expected_policy['safeguard_by_star'])
            expected = estimate_starforce(200, 17, 18, **expected_policy,
                shining_starforce_sunday=True, mvp_rank='none', replacement_cost_mesos=value)
            self.assertAlmostEqual(row['total_cost_mesos'] / expected.expected_cost, 1, places=8)
            self.assertAlmostEqual(row['expected_spares'] / expected.expected_booms, 1, places=8)
            self.assertAlmostEqual(row['expected_attempts'] / expected.expected_attempts, 1, places=8)

    def test_presets_frontier_and_spare_valuation(self):
        report = analyze_strategies(200, 15, 22, 1_000_000_000)
        zero_spare_value = analyze_strategies(200, 15, 22, 0)
        profiles = [
            ('Cheapest', (1, 1, 1, 1, 1, 1, 1), 15.60, 3.816),
            ('Best budget value', (1, 1, 2, 1, 1, 1, 1), 16.20, 3.395),
            ('Moderate protection', (2, 2, 3, 1, 1, 3, 3), 21.30, 1.977),
            ('Strong protection', (3, 3, 3, 1, 1, 4, 4), 28.32, 0.979),
        ]
        self.assertTrue(report['assumptions']['shining_starforce_sunday'])
        self.assertEqual(report['assumptions']['mvp_rank'], 'none')
        self.assertEqual(report['assumptions']['policies_evaluated'], 16384)
        self.assertEqual([row['name'] for row in report['recommendations']],
                         [name for name, *_ in profiles])
        policies = [
            (tuple(sorted(row['mode_by_star'].items())),
             tuple(sorted(row['safeguard_by_star'].items())))
            for row in report['scenarios']
        ]
        self.assertEqual(len(policies), len(set(policies)))
        self.assertEqual(len(report['scenarios']), 4)
        self.assertEqual([row['name'] for row in report['scenarios']],
                         [name for name, *_ in profiles])
        self.assertTrue(all(row['on_efficient_frontier'] for row in report['scenarios']))
        for row, expected, zero_expected in zip(
                report['recommendations'], profiles, zero_spare_value['recommendations']):
            name, choices, expected_mesos_b, expected_booms = expected
            expected_policy = _policy(choices)
            self.assertEqual(row['mode_by_star'], expected_policy['mode_by_star'])
            self.assertEqual(row['safeguard_by_star'], expected_policy['safeguard_by_star'])
            self.assertAlmostEqual(row['enhancement_cost_mesos'] / 1e9, expected_mesos_b, places=2)
            self.assertAlmostEqual(row['expected_spares'], expected_booms, places=3)
            self.assertAlmostEqual(zero_expected['total_cost_mesos'], zero_expected['enhancement_cost_mesos'])
            self.assertAlmostEqual(zero_expected['expected_spares'], row['expected_spares'])
            self.assertEqual(row['name'], name)
        frontier = report['efficient_frontier']
        self.assertTrue(all(row['on_efficient_frontier'] for row in frontier))
        for previous, current in zip(frontier, frontier[1:]):
            self.assertGreater(current['enhancement_cost_mesos'], previous['enhancement_cost_mesos'])
            self.assertLess(current['expected_spares'], previous['expected_spares'])
        for row in report['scenarios'] + report['recommendations'] + frontier:
            self.assertAlmostEqual(row['total_cost_mesos'], row['enhancement_cost_mesos'] + 1e9 * row['expected_spares'])

    def test_short_ranges_and_invalid_inputs(self):
        report = analyze_strategies(150, 0, 10, 0)
        self.assertEqual(report['assumptions']['policies_evaluated'], 1)
        self.assertEqual(len(report['efficient_frontier']), 1)
        self.assertTrue(all(row['expected_spares'] == 0 for row in report['scenarios']))
        self.assertEqual(
            [row['name'] for row in report['recommendations']],
            ['Cheapest', 'Best budget value', 'Moderate protection', 'Strong protection'],
        )
        for args in ((0, 0, 22, 0), (200, 22, 22, 0), (200, 0, 31, 0),
                     (200, 0, 22, -1), (200, 0, 22, float('inf')), (200, 0, 22, True)):
            with self.assertRaises(ValueError):
                analyze_strategies(*args)

    def test_cli_exports_machine_readable_reports(self):
        with tempfile.TemporaryDirectory() as directory:
            json_path = Path(directory) / 'report.json'
            all_policies_path = Path(directory) / 'all-policies.json'
            csv_path = Path(directory) / 'report.csv'
            with contextlib.redirect_stdout(io.StringIO()) as output:
                main(['--start', '15', '--target', '17', '--spare-value', '0',
                      '--json', str(json_path), '--all-policies-json', str(all_policies_path),
                      '--csv', str(csv_path)])
            report = json.loads(json_path.read_text(encoding='utf-8'))
            full_report = json.loads(all_policies_path.read_text(encoding='utf-8'))
            with csv_path.open(encoding='utf-8', newline='') as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(len(rows), sum(len(report[key]) for key in
                             ('scenarios', 'recommendations', 'efficient_frontier')))
            self.assertIn('Shining Star Force | MVP: none', output.getvalue())
            self.assertEqual(report['assumptions']['spare_value_mesos'], 0)
            self.assertNotIn('all_policies', report)
            self.assertEqual(len(full_report['all_policies']), 16)
            self.assertEqual(full_report['assumptions']['policies_evaluated'], 16)
            self.assertEqual(
                [row['policy_id'] for row in full_report['all_policies']],
                list(range(1, 17)),
            )
            self.assertTrue(all(
                row['expected_booms'] == row['expected_spares']
                and 'enhancement_cost_mesos' in row
                and 'total_cost_mesos' in row
                and isinstance(row['on_efficient_frontier'], bool)
                for row in full_report['all_policies']
            ))
            self.assertEqual(len(analyze_all_policies(200, 15, 17, 0)['all_policies']), 16)


if __name__ == '__main__':
    unittest.main()
