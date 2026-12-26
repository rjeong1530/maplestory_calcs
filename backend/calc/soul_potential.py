"""Standalone KMS Soul tier-up and fixed-rank option rolling services.

Published line percentages are normalized only in memory to resolve disclosure
rounding. No normal/Bonus Potential tables, restrictions or GMS scaling apply.
"""
from bisect import bisect_left
from collections import Counter
from itertools import permutations, product
from math import expm1, fsum, isclose, isfinite, log1p, prod, sqrt

from backend.calc.probability import cubes_for_probability
from backend.calc.soul_amplification import SumDistribution, _integer
from backend.calc.soul_configuration import RANKS, load_soul_config


PERCENTILES = {'median': .5, 'p75': .75, 'p90': .9, 'p95': .95, 'p99': .99}
TOTAL_EFFECTS = {'ATT_PCT', 'MAGIC_ATT_PCT', 'STR_PCT', 'DEX_PCT', 'INT_PCT', 'LUK_PCT',
                 'ALL_STATS_PCT', 'BOSS_DAMAGE_PCT', 'DAMAGE_PCT', 'IED_PCT',
                 'MAX_HP_PCT', 'MAX_MP_PCT', 'CRIT_RATE_PCT'}
EXACT_PREFIX_REROLLS = 1024


def _rank(rank):
    if rank not in RANKS[1:]:
        raise ValueError('Rank must be rare, epic, unique or legendary')
    return RANKS.index(rank)


def _number(value, name):
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not isfinite(value) or value < 0:
        raise ValueError(f'{name} must be finite and nonnegative')


def _summary(distribution):
    result = distribution.summary()
    result['variance'] = result['standard_deviation'] ** 2
    return result


def estimate_soul_tier_up(current_rank, target_rank, *, region, pity_count=0,
                          miracle_time=False, budget=None):
    """Exact bounded geometric stages, conditioned on current-tier failures."""
    config = load_soul_config(region)
    current, target = _rank(current_rank), _rank(target_rank)
    if target < current:
        raise ValueError('target_rank must not be below current_rank')
    if type(miracle_time) is not bool:
        raise ValueError('miracle_time must be a boolean')
    _integer(pity_count, 'pity_count')
    if budget is not None:
        _integer(budget, 'budget', 0, 10**30)
    if current == target and pity_count:
        raise ValueError('pity_count must be zero when target rank is already reached')
    attempts, costs, stages = [], [], []
    for index in range(current, target):
        rank = RANKS[index]
        tier = config['potential'][rank]
        failures = pity_count if index == current else 0
        _integer(failures, 'pity_count', 0, tier['pity_failures'])
        rate = float(tier['miracle_time_tier_up_percent' if miracle_time else 'tier_up_percent']) / 100
        survival, pmf = 1.0, {}
        for n in range(1, tier['pity_failures'] - failures + 2):
            chance = 1.0 if n == tier['pity_failures'] - failures + 1 else rate
            pmf[n] = survival * chance
            survival *= 1 - chance
        cost = tier['reroll_meso_cost']
        attempts.append(pmf)
        costs.append({n * cost: p for n, p in pmf.items()})
        stages.append({'current_rank': rank, 'target_rank': tier['next_rank'], 'pity_count': failures,
                       'normal_probability': float(tier['tier_up_percent']) / 100,
                       'miracle_time_probability': float(tier['miracle_time_tier_up_percent']) / 100,
                       'next_attempt_probability': pmf[1], 'reroll_meso_cost': cost,
                       'expected_rerolls': fsum(n * p for n, p in pmf.items())})
    attempt_distribution, cost_distribution = SumDistribution(attempts), SumDistribution(costs)
    return {'region': region, 'current_rank': current_rank, 'target_rank': target_rank,
            'miracle_time': miracle_time, 'stages': stages,
            'rerolls': _summary(attempt_distribution), 'costs': _summary(cost_distribution),
            'budget': budget, 'probability_within_budget': None if budget is None else cost_distribution.cdf(budget),
            'calculation_model': 'finite_exact', 'probability_arithmetic': 'float64'}


