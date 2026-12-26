"""Optional, self-reported Soul attempts, isolated from theoretical calculations."""
from datetime import datetime, timezone
from functools import lru_cache
from math import sqrt
from threading import Lock
from time import monotonic
from typing import Literal
from uuid import UUID
import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pymongo.errors import DuplicateKeyError, PyMongoError

from backend.api.bug_reports import report_collection
from backend.api.limits import CalculationLimiter, calculation_slot
from backend.calc.soul_amplification import estimate_soul_amplification, stage_attempt_distribution
from backend.calc.soul_configuration import load_soul_config


router = APIRouter()
logger = logging.getLogger(__name__)
_index_lock = Lock()
_indexes_ready = False
_stats_lock = Lock()
_stats_cache = None
attempt_limiter = CalculationLimiter(concurrent=2, per_minute=60)


async def attempt_limit(request: Request):
    async with attempt_limiter.admit(request.client.host if request.client else 'unknown', request.is_disconnected):
        yield


@lru_cache(maxsize=1)
def amplification_rules():
    config = load_soul_config('KMS')
    stages = {}
    for level in range(1, 5):
        step = config['amplification'][str(level)]
        stages[str(level)] = {**step, 'success_probabilities': [
            stage_attempt_distribution(level, count, region='KMS')[1]
            for count in range(step['pity_failures'] + 1)],
            'expected_attempts': estimate_soul_amplification(level - 1, level, region='KMS')
                                 ['statistics']['attempts']['mean']}
    return {'region': 'KMS', 'ruleset_version': config['amplification_ruleset_version'], 'stages': stages}


@router.get('/api/soul-amplification-rules')
def rules_endpoint():
    return amplification_rules()


def community_collection():
    global _indexes_ready
    try:
        collection = report_collection('soul_amplification_runs')
    except HTTPException as error:
        if error.status_code == 503:
            raise HTTPException(503, 'Community reporting is unavailable. Soul calculations remain available.') from None
        raise
    with _index_lock:
        if not _indexes_ready:
            collection.create_index('attempts.request_id', unique=True)
            collection.create_index([('region', 1), ('ruleset_version', 1)])
            _indexes_ready = True
    return collection


class AttemptReport(BaseModel):
    model_config = ConfigDict(extra='forbid')
    contributor_id: UUID
    run_id: UUID
    request_id: UUID
    region: Literal['KMS']
    ruleset_version: str = Field(max_length=80)
    target_level: int = Field(ge=1, le=4, strict=True)
    failed_attempts: int = Field(ge=0, le=50, strict=True)
    success: bool = Field(strict=True)
    ether_price: int = Field(ge=0, le=10**15, strict=True)

    @model_validator(mode='after')
    def valid_stage(self):
        rules = amplification_rules()
        stage = rules['stages'][str(self.target_level)]
        if self.ruleset_version != rules['ruleset_version']:
            raise ValueError('Ruleset changed. Reload before reporting an attempt.')
        if self.failed_attempts > stage['pity_failures']:
            raise ValueError('Failed attempts exceed this stage’s pity threshold.')
        if self.failed_attempts == stage['pity_failures'] and not self.success:
            raise ValueError('A guaranteed pity attempt cannot fail.')
        return self


