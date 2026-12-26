"""Probability helpers shared without importing equipment-specific mechanics."""
import math


def cubes_for_probability(probability_per_cube, target_probability):
    """Independent geometric-trial quantile (also usable for non-cube rerolls)."""
    if not 0 < probability_per_cube < 1:
        raise ValueError('probability_per_cube must be between 0 and 1')
    if not 0 < target_probability < 1:
        raise ValueError('target_probability must be between 0 and 1')
    return math.ceil(math.log1p(-target_probability) / math.log1p(-probability_per_cube))
