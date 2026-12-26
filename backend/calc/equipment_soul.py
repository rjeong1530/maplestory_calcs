"""Region-explicit equipment Soul validation, stats and progression bundles."""
from collections import Counter
from copy import deepcopy
from functools import lru_cache
import json
from math import fsum, prod

from backend.calc.soul_configuration import load_soul_config
from backend.calc.soul_amplification import SoulAmplificationEngine, _integer
from backend.calc.soul_potential import SoulPotentialEngine, NoRepeatHittingTime, estimate_soul_tier_up


def validate_equipment_soul(item):
    soul = item.get('soul')
    if soul is None:
        return
    config = load_soul_config(soul.get('region'))
    if (item['equipment_type'] != 'weapon' or item['slot'] != 'weapon'
            or item['equipment_level'] < config['mechanics']['minimum_weapon_level']
            or item.get('time_limited', False)
            or soul.get('magnificent') is not True):
        raise ValueError('Soul progression requires a permanent level-200+ Magnificent Soul weapon.')
    if item['name'].startswith(('Genesis ', 'Sealed Genesis ')) and soul.get('genesis_liberated') is not True:
        raise ValueError('Confirm the Genesis second liberation quest before enabling Soul progression.')
    level = soul.get('amplification', 0)
    _integer(level, 'amplification', 0, 4)
    rank = soul.get('rank', 'rare')
    if rank not in config['potential']:
        raise ValueError('Invalid Soul rank.')
    _integer(soul.get('amplification_pity', 0), 'amplification_pity', 0,
             config['amplification'].get(str(level + 1), {}).get('pity_failures', 0))
    _integer(soul.get('tier_up_pity', 0), 'tier_up_pity', 0,
             (config['potential'][rank]['pity_failures'] or 0) if level else 0)
    lines = soul.get('lines', [])
    if not isinstance(lines, list) or len(lines) not in (0, 3):
        raise ValueError('Record all three ordered Soul lines or leave all unrecorded.')
    if not level and (lines or rank != 'rare'):
        raise ValueError('Unamplified souls cannot have potential lines or an upgraded rank.')
    pools = config['potential'][rank]['lines']
    for index, line in enumerate(lines):
        option = config['options'].get(line.get('option_id'))
        if (option is None or option['source_rank'] != line.get('source_rank')
                or line['option_id'] not in pools[str(index + 1)]['option_probabilities_percent']):
            raise ValueError('Invalid ordered Soul option identity or line rank.')
    SoulAmplificationEngine(level, level, region=soul['region'], ether_prices=soul.get('ether_prices', {}))
    if type(soul.get('miracle_time', False)) is not bool:
        raise ValueError('miracle_time must be boolean.')
    effects = {option['effect'] for option in config['options'].values()}
    legacy = soul.get('magnificent_stats', [])
    if not isinstance(legacy, list) or len(legacy) > 3:
        raise ValueError('Invalid Magnificent Soul stats.')
    for line in legacy:
        if line.get('effect') not in effects or type(line.get('value')) not in (int, float) or not 0 <= line['value'] <= 100000:
            raise ValueError('Invalid Magnificent Soul stat.')
        if line['effect'] == 'IED_PCT' and line['value'] > 100:
            raise ValueError('IED must not exceed 100%.')


def combine_soul_stats(lines):
    """All-stat expands once; IED sources combine multiplicatively, not additively."""
    totals = {}
    for line in lines:
        effect, value = line['effect'], float(line.get('value', line.get('amount', 0)))
        effects = [stat + ('_PCT' if effect.endswith('_PCT') else '') for stat in ('STR', 'DEX', 'INT', 'LUK')] if effect in ('ALL_STATS', 'ALL_STATS_PCT') else [effect]
        for key in effects:
            totals[key] = (100 * (1 - (1 - totals.get(key, 0) / 100) * (1 - value / 100))
                           if key == 'IED_PCT' else totals.get(key, 0) + value)
    return totals


def equipment_soul_stats(soul, *, include_magnificent=True):
    if not soul:
        return {}
    config = load_soul_config(soul['region'])
    lines = list(soul.get('magnificent_stats', [])) if include_magnificent else []
    if soul.get('amplification', 0):
        for line in soul.get('lines', []):
            option = config['options'][line['option_id']]
            lines.append({'effect': option['effect'], 'value': float(option['values'][str(soul['amplification'])]['amount'])})
    return combine_soul_stats(lines)