def record_attempt(collection, report):
    rules = amplification_rules()
    stage = rules['stages'][str(report.target_level)]
    guaranteed = report.failed_attempts == stage['pity_failures']
    attempt = {'request_id': str(report.request_id), 'failed_attempts': report.failed_attempts,
               'success': report.success, 'expected_probability': stage['success_probabilities'][report.failed_attempts],
               'guaranteed': guaranteed, 'ether_price': report.ether_price,
               'enhancement_cost': stage['meso_cost'],
               'total_cost': stage['meso_cost'] + report.ether_price * stage['soul_ether_count']}
    identity = {'contributor_id': str(report.contributor_id), 'region': report.region,
                'ruleset_version': report.ruleset_version, 'target_level': report.target_level}
    run_id = str(report.run_id)
    now = datetime.now(timezone.utc)
    existing = collection.find_one({'_id': run_id})
    if existing is None:
        document = {'_id': run_id, **identity, 'first_failures': report.failed_attempts,
                    'next_failures': report.failed_attempts + int(not report.success),
                    'completed': report.success, 'attempts': [{**attempt, 'recorded_at': now}], 'created_at': now}
        try:
            collection.insert_one(document)
            return {'status': 'saved', 'request_id': attempt['request_id'], 'completed': report.success}
        except DuplicateKeyError:
            existing = collection.find_one({'_id': run_id})
            if existing is None:
                raise HTTPException(409, 'This attempt ID has already been recorded.') from None
    if any(existing.get(key) != value for key, value in identity.items()):
        raise HTTPException(409, 'Upgrade history does not match this report.')
    previous = next((row for row in existing['attempts'] if row['request_id'] == attempt['request_id']), None)
    if previous is not None:
        if any(previous.get(key) != value for key, value in attempt.items()):
            raise HTTPException(409, 'This attempt ID is already used for a different report.')
        return {'status': 'saved', 'request_id': attempt['request_id'], 'completed': previous['success']}
    if existing['completed'] or existing['next_failures'] != report.failed_attempts:
        raise HTTPException(409, 'This history is complete or the failure count is out of sequence.')
    try:
        updated = collection.update_one(
            {'_id': run_id, **identity, 'completed': False, 'next_failures': report.failed_attempts,
             'attempts.request_id': {'$ne': attempt['request_id']}},
            {'$push': {'attempts': {**attempt, 'recorded_at': now}},
             '$set': {'completed': report.success, 'next_failures': report.failed_attempts + int(not report.success)}})
    except DuplicateKeyError:
        raise HTTPException(409, 'This attempt ID has already been recorded.') from None
    if updated.modified_count != 1:
        # Concurrent identical retry: re-read and resolve through the idempotency checks.
        refreshed = collection.find_one({'_id': run_id})
        saved = next((row for row in (refreshed or {}).get('attempts', [])
                      if row['request_id'] == attempt['request_id']), None)
        if saved is None or any(saved.get(key) != value for key, value in attempt.items()):
            raise HTTPException(409, 'Another report updated this history. Reload before continuing.')
    return {'status': 'saved', 'request_id': attempt['request_id'], 'completed': report.success}


@router.post('/api/soul-amplification-attempts', dependencies=[Depends(attempt_limit)])
def submit_attempt(report: AttemptReport):
    try:
        return record_attempt(community_collection(), report)
    except PyMongoError as error:
        logger.warning('Soul community storage failed (%s)', type(error).__name__)
        raise HTTPException(503, 'Could not confirm the attempt was saved. Retry the same submission.') from None


def wilson(successes, count):
    if not count:
        return None
    z = 1.959963984540054
    rate = successes / count
    denominator = 1 + z * z / count
    center = (rate + z * z / (2 * count)) / denominator
    margin = z * sqrt(rate * (1 - rate) / count + z * z / (4 * count * count)) / denominator
    return [max(0.0, center - margin), min(1.0, center + margin)]


def rate_summary(row):
    count, successes = row.get('count', 0), row.get('successes', 0)
    return {'attempts': count, 'successes': successes, 'failures': count - successes,
            'observed_rate': successes / count if count else None,
            'expected_rate': row.get('expected', 0) / count if count else None,
            'observed_rate_ci95': wilson(successes, count)}


def mean_summary(count, total, sample_standard_deviation):
    if not count:
        return {'mean': None, 'ci95': None, 'sample_size': 0}
    mean = total / count
    margin = (1.959963984540054 * sample_standard_deviation / sqrt(count)
              if count > 1 and sample_standard_deviation is not None else None)
    return {'mean': mean, 'ci95': None if margin is None else [max(0, mean - margin), mean + margin], 'sample_size': count}


