"""Offline, region-explicit Soul configuration; percentages retain disclosure precision."""
from copy import deepcopy
from decimal import Decimal, InvalidOperation
from functools import lru_cache
import json
from pathlib import Path


REGIONAL_CONFIGS = {'KMS': Path(__file__).resolve().parents[1] / 'data' / 'soul_kms.json'}
RANKS = ('normal', 'rare', 'epic', 'unique', 'legendary')
STATS = {'STR', 'DEX', 'INT', 'LUK'}
PERCENT_TYPES = {f'{stat}_PCT' for stat in STATS} | {
    'MAX_HP_PCT', 'MAX_MP_PCT', 'ATT_PCT', 'MAGIC_ATT_PCT', 'CRIT_RATE_PCT', 'DAMAGE_PCT'}
OPTION_TYPES = {
    'normal': STATS | {'MAX_HP', 'MAX_MP', 'SPEED', 'JUMP', 'ATT', 'MAGIC_ATT', 'DEF'},
    'rare': STATS | {'MAX_HP', 'MAX_MP', 'SPEED', 'JUMP', 'ATT', 'MAGIC_ATT', 'DEF',
                     'ALL_STATS'} | PERCENT_TYPES,
    'epic': PERCENT_TYPES | {'ALL_STATS_PCT', 'HP_RECOVERY_ON_ATTACK',
                            'MP_RECOVERY_ON_ATTACK', 'IED_PCT'},
    'unique': STATS | PERCENT_TYPES | {'ALL_STATS_PCT', 'HP_RECOVERY_ON_ATTACK',
                                      'MP_RECOVERY_ON_ATTACK', 'IED_PCT', 'BOSS_DAMAGE_PCT'},
    'legendary': STATS | PERCENT_TYPES | {'ATT', 'MAGIC_ATT', 'ALL_STATS_PCT',
                                         'IED_PCT', 'BOSS_DAMAGE_PCT'},
}


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _decimal(value, maximum=None):
    _require(isinstance(value, str), 'Decimal values must be strings')
    try:
        number = Decimal(value)
    except InvalidOperation as exc:
        raise ValueError('Invalid decimal') from exc
    _require(number.is_finite() and number >= 0, 'Invalid nonnegative decimal')
    _require(maximum is None or number <= maximum, 'Decimal exceeds maximum')
    return number


def _rounding_error(values):
    # Half of the last published decimal place, in percentage points.
    return sum((Decimal(5).scaleb(_decimal(v).as_tuple().exponent - 1)
                for v in values), Decimal(0))


def _distribution(values):
    values = list(values)
    total = sum((_decimal(v, 100) for v in values), Decimal(0))
    _require(abs(total - 100) <= _rounding_error(values), 'Probability total is not 100%')


def _integer(value, minimum=0):
    _require(type(value) is int and value >= minimum, 'Invalid integer')


def validate_soul_config(config):
    """Reject incomplete options, invalid economics and totals beyond rounding error."""
    try:
        _require(config['schema_version'] == 1, 'Unsupported Soul schema')
        _require(bool(config['region']) and bool(config['sources']), 'Missing provenance')
        levels = config['amplification']
        _require(set(levels) == set('01234'), 'Amplification levels must be 0–4')
        _require(levels['0'] == {'potential_available': False}, 'Level 0 has no Soul Potential')
        for level in range(1, 5):
            step = levels[str(level)]
            _require(step['potential_available'] is True, 'Missing amplified potential')
            for field in ('base_success_percent', 'failure_bonus_percentage_points',
                          'published_gauge_increment_percent'):
                _require(_decimal(step[field], 100) > 0, 'Invalid amplification rate')
            for field in ('pity_failures', 'meso_cost', 'soul_ether_count'):
                _integer(step[field], 1)
            _require(step['soul_ether_level'] == level, 'Wrong Soul Ether level')
        options = config['options']
        expected = {f'{rank}:{effect}' for rank, effects in OPTION_TYPES.items() for effect in effects}
        _require(set(options) == expected, 'Incomplete option catalog')
        for option_id, option in options.items():
            _require(option_id == f"{option['source_rank']}:{option['effect']}", 'Invalid option identity')
            _require(set(option['values']) == set('01234'), 'Incomplete amplification values')
            _require(option['values']['0'] is None, 'Unamplified option must be absent')
            for level in '1234':
                value = option['values'][level]
                _require(_decimal(value['amount']) > 0 and bool(value['label_ko']), 'Invalid option value')
                if option['effect'].endswith('_ON_ATTACK'):
                    _require(_decimal(value['trigger_chance_percent'], 100) > 0, 'Invalid proc rate')
        _require(set(config['potential']) == set(RANKS[1:]), 'Missing potential ranks')
        for index, rank in enumerate(RANKS[1:], 1):
            tier = config['potential'][rank]
            _integer(tier['reroll_meso_cost'], 1)
            for field in ('tier_up_percent', 'miracle_time_tier_up_percent'):
                _decimal(tier[field], 100)
            _require(_decimal(tier['miracle_time_tier_up_percent']) >= _decimal(tier['tier_up_percent']),
                     'Miracle Time cannot reduce tier-up probability')
            if rank == 'legendary':
                _require(tier['next_rank'] is None and tier['pity_failures'] is None
                         and _decimal(tier['tier_up_percent']) == 0
                         and _decimal(tier['miracle_time_tier_up_percent']) == 0, 'Invalid maximum rank')
            else:
                _require(tier['next_rank'] == RANKS[index + 1], 'Invalid next rank')
                _integer(tier['pity_failures'], 1)
            _require(set(tier['lines']) == {'1', '2', '3'}, 'Expected three lines')
            for line_number, line in tier['lines'].items():
                ranks = {rank} if line_number == '1' else {rank, RANKS[index - 1]}
                _require(set(line['rank_probabilities_percent']) == ranks, 'Invalid line ranks')
                probabilities = line['option_probabilities_percent']
                _require(set(probabilities) == {key for key in expected if key.split(':')[0] in ranks},
                         'Incomplete line options')
                _distribution(line['rank_probabilities_percent'].values())
                _distribution(probabilities.values())
                for source_rank, probability in line['rank_probabilities_percent'].items():
                    group = [v for k, v in probabilities.items() if k.split(':')[0] == source_rank]
                    error = _rounding_error([probability, *group])
                    _require(abs(sum(map(Decimal, group)) - Decimal(probability)) <= error,
                             'Option probabilities disagree with source rank')
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValueError('Malformed Soul configuration') from exc


@lru_cache(maxsize=None)
def _load(region):
    if region not in REGIONAL_CONFIGS:
        raise ValueError(f'No verified Soul configuration for region {region!r}')
    config = json.loads(REGIONAL_CONFIGS[region].read_text(encoding='utf-8'))
    _require(config['region'] == region, 'Soul configuration region mismatch')
    validate_soul_config(config)
    return config


def load_soul_config(region):
    """Return an isolated configuration; never silently substitute KMS for GMS."""
    return deepcopy(_load(region))
