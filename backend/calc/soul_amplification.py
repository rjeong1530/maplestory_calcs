"""Finite-state Soul Amplification probabilities, without simulation or cost bins.

Distributions use integer mesos and double-precision probability arithmetic.
Cost CDFs use two small partial distributions, avoiding a potentially million-row
Cartesian product. Full PMFs remain available through a lazy, sorted iterator.
"""
from bisect import bisect_left, bisect_right
from collections import defaultdict
from heapq import heappop, heappush
from math import ceil, fsum, sqrt

from backend.calc.soul_configuration import load_soul_config


def _integer(value, name, minimum=0, maximum=None):
    if type(value) is not int or value < minimum or (maximum is not None and value > maximum):
        raise ValueError(f'{name} must be an integer from {minimum} to {maximum or "unbounded"}')


def stage_attempt_distribution(target_level, failed_attempts=0, *, region):
    """PMF of additional attempts, conditioned on failures already incurred."""
    config = load_soul_config(region)
    _integer(target_level, 'target_level', 1, 4)
    step = config['amplification'][str(target_level)]
    _integer(failed_attempts, 'failed_attempts', 0, step['pity_failures'])
    base = float(step['base_success_percent']) / 100
    bonus = float(step['failure_bonus_percentage_points']) / 100
    survival = 1.0
    distribution = {}
    for failures in range(failed_attempts, step['pity_failures'] + 1):
        chance = 1.0 if failures == step['pity_failures'] else min(1.0, base + bonus * failures)
        distribution[failures - failed_attempts + 1] = survival * chance
        survival *= 1 - chance
        if survival == 0:
            break
    return distribution


def _convolve(factors):
    result = {0: 1.0}
    for factor in factors:
        terms = defaultdict(list)
        for left, p_left in result.items():
            for right, p_right in factor.items():
                terms[left + right].append(p_left * p_right)
        result = {value: fsum(probabilities) for value, probabilities in terms.items()}
    return result


class SumDistribution:
    """Sum of independent finite distributions; exact support, no binning/truncation."""

    def __init__(self, factors):
        self.factors = tuple(dict(factor) for factor in factors)
        split = len(self.factors) // 2
        self.left = sorted(_convolve(self.factors[:split]).items())
        self.right = sorted(_convolve(self.factors[split:]).items())
        self.right_values = [value for value, _ in self.right]
        self.right_cumulative = []
        cumulative = 0.0
        for _, probability in self.right:
            cumulative += probability
            self.right_cumulative.append(cumulative)
        self.right_cumulative[-1] = 1.0
        self.minimum = self.left[0][0] + self.right[0][0]
        self.maximum = self.left[-1][0] + self.right[-1][0]

    def cdf(self, value):
        """P(sum <= value), including equality at integer-meso boundaries."""
        if value < self.minimum:
            return 0.0
        if value >= self.maximum:
            return 1.0
        terms = []
        for left, probability in self.left:
            index = bisect_right(self.right_values, value - left) - 1
            if index >= 0:
                terms.append(probability * self.right_cumulative[index])
        return min(1.0, max(0.0, fsum(terms)))

    def quantile(self, probability):
        if not 0 < probability <= 1:
            raise ValueError('Quantile probability must be in (0, 1]')
        if len(self.left) == 1:
            return self.left[0][0] + self.right_values[bisect_left(self.right_cumulative, probability)]
        low, high = self.minimum, self.maximum
        while low < high:
            middle = (low + high) // 2
            if self.cdf(middle) >= probability:
                high = middle
            else:
                low = middle + 1
        return low

    def summary(self):
        means = [fsum(value * p for value, p in factor.items()) for factor in self.factors]
        variance = fsum(fsum((value - mean) ** 2 * p for value, p in factor.items())
                        for factor, mean in zip(self.factors, means))
        return {
            'mean': fsum(means), 'median': self.quantile(.5),
            'standard_deviation': sqrt(variance), 'minimum': self.minimum, 'maximum': self.maximum,
            **{f'p{int(p * 100)}': self.quantile(p) for p in (.75, .9, .95, .99)},
        }

    def items(self, after_value=None):
        """Yield sorted (value, probability), combining equal costs across paths.

        after_value is an exclusive cursor, allowing bounded API pages without
        materializing or skipping the complete distribution.
        """
        heap = []
        for row, (left, _) in enumerate(self.left):
            column = 0 if after_value is None else bisect_right(self.right_values, after_value - left)
            if column < len(self.right):
                heappush(heap, (left + self.right[column][0], row, column))
        while heap:
            value = heap[0][0]
            probabilities = []
            while heap and heap[0][0] == value:
                _, row, column = heappop(heap)
                left, p_left = self.left[row]
                probabilities.append(p_left * self.right[column][1])
                column += 1
                if column < len(self.right):
                    heappush(heap, (left + self.right[column][0], row, column))
            yield value, fsum(probabilities)

    def page(self, limit=500, after_value=None):
        _integer(limit, 'limit', 1, 1000)
        if after_value is not None:
            _integer(after_value, 'after_value')
        rows = []
        cumulative = 0.0 if after_value is None else self.cdf(after_value)
        iterator = self.items(after_value)
        for _ in range(limit):
            item = next(iterator, None)
            if item is None:
                break
            value, probability = item
            cumulative += probability
            rows.append({'value': value, 'probability': probability,
                         'cumulative_probability': 1.0 if value == self.maximum else min(1.0, cumulative)})
        has_more = next(iterator, None) is not None
        return {'rows': rows, 'next_after_value': rows[-1]['value'] if has_more else None}