class NoRepeatHittingTime:
    """Hitting-time moments for independent proposals rejecting the previous identity.

    failure_groups maps each failing outcome's proposal probability to its count.
    The transient matrix is diagonal plus rank one, allowing exact moments and an
    O(groups) step. Beyond a finite exact prefix, use a conditional-mean-matched
    geometric tail; its approximation is exposed by the public result.
    """

    def __init__(self, success_probability, failure_groups, current_probability=None,
                 prefix_limit=EXACT_PREFIX_REROLLS):
        self.q = success_probability
        self.groups = sorted(failure_groups.items())
        self.current_probability = current_probability
        # S = sum_B p_i E_i, where E_i = 1 - p_i + S.
        failure_mass = fsum(p * count for p, count in self.groups)
        second_mass = fsum(p * p * count for p, count in self.groups)
        self.s = (failure_mass - second_mass) / self.q
        self.mean = 1 + self.s - (current_probability or 0)
        weighted_second = fsum(count * p * p * (1 - p + self.s) for p, count in self.groups)
        t = (failure_mass - second_mass + 2 * failure_mass * self.s - 2 * weighted_second) / self.q
        second_moment = (1 + 2 * self.s + t if current_probability is None else
                         1 - current_probability + 2 * self.s
                         - 2 * current_probability * self.mean + t)
        self.variance = max(0.0, second_moment - self.mean ** 2)
        self.cumulative = [0.0]
        state = [0.0] * len(self.groups)
        if current_probability is not None:
            state[[p for p, _ in self.groups].index(current_probability)] = 1.0
        success = 0.0
        for n in range(1, prefix_limit + 1):
            if n == 1 and current_probability is None:
                state = [p * count for p, count in self.groups]
                success = self.q
            else:
                mass = fsum(weight / (1 - p) for weight, (p, _) in zip(state, self.groups))
                success += self.q * mass
                state = [max(0.0, p * count * mass - weight * p / (1 - p))
                         for weight, (p, count) in zip(state, self.groups)]
            self.cumulative.append(min(1.0, success))
        self.survival = fsum(state)
        self.residual_mean = (fsum(weight * (1 - p + self.s) for weight, (p, _) in zip(state, self.groups))
                              / self.survival if self.survival else 1.0)
        if prefix_limit == 0 and current_probability is None:
            self.survival, self.residual_mean = 1.0, self.mean

    def cdf(self, rerolls):
        if rerolls < len(self.cumulative):
            return self.cumulative[rerolls]
        if self.survival == 0:
            return 1.0
        count = rerolls - len(self.cumulative) + 1
        chance = min(1.0, 1 / self.residual_mean)
        tail = 1.0 if chance == 1 else -expm1(count * log1p(-chance))
        return min(1.0, self.cumulative[-1] + self.survival * tail)

    def quantile(self, probability):
        if probability <= self.cumulative[-1]:
            return bisect_left(self.cumulative, probability)
        conditional = (probability - self.cumulative[-1]) / self.survival
        chance = min(1.0, 1 / self.residual_mean)
        extra = 1 if chance == 1 else cubes_for_probability(chance, min(conditional, 1 - 1e-15))
        return len(self.cumulative) - 1 + extra


def resolve_soul_lines(option_ids, amplification_level, *, region):
    """Resolve stable source-rank identities at a new amplification, without rerolling."""
    config = load_soul_config(region)
    _integer(amplification_level, 'amplification_level', 1, 4)
    if not isinstance(option_ids, (list, tuple)) or not 1 <= len(option_ids) <= 3:
        raise ValueError('Supply one to three Soul option identities')
    result = []
    for option_id in option_ids:
        if not isinstance(option_id, str) or option_id not in config['options']:
            raise ValueError(f'Unknown Soul option identity: {option_id!r}')
        option = config['options'][option_id]
        result.append({'option_id': option_id, 'source_rank': option['source_rank'], 'effect': option['effect'],
                       **option['values'][str(amplification_level)]})
    return result


