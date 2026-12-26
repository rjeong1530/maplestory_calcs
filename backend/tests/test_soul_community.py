"""Optional Mongo reporting: idempotency, valid histories and unbiased-rate inputs."""
from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4
from unittest.mock import patch, MagicMock
import os
import unittest

from fastapi.testclient import TestClient
from pymongo.errors import DuplicateKeyError, ServerSelectionTimeoutError

from backend.api.main import app
from backend.api import soul_community as community
from backend.calc.soul_amplification import SoulAmplificationEngine


class MemoryRuns:
    def __init__(self):
        self.rows = {}

    def find_one(self, query):
        return deepcopy(self.rows.get(query['_id']))

    def insert_one(self, row):
        ids = {attempt['request_id'] for run in self.rows.values() for attempt in run['attempts']}
        if row['_id'] in self.rows or row['attempts'][0]['request_id'] in ids:
            raise DuplicateKeyError('duplicate')
        self.rows[row['_id']] = deepcopy(row)

    def update_one(self, query, update):
        row = self.rows.get(query['_id'])
        if not row or any(row.get(k) != v for k, v in query.items() if k != 'attempts.request_id'):
            return SimpleNamespace(modified_count=0)
        incoming = update['$push']['attempts']
        if any(incoming['request_id'] == a['request_id'] for run in self.rows.values() for a in run['attempts']):
            raise DuplicateKeyError('duplicate')
        row['attempts'].append(deepcopy(incoming))
        row.update(update['$set'])
        return SimpleNamespace(modified_count=1)