class SoulAmplificationEngine:
    """Reusable service for API and equipment planning; costs cover future attempts only."""

    def __init__(self, current_level, target_level, *, region, failed_attempts=0, ether_prices=None):
        config = load_soul_config(region)
        _integer(current_level, 'current_level', 0, 4)
        _integer(target_level, 'target_level', current_level, 4)
        _integer(failed_attempts, 'failed_attempts')
        if current_level == target_level and failed_attempts:
            raise ValueError('failed_attempts must be zero when the target is already reached')
        prices = {} if ether_prices is None else ether_prices
        if not isinstance(prices, dict):
            raise ValueError('ether_prices must map integer Ether levels to integer meso prices')
        for level, price in prices.items():
            _integer(level, 'Ether level', 1, 4)
            _integer(price, 'Ether price', 0, 10**15)
        self.region = region
        self.current_level = current_level
        self.target_level = target_level
        self.ether_prices = {level: prices.get(level, 0) for level in range(1, 5)}
        self.stages = []
        factors = {metric: [] for metric in ('attempts', 'enhancement_cost', 'material_cost', 'total_cost')}
        for level in range(current_level + 1, target_level + 1):
            failures = failed_attempts if level == current_level + 1 else 0
            pmf = stage_attempt_distribution(level, failures, region=region)
            step = config['amplification'][str(level)]
            enhancement = step['meso_cost']
            material = step['soul_ether_count'] * self.ether_prices[level]
            self.stages.append({
                'target_level': level, 'previous_failures': failures,
                'current_success_probability': pmf[1],
                'enhancement_cost_per_attempt': enhancement,
                'material_cost_per_attempt': material,
                'expected_soul_ethers': step['soul_ether_count'] * fsum(n * p for n, p in pmf.items()),
                'attempt_distribution': SumDistribution([pmf]).page()['rows'],
            })
            for metric, unit in (('attempts', 1), ('enhancement_cost', enhancement),
                                 ('material_cost', material), ('total_cost', enhancement + material)):
                factors[metric].append({n * unit: p for n, p in pmf.items()} if unit else {0: 1.0})
        self.distributions = {metric: SumDistribution(parts) for metric, parts in factors.items()}

    def probability_within_budget(self, budget):
        _integer(budget, 'budget')
        return self.distributions['total_cost'].cdf(budget)

    def estimate(self, *, budget=None, attempt_limit=None, include_budget_distribution=False):
        if attempt_limit is not None:
            _integer(attempt_limit, 'attempt_limit')
        result = {
            'region': self.region, 'current_level': self.current_level, 'target_level': self.target_level,
            'ether_prices': self.ether_prices,
            'current_success_probability': self.stages[0]['current_success_probability'] if self.stages else None,
            'stages': self.stages,
            'statistics': {metric: distribution.summary() for metric, distribution in self.distributions.items()},
            'attempt_distribution': self.distributions['attempts'].page()['rows'],
            'expected_material_consumption': {level: next((stage['expected_soul_ethers'] for stage in self.stages
                                                         if stage['target_level'] == level), 0.0)
                                              for level in range(1, 5)},
            'budget': budget,
            'probability_within_budget': None if budget is None else self.probability_within_budget(budget),
            'attempt_limit': attempt_limit,
            'probability_within_attempts': None if attempt_limit is None else self.distributions['attempts'].cdf(attempt_limit),
        }
        if include_budget_distribution:
            distribution = self.distributions['total_cost']
            step = max(1, ceil(distribution.maximum / 160))
            result['budget_distribution'] = {'step_mesos': step,
                'probabilities': [distribution.cdf(index * step) for index in range(161)]}
        return result


def estimate_soul_amplification(current_level, target_level, *, region, failed_attempts=0,
                                ether_prices=None, budget=None, attempt_limit=None):
    return SoulAmplificationEngine(current_level, target_level, region=region,
                                   failed_attempts=failed_attempts, ether_prices=ether_prices).estimate(
                                       budget=budget, attempt_limit=attempt_limit)