class SoulPotentialEngine:
    """Fixed-rank rolling; targets combine totals and distinct ordered/unordered lines."""

    def __init__(self, rank, amplification_level, *, region):
        _rank(rank)
        _integer(amplification_level, 'amplification_level', 1, 4)
        self.config = load_soul_config(region)
        self.rank, self.level, self.region = rank, amplification_level, region
        self.lines = []
        for line in self.config['potential'][rank]['lines'].values():
            disclosed = line['option_probabilities_percent']
            mass = fsum(float(p) for p in disclosed.values())
            options = []
            for key, probability in disclosed.items():
                option = self.config['options'][key]
                value = option['values'][str(amplification_level)]
                options.append({'option_id': key, 'source_rank': option['source_rank'],
                                'prime': option['source_rank'] == rank, 'effect': option['effect'],
                                'amount': float(value['amount']), 'probability': float(probability) / mass,
                                'published_probability_percent': probability})
            self.lines.append(options)

    def outcomes(self):
        """Yield identity-preserving ordered outcomes and their proposal probability."""
        for combo in product(*self.lines):
            yield combo, prod(option['probability'] for option in combo)

    @staticmethod
    def _effect(effect, main_stat):
        if effect is not None and not isinstance(effect, str):
            raise ValueError('effect must be a string')
        if effect == 'MAIN_STAT_PCT':
            if main_stat not in ('STR', 'DEX', 'INT', 'LUK'):
                raise ValueError('MAIN_STAT_PCT requires main_stat STR, DEX, INT or LUK')
            return main_stat + '_PCT'
        return 'MAGIC_ATT_PCT' if effect == 'MATT_PCT' else effect

    @staticmethod
    def _value(option, effect):
        if option['effect'] == effect or (option['effect'] == 'ALL_STATS_PCT' and effect in
                                         ('STR_PCT', 'DEX_PCT', 'INT_PCT', 'LUK_PCT')):
            return option['amount']
        return 0.0

    def _matcher(self, target):
        if not isinstance(target, dict) or set(target) - {'minimum_totals', 'lines', 'order', 'main_stat'}:
            raise ValueError('Invalid Soul target fields')
        totals, patterns = target.get('minimum_totals', {}), target.get('lines', [])
        main_stat, order = target.get('main_stat'), target.get('order', 'ordered')
        if main_stat is not None and main_stat not in ('STR', 'DEX', 'INT', 'LUK'):
            raise ValueError('Invalid main_stat')
        if order not in ('ordered', 'unordered') or not isinstance(totals, dict):
            raise ValueError('Invalid target order or totals')
        if not isinstance(patterns, (list, tuple)) or len(patterns) > 3:
            raise ValueError('At most three line targets are supported')
        if not totals and not any(pattern is not None for pattern in patterns):
            raise ValueError('Supply a total or line target')
        requirements = []
        for effect, minimum in totals.items():
            effect = self._effect(effect, main_stat)
            if effect not in TOTAL_EFFECTS:
                raise ValueError(f'Unsupported total effect: {effect}')
            _number(minimum, 'minimum')
            requirements.append((effect, minimum))
        predicates = []
        for pattern in patterns:
            if pattern is None:
                predicates.append(None)
                continue
            if not isinstance(pattern, dict) or set(pattern) - {'option_id', 'effect', 'minimum', 'prime'}:
                raise ValueError('Invalid line target fields')
            key, effect, prime = pattern.get('option_id'), pattern.get('effect'), pattern.get('prime')
            minimum = pattern.get('minimum', 0)
            _number(minimum, 'line minimum')
            if prime is not None and type(prime) is not bool:
                raise ValueError('prime must be a boolean')
            if key is not None and (not isinstance(key, str) or key not in self.config['options']):
                raise ValueError('Unknown target option identity')
            effect = self._effect(effect, main_stat)
            if effect is not None and effect not in TOTAL_EFFECTS:
                raise ValueError('Unsupported line effect')
            if key is None and effect is None and prime is None:
                raise ValueError('Line target requires option_id, effect or prime')
            if minimum and effect is None:
                raise ValueError('Line minimum requires effect')
            predicates.append((key, effect, minimum, prime))

        def matches(combo):
            for effect, minimum in requirements:
                values = [self._value(option, effect) for option in combo]
                total = 100 * (1 - prod(1 - value / 100 for value in values)) if effect == 'IED_PCT' else fsum(values)
                if total < minimum and not isclose(total, minimum, rel_tol=1e-14, abs_tol=0):
                    return False
            assignments = [range(len(predicates))] if order == 'ordered' else permutations(range(3), len(predicates))
            for assignment in assignments:
                matched = True
                for index, predicate in zip(assignment, predicates):
                    if predicate is None:
                        continue
                    key, effect, minimum, prime = predicate
                    option = combo[index]
                    if ((key is not None and option['option_id'] != key)
                            or (prime is not None and option['prime'] != prime)
                            or (effect is not None and (self._value(option, effect) <= 0
                                                       or (self._value(option, effect) < minimum
                                                           and not isclose(self._value(option, effect), minimum, rel_tol=1e-14, abs_tol=0))))):
                        matched = False
                        break
                if matched:
                    return True
            return False
        return matches

    def estimate(self, target, *, current_lines=None, budget=None):
        if budget is not None:
            _integer(budget, 'budget', 0, 10**30)
        matches = self._matcher(target)
        current = None
        if current_lines is not None:
            if not isinstance(current_lines, (list, tuple)) or len(current_lines) != 3:
                raise ValueError('current_lines must contain three ordered option identities')
            current = []
            for key, options in zip(current_lines, self.lines):
                option = next((option for option in options if option['option_id'] == key), None)
                if option is None:
                    raise ValueError('Current option is unavailable at its line and rank')
                current.append(option)
        successes, groups = [], Counter()
        example, example_probability = None, -1.0
        for combo, probability in self.outcomes():
            if matches(combo):
                successes.append(probability)
                if probability > example_probability:
                    example = [option['option_id'] for option in combo]
                    example_probability = probability
            else:
                groups[probability] += 1
        probability = min(1.0, fsum(successes))
        reached = current is not None and matches(current)
        cost = self.config['potential'][self.rank]['reroll_meso_cost']
        attempts = None if budget is None else budget // cost
        current_probability = None if current is None else prod(option['probability'] for option in current)
        model = None
        if reached:
            mean, variance, percentiles, budget_chance = 0.0, 0.0, dict.fromkeys(PERCENTILES, 0), 1.0
        elif not successes:
            mean, variance, percentiles, budget_chance = None, None, dict.fromkeys(PERCENTILES), 0.0
        elif not groups:
            mean, variance, percentiles = 1.0, 0.0, dict.fromkeys(PERCENTILES, 1)
            budget_chance = float(attempts >= 1) if attempts is not None else None
        else:
            model = NoRepeatHittingTime(probability, groups, current_probability)
            mean, variance = model.mean, model.variance
            percentiles = {key: model.quantile(p) for key, p in PERCENTILES.items()}
            budget_chance = None if attempts is None else model.cdf(attempts)
        rerolls = {'mean': mean, 'variance': variance,
                   'standard_deviation': None if variance is None else sqrt(variance), **percentiles}
        costs = {key: None if value is None else value * (cost ** 2 if key == 'variance' else cost)
                 for key, value in rerolls.items()}
        approximate_percentiles = [key for key, n in percentiles.items()
                                   if model and n > EXACT_PREFIX_REROLLS]
        approximate_budget = bool(model and attempts is not None and attempts > EXACT_PREFIX_REROLLS)
        return {'region': self.region, 'rank': self.rank, 'amplification_level': self.level,
                'target_probability': probability, 'already_satisfied': reached, 'reachable': bool(successes),
                'next_roll_success_probability': (None if reached else probability / (1 - (current_probability or 0))),
                'reroll_meso_cost': cost, 'rerolls': rerolls, 'costs': costs,
                'budget': budget, 'probability_within_budget': None if budget is None else budget_chance,
                'lines': self.lines, 'example_lines': example,
                'model': {'rank_behavior': 'fixed_rank', 'identical_result_identity': 'ordered_option_ids',
                          'initial_state': 'known' if current is not None else 'unconditioned_first_roll',
                          'moments': 'exact_no_repeat', 'exact_cdf_through_rerolls': EXACT_PREFIX_REROLLS,
                          'tail': 'conditional_mean_matched_geometric',
                          'approximation_used': bool(approximate_percentiles or approximate_budget),
                          'approximate_percentiles': approximate_percentiles,
                          'budget_probability_approximate': approximate_budget,
                          'probability_arithmetic': 'float64_normalized_disclosed_line_weights'}}


def estimate_soul_potential(rank, amplification_level, target, *, region, current_lines=None, budget=None):
    return SoulPotentialEngine(rank, amplification_level, region=region).estimate(
        target, current_lines=current_lines, budget=budget)