def statistics_pipeline(rules):
    completed_group = {'_id': '$target_level', 'count': {'$sum': 1}}
    for field in ('attempt_count', 'enhancement', 'total'):
        completed_group[field] = {'$sum': '$' + field}
        completed_group[field + '_sd'] = {'$stdDevSamp': '$' + field}
    return [
        {'$match': {'region': rules['region'], 'ruleset_version': rules['ruleset_version']}},
        {'$facet': {
            'contributors': [{'$group': {'_id': '$contributor_id'}}, {'$count': 'count'}],
            'runs': [{'$group': {'_id': '$target_level', 'count': {'$sum': 1},
                                 'partial': {'$sum': {'$cond': [{'$gt': ['$first_failures', 0]}, 1, 0]}},
                                 'in_progress': {'$sum': {'$cond': ['$completed', 0, 1]}}}}],
            'attempts': [{'$unwind': '$attempts'}, {'$group': {
                '_id': {'stage': '$target_level', 'pity': '$attempts.failed_attempts'},
                'count': {'$sum': 1}, 'successes': {'$sum': {'$cond': ['$attempts.success', 1, 0]}},
                'expected': {'$sum': '$attempts.expected_probability'}}}],
            'completed': [{'$match': {'completed': True, 'first_failures': 0}},
                          {'$project': {'target_level': 1, 'attempt_count': {'$size': '$attempts'},
                                        'enhancement': {'$sum': '$attempts.enhancement_cost'},
                                        'total': {'$sum': '$attempts.total_cost'}}}, {'$group': completed_group}],
        }},
    ]


def summarize_statistics(raw, rules):
    stages, overall = [], {'count': 0, 'successes': 0, 'expected': 0}
    for level in range(1, 5):
        bins = sorted((row for row in raw.get('attempts', []) if row['_id']['stage'] == level),
                      key=lambda row: row['_id']['pity'])
        total = {key: sum(row[key] for row in bins) for key in overall}
        for key in overall:
            overall[key] += total[key]
        completed = next((row for row in raw.get('completed', []) if row['_id'] == level), {})
        runs = next((row for row in raw.get('runs', []) if row['_id'] == level), {})
        stage = rules['stages'][str(level)]
        averages = {field: mean_summary(completed.get('count', 0), completed.get(field, 0),
                                        completed.get(field + '_sd'))
                    for field in ('attempt_count', 'enhancement', 'total')}
        stages.append({'target_level': level, **rate_summary(total), 'completed_upgrades': total['successes'],
                       'complete_histories': completed.get('count', 0),
                       'partial_histories': runs.get('partial', 0), 'in_progress': runs.get('in_progress', 0),
                       'averages': averages, 'expected_attempts': stage['expected_attempts'],
                       'expected_enhancement_cost': stage['expected_attempts'] * stage['meso_cost'],
                       'by_pity': [{'failed_attempts': row['_id']['pity'], **rate_summary(row)} for row in bins]})
    return {'region': rules['region'], 'ruleset_version': rules['ruleset_version'], 'self_reported': True,
            'unique_contributors': sum(row['count'] for row in raw.get('contributors', [])),
            **rate_summary(overall), 'stages': stages, 'cache_seconds': 30,
            'generated_at': datetime.now(timezone.utc).isoformat()}


@router.get('/api/soul-amplification-community', dependencies=[Depends(calculation_slot)])
def community_statistics():
    global _stats_cache
    with _stats_lock:
        if _stats_cache is not None and monotonic() - _stats_cache[0] < 30:
            return _stats_cache[1]
        rules = amplification_rules()
        try:
            rows = list(community_collection().aggregate(statistics_pipeline(rules), maxTimeMS=5000))
        except PyMongoError as error:
            logger.warning('Soul community statistics failed (%s)', type(error).__name__)
            raise HTTPException(503, 'Community statistics are temporarily unavailable.') from None
        result = summarize_statistics(rows[0] if rows else {}, rules)
        _stats_cache = (monotonic(), result)
        return result