class SoulCommunityTests(unittest.TestCase):
    def setUp(self):
        community.attempt_limiter.clients.clear()
        self.client = TestClient(app)
        self.storage = MemoryRuns()
        self.rules = community.amplification_rules()
        self.payload = {'contributor_id': str(uuid4()), 'run_id': str(uuid4()), 'request_id': str(uuid4()),
                        'region': 'KMS', 'ruleset_version': self.rules['ruleset_version'],
                        'target_level': 1, 'failed_attempts': 0, 'success': False, 'ether_price': 123}

    def post(self, payload=None):
        with patch.object(community, 'community_collection', return_value=self.storage):
            return self.client.post('/api/soul-amplification-attempts', json=payload or self.payload)

    def test_rules_and_calculator_work_without_mongo(self):
        with patch.dict(os.environ, {'MONGODB_URI': ''}), patch.object(community, '_stats_cache', None):
            self.assertEqual(self.client.get('/api/soul-amplification-rules').status_code, 200)
            result = self.client.post('/api/soul-amplification-estimate', json={
                'region': 'KMS', 'current_level': 0, 'target_level': 1, 'include_budget_distribution': True})
            self.assertEqual(result.status_code, 200)
            distribution = result.json()['budget_distribution']
            self.assertEqual(len(distribution['probabilities']), 161)
            self.assertEqual(distribution['probabilities'][-1], 1)
            self.assertEqual(self.client.get('/api/soul-amplification-community').status_code, 503)
        engine = SoulAmplificationEngine(0, 1, region='KMS')
        self.assertEqual(distribution['probabilities'][40], engine.probability_within_budget(40 * distribution['step_mesos']))

    def test_idempotent_report_and_server_derived_probability(self):
        self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.post().status_code, 200)
        run = self.storage.rows[self.payload['run_id']]
        self.assertEqual(len(run['attempts']), 1)
        self.assertEqual(run['attempts'][0]['expected_probability'], .05)
        self.assertEqual(run['attempts'][0]['total_cost'], 500_000_123)
        self.assertNotIn('ip', run)
        self.assertEqual(self.post({**self.payload, 'success': True}).status_code, 409)

    def test_contiguous_history_and_completed_lock(self):
        self.assertEqual(self.post().status_code, 200)
        out_of_order = {**self.payload, 'request_id': str(uuid4()), 'failed_attempts': 2}
        self.assertEqual(self.post(out_of_order).status_code, 409)
        success = {**self.payload, 'request_id': str(uuid4()), 'failed_attempts': 1, 'success': True}
        self.assertEqual(self.post(success).status_code, 200)
        self.assertEqual(self.post(success).status_code, 200)
        self.assertEqual(self.post({**success, 'request_id': str(uuid4())}).status_code, 409)
        run = self.storage.rows[self.payload['run_id']]
        self.assertTrue(run['completed'])
        self.assertEqual(len(run['attempts']), 2)
        self.assertAlmostEqual(run['attempts'][1]['expected_probability'], .06)

    def test_attempt_ids_are_unique_across_runs(self):
        self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.post({**self.payload, 'run_id': str(uuid4())}).status_code, 409)

    def test_partial_and_guaranteed_history(self):
        response = self.post({**self.payload, 'failed_attempts': 25, 'success': True})
        self.assertEqual(response.status_code, 200)
        row = self.storage.rows[self.payload['run_id']]
        self.assertEqual(row['first_failures'], 25)
        self.assertTrue(row['attempts'][0]['guaranteed'])
        self.assertEqual(row['attempts'][0]['expected_probability'], 1)

    def test_invalid_reports_rejected_before_storage(self):
        for change in [{'failed_attempts': 26}, {'failed_attempts': 25}, {'success': 1},
                       {'ruleset_version': 'old'}, {'region': 'GMS'}, {'target_level': 0},
                       {'ether_price': -1}, {'expected_probability': 1}, {'contributor_id': 'bad'}]:
            with self.subTest(change=change), patch.object(community, 'community_collection') as storage:
                response = self.client.post('/api/soul-amplification-attempts', json={**self.payload, **change})
                self.assertEqual(response.status_code, 422, response.text)
                storage.assert_not_called()

    def test_conflicting_identity_and_concurrent_update(self):
        self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.post({**self.payload, 'contributor_id': str(uuid4())}).status_code, 409)
        with patch.object(self.storage, 'update_one', return_value=SimpleNamespace(modified_count=0)):
            self.assertEqual(self.post({**self.payload, 'failed_attempts': 1, 'request_id': str(uuid4())}).status_code, 409)

    def test_database_errors_are_private(self):
        with patch.object(community, 'community_collection', side_effect=ServerSelectionTimeoutError('secret-password')):
            with self.assertLogs(community.logger, 'WARNING') as logs:
                response = self.client.post('/api/soul-amplification-attempts', json=self.payload)
            self.assertEqual(response.status_code, 503)
            self.assertNotIn('secret-password', response.text + str(logs.output))

    def test_basic_abuse_limit(self):
        for _ in range(60):
            self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.post().status_code, 429)

    def test_indexes_and_public_aggregate_only(self):
        storage = MagicMock()
        with patch.object(community, 'report_collection', return_value=storage), patch.object(community, '_indexes_ready', False):
            community.community_collection()
            community.community_collection()
        self.assertEqual(storage.create_index.call_count, 2)
        self.assertEqual(storage.create_index.call_args_list[0].kwargs, {'unique': True})
        self.assertEqual(self.client.get('/api/soul-amplification-attempts').status_code, 405)

    def test_pity_weighted_aggregates_and_completed_cohort(self):
        raw = {'contributors': [{'count': 2}], 'runs': [{'_id': 1, 'count': 3, 'partial': 1, 'in_progress': 1}],
               'attempts': [{'_id': {'stage': 1, 'pity': 0}, 'count': 2, 'successes': 1, 'expected': .1},
                            {'_id': {'stage': 1, 'pity': 25}, 'count': 1, 'successes': 1, 'expected': 1}],
               'completed': [{'_id': 1, 'count': 1, 'attempt_count': 1, 'attempt_count_squares': 1,
                              'enhancement': 500_000_000, 'enhancement_squares': 500_000_000**2,
                              'total': 500_000_123, 'total_squares': 500_000_123**2}]}
        result = community.summarize_statistics(raw, self.rules)
        self.assertAlmostEqual(result['expected_rate'], 1.1 / 3)
        self.assertNotAlmostEqual(result['expected_rate'], .05)
        self.assertEqual(result['unique_contributors'], 2)
        self.assertEqual(result['stages'][0]['completed_upgrades'], 2)
        self.assertEqual(result['stages'][0]['complete_histories'], 1)
        self.assertEqual(result['stages'][0]['averages']['total']['mean'], 500_000_123)
        self.assertIsNone(result['stages'][0]['averages']['total']['ci95'])
        lower, upper = result['observed_rate_ci95']
        self.assertLess(lower, result['observed_rate'])
        self.assertGreater(upper, result['observed_rate'])
        pipeline = community.statistics_pipeline(self.rules)
        self.assertEqual(pipeline[0]['$match']['ruleset_version'], self.rules['ruleset_version'])
        self.assertEqual(pipeline[1]['$facet']['completed'][0], {'$match': {'completed': True, 'first_failures': 0}})
        storage = MagicMock()
        storage.aggregate.return_value = [raw]
        with patch.object(community, 'community_collection', return_value=storage), patch.object(community, '_stats_cache', None):
            response = self.client.get('/api/soul-amplification-community')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['attempts'], 3)
            self.client.get('/api/soul-amplification-community')
            storage.aggregate.assert_called_once()

    def test_empty_samples_and_mean_intervals(self):
        empty = community.summarize_statistics({}, self.rules)
        self.assertIsNone(empty['observed_rate'])
        self.assertIsNone(empty['observed_rate_ci95'])
        self.assertEqual(len(empty['stages']), 4)
        mean = community.mean_summary(2, 4, 2 ** .5)
        self.assertEqual(mean['mean'], 2)
        self.assertLess(mean['ci95'][0], 2)
        self.assertGreater(mean['ci95'][1], 2)

    def test_large_equal_costs_have_zero_interval_width(self):
        mean = community.mean_summary(7, 7 * 1_000_000_500_000_000, 0)
        self.assertEqual(mean['ci95'], [mean['mean'], mean['mean']])
        group = community.statistics_pipeline(self.rules)[1]['$facet']['completed'][-1]['$group']
        self.assertEqual(group['total_sd'], {'$stdDevSamp': '$total'})
        self.assertNotIn('total_squares', group)
        # Squaring these costs and subtracting their squared mean loses a
        # one-meso spread; the database's stable standard deviation retains it.
        small_spread = community.mean_summary(2, 2 * 10**15 + 1, .5 ** .5)
        self.assertLess(small_spread['ci95'][0], small_spread['mean'])
        self.assertGreater(small_spread['ci95'][1], small_spread['mean'])


if __name__ == '__main__':
    unittest.main()