def soul_upgrade_candidates(item, weights, *, allow_amplification=True):
    """Bounded memoization independent of unrelated Star Force/flame edits.

    Cached results are private; callers receive isolated copies. A regional data
    update requires the same process restart as the central configuration cache.
    """
    if not item.get('soul'):
        return []
    selected = {key: item[key] for key in ('name', 'slot', 'equipment_type', 'equipment_level', 'time_limited', 'soul') if key in item}
    return deepcopy(_cached_candidates(json.dumps(selected, sort_keys=True), tuple(sorted(weights.items())), allow_amplification))


@lru_cache(maxsize=32)
def _cached_candidates(item_json, weight_items, allow_amplification=True):
    item = json.loads(item_json)
    # JSON encodes object keys as strings; the service uses integer Ether levels.
    prices = item['soul'].get('ether_prices', {})
    if not isinstance(prices, dict) or any(key not in ('1', '2', '3', '4') for key in prices):
        raise ValueError('Invalid Soul Ether levels.')
    item['soul']['ether_prices'] = {int(key): value for key, value in prices.items()}
    return _calculate_candidates(item, dict(weight_items), allow_amplification=allow_amplification)


def _calculate_candidates(item, weights, *, allow_amplification=True):
    """Enumerate mutually exclusive amplification/rank/rolling bundles.

    Amplification-only retains exact identities. Rank changes include a paid
    rolling phase rather than assuming undisclosed initial line probabilities.
    Reroll bundles stop above the recorded weighted score;
    hitting-time means account for identical-result rejection. Recalculate after
    actual results rather than inventing identities from an expected score.
    """
    validate_equipment_soul(item)
    if not item.get('soul'):
        return []
    soul = {'amplification': 0, 'rank': 'rare', 'lines': [], **item['soul']}
    config = load_soul_config(soul['region'])
    ranks = list(config['potential'])
    level, rank = soul['amplification'], soul['rank']
    if level and not soul['lines']:
        return [{'name': item['name'], 'slot': item['slot'], 'expected_score_gain': None,
                 'current_score': None,
                 'action_cost_mesos': None, 'gain_per_meso': None,
                 'note': 'Record all three current Soul lines before comparing upgrades.'}]
    if not any(weights.values()):
        return []
    legacy = soul.get('magnificent_stats', [])
    def weighted(stats):
        return fsum(value * weights.get(effect, 0) for effect, value in stats.items())
    current_stats = equipment_soul_stats(soul)
    current = weighted(current_stats)
    rows = []
    tiers = {target_rank: estimate_soul_tier_up(rank, target_rank, region=soul['region'],
        pity_count=soul.get('tier_up_pity', 0) if target_rank != rank else 0,
        miracle_time=soul.get('miracle_time', False)) for target_rank in ranks[ranks.index(rank):]}
    for target_level in range(max(1, level), 5 if allow_amplification else level + 1):
        amp = SoulAmplificationEngine(level, target_level, region=soul['region'],
            failed_attempts=soul.get('amplification_pity', 0) if target_level > level else 0,
            ether_prices=soul.get('ether_prices', {}))
        expected_attempts = {stage['target_level']: fsum(row['value'] * row['probability'] for row in stage['attempt_distribution']) for stage in amp.stages}
        enhancement = fsum(expected_attempts[stage['target_level']] * stage['enhancement_cost_per_attempt'] for stage in amp.stages)
        materials = fsum(expected_attempts[stage['target_level']] * stage['material_cost_per_attempt'] for stage in amp.stages)
        ethers = {stage['target_level']: stage['expected_soul_ethers'] for stage in amp.stages}
        for target_rank in ranks[ranks.index(rank):]:
            tier = tiers[target_rank]
            tier_cost = tier['costs']['mean']
            engine = SoulPotentialEngine(target_rank, target_level, region=soul['region'])
            same_lines = level > 0 and target_rank == rank
            retained = ([next(option for option in pool if option['option_id'] == line['option_id'])
                         for pool, line in zip(engine.lines, soul['lines'])] if same_lines else None)
            outcomes = []
            retained_stats = combine_soul_stats([*legacy, *retained]) if same_lines else current_stats
            final = weighted(retained_stats)
            threshold = max(current, final) if same_lines else current
            minimum_score, minimum_lines = float('inf'), None
            for combo, p in engine.outcomes():
                stats = combine_soul_stats([*legacy, *combo])
                score = weighted(stats)
                outcomes.append((p, score, stats))
                if p > 0 and threshold + 1e-9 < score < minimum_score:
                    minimum_score = score
                    minimum_lines = [{**{key: option[key] for key in ('option_id', 'effect')}, 'value': option['amount']}
                                     for option in combo]
            base_cost = enhancement + materials + tier_cost
            def append(kind, final_score, roll_cost=0, attempts=0, probability=None, final_stats=None):
                cost = base_cost + roll_cost
                gain = final_score - current
                if gain <= 1e-9 or cost <= 0:
                    return
                rows.append({'name': item['name'], 'slot': item['slot'], 'category': 'soul',
                    'soul_action': kind, 'target_amplification': target_level, 'target_rank': target_rank,
                    'soul_steps': (['amplification'] if target_level > level else [])
                                  + (['tier_up'] if target_rank != rank else [])
                                  + (['rolling'] if roll_cost else []),
                    'minimum_settle': {'score': minimum_score, 'lines': minimum_lines} if roll_cost else None,
                    'current_score': current, 'expected_final_score': final_score,
                    'expected_stat_gains': {effect: final_stats.get(effect, 0) - current_stats.get(effect, 0)
                                            for effect in sorted(final_stats.keys() | current_stats.keys())},
                    'scored_stat_gains': {effect: final_stats.get(effect, 0) - current_stats.get(effect, 0)
                                          for effect in sorted(final_stats.keys() | current_stats.keys())
                                          if weights.get(effect, 0) > 0},
                    'expected_score_gain': gain, 'action_cost_mesos': cost, 'gain_per_meso': gain / cost,
                    'enhancement_cost_mesos': enhancement, 'material_cost_mesos': materials,
                    'tier_up_cost_mesos': tier_cost, 'reroll_cost_mesos': roll_cost,
                    'expected_material_consumption': ethers,
                    'expected_attempts': attempts + tier['rerolls']['mean'] + fsum(expected_attempts.values()),
                    'expected_rerolls': attempts,
                    'improvement_probability': probability,
                    'retained_lines': soul['lines'] if same_lines and not roll_cost else None,
                    'model': {'fixed_rank_rolling': True, 'unknown_initial_lines': not same_lines,
                              'initial_line_probability_assumed': False},
                    'note': 'KMS; alternative complete bundle, not a consecutive step. Fixed-rank rolling. '
                        + ('Initial lines are unknown: includes a paid rolling phase with an unconditioned first roll; no free initial result credited. ' if not same_lines else '')
                        + 'Recalculate after actual rolls.'})
            if same_lines:
                append('Amplification', final, final_stats=retained_stats)
            # Target the next improvement over both the recorded score and the retained amplified score.
            threshold = max(current, final) if same_lines else current
            successes = [(p, value, stats) for p, value, stats in outcomes if value > threshold + 1e-9]
            q = fsum(p for p, _, _ in successes)
            if not q:
                continue
            groups = Counter(p for p, value, _ in outcomes if value <= threshold + 1e-9)
            previous_p = prod(option['probability'] for option in retained) if same_lines else None
            hit = NoRepeatHittingTime(q, groups, previous_p, prefix_limit=0)
            # No separately disclosed initial-result distribution. Price a paid
            # rolling phase from the service's unknown-previous-result model.
            attempts = hit.mean
            expected_stats = {}
            for p, _, stats in successes:
                for effect, value in stats.items():
                    expected_stats[effect] = expected_stats.get(effect, 0) + p * value / q
            append('Reroll' if not base_cost else 'Amplification / tier-up / reroll',
                   fsum(p * value for p, value, _ in successes) / q,
                   attempts * config['potential'][target_rank]['reroll_meso_cost'], attempts,
                   q / (1 - previous_p) if previous_p is not None else q, expected_stats)
    return rows
