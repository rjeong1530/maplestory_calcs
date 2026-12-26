"""Soul endpoint contracts and validation, using the same service as planners."""
import unittest

from fastapi.testclient import TestClient

from backend.api.main import app
from backend.calc.soul_amplification import estimate_soul_amplification


class SoulAmplificationApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.payload = {'region': 'KMS', 'current_level': 0, 'target_level': 2,
                        'ether_prices': {'1': 7, '2': 11}}

    def test_estimate_matches_direct_service(self):
        response = self.client.post('/api/soul-amplification-estimate', json={**self.payload, 'budget': 1_500_000_018})
        self.assertEqual(response.status_code, 200, response.text)
        expected = estimate_soul_amplification(0, 2, region='KMS', ether_prices={1: 7, 2: 11}, budget=1_500_000_018)
        self.assertEqual(response.json()['statistics'], expected['statistics'])
        self.assertEqual(response.json()['probability_within_budget'], .0015)
        self.assertEqual(response.json()['attempt_distribution'][-1]['cumulative_probability'], 1)

    def test_pity_boundary_http(self):
        payload = {**self.payload, 'target_level': 1, 'failed_attempts': 25, 'budget': 500_000_007}
        result = self.client.post('/api/soul-amplification-estimate', json=payload).json()
        self.assertEqual(result['current_success_probability'], 1)
        self.assertEqual(result['probability_within_budget'], 1)
        self.assertEqual(result['expected_material_consumption']['1'], 1)
        self.assertEqual(result['statistics']['total_cost']['median'], 500_000_007)

    def test_completed_target_http(self):
        response = self.client.post('/api/soul-amplification-estimate', json={
            'region': 'KMS', 'current_level': 4, 'target_level': 4, 'budget': 0, 'attempt_limit': 0})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['probability_within_attempts'], 1)

    def test_distribution_pagination(self):
        payload = {**self.payload, 'metric': 'total_cost', 'limit': 3}
        first = self.client.post('/api/soul-amplification-distribution', json=payload)
        self.assertEqual(first.status_code, 200, first.text)
        page = first.json()
        self.assertEqual(len(page['rows']), 3)
        self.assertEqual(page['next_after_value'], page['rows'][-1]['value'])
        second = self.client.post('/api/soul-amplification-distribution', json={
            **payload, 'after_value': page['next_after_value']}).json()
        self.assertGreater(second['rows'][0]['value'], page['next_after_value'])
        self.assertGreater(second['rows'][0]['cumulative_probability'], page['rows'][-1]['cumulative_probability'])

    def test_reject_invalid_and_unverified_inputs(self):
        for override in [dict(region='GMS'), dict(current_level=True), dict(target_level=5),
                         dict(target_level=-1), dict(current_level=3), dict(failed_attempts=26),
                         dict(failed_attempts=1.5), dict(budget=-1), dict(budget=True),
                         dict(attempt_limit=-1), dict(ether_prices={'1': '7'}),
                         dict(ether_prices={'1': -1}), dict(ether_prices={'0': 1}),
                         dict(ether_prices={'1': 10**15 + 1}), dict(extra_field=1)]:
            with self.subTest(override=override):
                response = self.client.post('/api/soul-amplification-estimate', json={**self.payload, **override})
                self.assertEqual(response.status_code, 422, response.text)
        missing_region = dict(self.payload)
        del missing_region['region']
        self.assertEqual(self.client.post('/api/soul-amplification-estimate', json=missing_region).status_code, 422)

    def test_reject_invalid_distribution_requests(self):
        for override in [dict(limit=1001), dict(limit=0), dict(after_value=-1), dict(metric='unknown')]:
            response = self.client.post('/api/soul-amplification-distribution', json={**self.payload, **override})
            self.assertEqual(response.status_code, 422, response.text)


if __name__ == '__main__':
    unittest.main()
