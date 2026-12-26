"""Soul Potential HTTP contract and direct-service parity."""
import unittest

from fastapi.testclient import TestClient

from backend.api.main import app
from backend.calc.soul_potential import estimate_soul_potential, estimate_soul_tier_up


class SoulPotentialApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.tier = {'region': 'KMS', 'current_rank': 'rare', 'target_rank': 'legendary'}
        self.roll = {'region': 'KMS', 'rank': 'legendary', 'amplification_level': 4,
                     'target': {'minimum_totals': {'ATT_PCT': 16}}}

    def test_tier_up_direct_service_parity(self):
        payload = {**self.tier, 'miracle_time': True, 'pity_count': 99, 'budget': 10_000_000_000}
        response = self.client.post('/api/soul-potential-tier-up', json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), estimate_soul_tier_up(**payload))

    def test_option_catalog_covers_ranks_stages_and_stable_ids(self):
        response = self.client.get('/api/soul-potential-options?region=KMS')
        self.assertEqual(response.status_code, 200)
        catalog = response.json()
        self.assertEqual(catalog['ranks'], ['rare', 'epic', 'unique', 'legendary'])
        self.assertEqual(catalog['amplification_levels'], [1, 2, 3, 4])
        self.assertEqual(len(catalog['options']), 85)
        option = catalog['options']['legendary:ATT_PCT']
        self.assertEqual(option['values']['1']['amount'], '2')
        self.assertEqual(option['values']['4']['amount'], '8')
        self.assertEqual(catalog['tiers']['unique']['miracle_time_tier_up_percent'], '0.6645')
        for rank, pools in catalog['line_pools'].items():
            self.assertEqual(len(pools), 3)
            for pool in pools:
                self.assertAlmostEqual(sum(o['probability'] for o in pool), 1)
                self.assertTrue(all(o['prime'] == (o['source_rank'] == rank) for o in pool))
                self.assertTrue(all('amount' not in o for o in pool))
        self.assertEqual(self.client.get('/api/soul-potential-options?region=GMS').status_code, 422)

    def test_matching_preview_is_backend_generated_and_impossible_is_empty(self):
        response = self.client.post('/api/soul-potential-roll', json=self.roll)
        result = response.json()
        catalog = self.client.get('/api/soul-potential-options').json()
        ids = result['example_lines']
        self.assertEqual(len(ids), 3)
        self.assertGreaterEqual(sum(float(catalog['options'][key]['values']['4']['amount'])
                                    for key in ids if key.endswith(':ATT_PCT')), 16)
        impossible = self.client.post('/api/soul-potential-roll', json={
            **self.roll, 'target': {'minimum_totals': {'ATT_PCT': 1000}}}).json()
        self.assertIsNone(impossible['example_lines'])

    def test_tier_up_pity_and_completed_target(self):
        payload = {**self.tier, 'current_rank': 'unique', 'pity_count': 451, 'budget': 65_000_000}
        result = self.client.post('/api/soul-potential-tier-up', json=payload).json()
        self.assertEqual(result['costs']['median'], 65_000_000)
        self.assertEqual(result['probability_within_budget'], 1)
        response = self.client.post('/api/soul-potential-tier-up', json={
            **self.tier, 'current_rank': 'legendary', 'budget': 0})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['costs']['mean'], 0)

    def test_rolling_direct_service_parity_and_approximation_metadata(self):
        payload = {**self.roll, 'budget': 88_000_000,
                   'current_lines': ['legendary:STR', 'unique:STR', 'unique:STR']}
        response = self.client.post('/api/soul-potential-roll', json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), estimate_soul_potential(**payload))
        self.assertTrue(response.json()['model']['approximation_used'])
        self.assertFalse(response.json()['model']['budget_probability_approximate'])

    def test_ordered_wildcard_and_unordered_lines(self):
        for target in [{'lines': [None, {'effect': 'ATT_PCT', 'prime': False}, None]},
                       {'lines': [{'effect': 'ATT_PCT'}, {'effect': 'ATT_PCT'}], 'order': 'unordered'},
                       {'minimum_totals': {'MAIN_STAT_PCT': 12, 'BOSS_DAMAGE_PCT': 8}, 'main_stat': 'STR'}]:
            payload = {**self.roll, 'target': target}
            response = self.client.post('/api/soul-potential-roll', json=payload)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['target_probability'], estimate_soul_potential(**payload)['target_probability'])

    def test_unreachable_target_serializes_without_infinity(self):
        response = self.client.post('/api/soul-potential-roll', json={
            **self.roll, 'target': {'minimum_totals': {'ATT_PCT': 1000}}, 'budget': 10**15})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()['costs']['mean'])
        self.assertIsNone(response.json()['rerolls']['p99'])
        self.assertEqual(response.json()['probability_within_budget'], 0)

    def test_invalid_tier_inputs(self):
        for overrides in [dict(region='GMS'), dict(current_rank='normal'), dict(pity_count=101),
                          dict(pity_count=True), dict(pity_count=-1), dict(miracle_time=1),
                          dict(current_rank='legendary', target_rank='rare'), dict(budget=-1),
                          dict(budget=1.5), dict(extra=1)]:
            with self.subTest(overrides=overrides):
                response = self.client.post('/api/soul-potential-tier-up', json={**self.tier, **overrides})
                self.assertEqual(response.status_code, 422, response.text)

    def test_invalid_rolling_inputs(self):
        for overrides in [dict(region='GMS'), dict(amplification_level=0), dict(amplification_level=5),
                          dict(amplification_level=True), dict(rank='normal'), dict(target={}),
                          dict(target={'minimum_totals': {'ATT_PCT': -1}}),
                          dict(target={'minimum_totals': {'ATT_PCT': '8'}}),
                          dict(target={'minimum_totals': {'UNKNOWN': 1}}),
                          dict(target={'minimum_totals': {'MAIN_STAT_PCT': 8}}),
                          dict(target={'lines': [{'option_id': 'unknown'}]}),
                          dict(target={'lines': [{'prime': 1}]}),
                          dict(target={'lines': [None] * 4}), dict(budget=True), dict(budget=10**31),
                          dict(current_lines=['unique:ATT_PCT'] * 3)]:
            with self.subTest(overrides=overrides):
                response = self.client.post('/api/soul-potential-roll', json={**self.roll, **overrides})
                self.assertEqual(response.status_code, 422, response.text)
        missing_region = dict(self.roll)
        del missing_region['region']
        self.assertEqual(self.client.post('/api/soul-potential-roll', json=missing_region).status_code, 422)


if __name__ == '__main__':
    unittest.main()
