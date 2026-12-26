"""HTTP interface for the bundled potential calculator.

Run from the repository root: python -m uvicorn backend.api.main:app --reload
"""
from typing import Annotated, Literal
from dataclasses import asdict
from functools import lru_cache
from math import fsum
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from backend.api.limits import calculation_slot, require_finite, RequestBodyLimit
from backend.api.flame_histogram import flame_histogram
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from backend.calc import maplestory_potential as calculator
from backend.calc import maplestory_flames as flames
from backend.calc import starforce_calculator as starforce
from backend.calc import equipment_upgrade
from backend.calc.soul_amplification import SoulAmplificationEngine
from backend.calc.soul_potential import estimate_soul_tier_up, estimate_soul_potential, SoulPotentialEngine, TOTAL_EFFECTS
from backend.calc.soul_configuration import load_soul_config, RANKS
from backend.examples.starforce_strategies import analyze_strategies
from backend.api.bug_reports import router as bug_report_router, close_report_client
from backend.api.soul_community import router as soul_community_router

@asynccontextmanager
async def lifespan(app):
    try:
        yield
    finally:
        close_report_client()


app = FastAPI(title='MapleStory Potential Calculator', version='0.1.0', lifespan=lifespan)
app.include_router(bug_report_router)
app.include_router(soul_community_router)
app.add_middleware(RequestBodyLimit)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip().rstrip('/') for origin in os.getenv(
        'CORS_ALLOWED_ORIGINS', 'https://maplestory-calculator.onrender.com',
    ).split(',') if origin.strip()],
    allow_methods=['GET', 'POST'],
    allow_headers=['Content-Type'],
)


class RequestModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


class SoulAmplificationRequest(RequestModel):
    region: Literal['KMS']
    current_level: int = Field(ge=0, le=4, strict=True)
    target_level: int = Field(ge=0, le=4, strict=True)
    failed_attempts: int = Field(default=0, ge=0, le=50, strict=True)
    ether_prices: dict[Literal['1', '2', '3', '4'], Annotated[int, Field(ge=0, le=10**15, strict=True)]] = Field(default_factory=dict)

    def engine(self):
        return SoulAmplificationEngine(
            self.current_level, self.target_level, region=self.region,
            failed_attempts=self.failed_attempts,
            ether_prices={int(level): price for level, price in self.ether_prices.items()},
        )


class SoulAmplificationEstimateRequest(SoulAmplificationRequest):
    include_budget_distribution: bool = Field(default=False, strict=True)
    budget: int | None = Field(default=None, ge=0, strict=True)
    attempt_limit: int | None = Field(default=None, ge=0, strict=True)


class SoulAmplificationDistributionRequest(SoulAmplificationRequest):
    metric: Literal['attempts', 'enhancement_cost', 'material_cost', 'total_cost'] = 'total_cost'
    limit: int = Field(default=500, ge=1, le=1000, strict=True)
    after_value: int | None = Field(default=None, ge=0, strict=True)


@app.post('/api/soul-amplification-estimate', dependencies=[Depends(calculation_slot)])
def soul_amplification_estimate(request: SoulAmplificationEstimateRequest):
    try:
        return require_finite(request.engine().estimate(budget=request.budget, attempt_limit=request.attempt_limit,
                                                       include_budget_distribution=request.include_budget_distribution))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post('/api/soul-amplification-distribution', dependencies=[Depends(calculation_slot)])
def soul_amplification_distribution(request: SoulAmplificationDistributionRequest):
    try:
        distribution = request.engine().distributions[request.metric]
        return require_finite({'region': request.region, 'metric': request.metric,
                               **distribution.page(request.limit, request.after_value)})
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


SoulRank = Literal['rare', 'epic', 'unique', 'legendary']


@lru_cache(maxsize=1)
def soul_potential_catalog():
    config = load_soul_config('KMS')
    return {'region': 'KMS', 'verified_at': config['verified_at'], 'ranks': list(RANKS[1:]),
            'amplification_levels': [1, 2, 3, 4], 'options': config['options'],
            'total_effects': sorted(TOTAL_EFFECTS),
            'tiers': {rank: {key: value for key, value in tier.items() if key != 'lines'}
                      for rank, tier in config['potential'].items()},
            # Probabilities are amplification-independent; values come only from the catalog.
            'line_pools': {rank: [[{key: value for key, value in option.items() if key != 'amount'}
                                   for option in line]
                                  for line in SoulPotentialEngine(rank, 1, region='KMS').lines]
                           for rank in RANKS[1:]}}


@app.get('/api/soul-potential-options')
def soul_potential_options(region: Literal['KMS'] = 'KMS'):
    return soul_potential_catalog()


class SoulTierUpRequest(RequestModel):
    region: Literal['KMS']
    current_rank: SoulRank
    target_rank: SoulRank
    pity_count: int = Field(default=0, ge=0, le=451, strict=True)
    miracle_time: bool = Field(default=False, strict=True)
    budget: int | None = Field(default=None, ge=0, le=10**30, strict=True)


class SoulLineTarget(RequestModel):
    option_id: str | None = Field(default=None, max_length=80)
    effect: str | None = Field(default=None, max_length=32)
    minimum: float = Field(default=0, ge=0, allow_inf_nan=False, strict=True)
    prime: bool | None = Field(default=None, strict=True)


class SoulRollTarget(RequestModel):
    minimum_totals: dict[str, Annotated[float, Field(ge=0, allow_inf_nan=False, strict=True)]] = Field(default_factory=dict)
    lines: list[SoulLineTarget | None] = Field(default_factory=list, max_length=3)
    order: Literal['ordered', 'unordered'] = 'ordered'
    main_stat: Literal['STR', 'DEX', 'INT', 'LUK'] | None = None


class SoulPotentialRollRequest(RequestModel):
    region: Literal['KMS']
    rank: SoulRank
    amplification_level: int = Field(ge=1, le=4, strict=True)
    target: SoulRollTarget
    current_lines: list[str] | None = Field(default=None, min_length=3, max_length=3)
    budget: int | None = Field(default=None, ge=0, le=10**30, strict=True)


@app.post('/api/soul-potential-tier-up', dependencies=[Depends(calculation_slot)])
def soul_potential_tier_up(request: SoulTierUpRequest):
    try:
        return require_finite(estimate_soul_tier_up(**request.model_dump()))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post('/api/soul-potential-roll', dependencies=[Depends(calculation_slot)])
def soul_potential_roll(request: SoulPotentialRollRequest):
    try:
        arguments = request.model_dump()
        arguments['target'] = request.target.model_dump(exclude_none=True)
        return require_finite(estimate_soul_potential(**arguments))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


class StrategyRequest(RequestModel):
    destiny_transcendence: int | None = Field(default=None, ge=1, le=2, strict=True)
    item_level: int = Field(ge=1, le=300, strict=True)
    start_star: int = Field(ge=0, le=29, strict=True)
    target_star: int = Field(ge=1, le=30, strict=True)
    replacement_cost_mesos: float = Field(default=0, ge=0, le=1e15, strict=True, allow_inf_nan=False)

    @model_validator(mode='after')
    def increasing_stars(self):
        starforce.validate_destiny_range(self.item_level, self.start_star, self.target_star, self.destiny_transcendence)
        if self.destiny_transcendence == 2 and 'replacement_cost_mesos' not in self.model_fields_set:
            self.replacement_cost_mesos = 10_000_000_000
        if self.target_star <= self.start_star:
            raise ValueError('Target stars must exceed starting stars.')
        return self


@lru_cache(maxsize=32)
def cached_strategies(level, start, target, spare_value):
    return analyze_strategies(level, start, target, spare_value)


@app.post('/api/starforce-strategies', dependencies=[Depends(calculation_slot)])
def starforce_strategies(request: StrategyRequest):
    return require_finite(cached_strategies(request.item_level, request.start_star,
                             request.target_star, request.replacement_cost_mesos))


class PotentialTarget(RequestModel):
    effect: str
    target: float = Field(ge=0, allow_inf_nan=False, strict=True)

    @field_validator('effect')
    @classmethod
    def supported_effect(cls, value):
        if value not in calculator.EFFECTS:
            raise ValueError(f'effect must be one of {calculator.EFFECTS}')
        return value


class CalculationRequest(RequestModel):
    equipment_type: str = 'hat'
    level: int = Field(default=150, strict=True)
    cube_type: str = 'black'
    targets: list[PotentialTarget] = Field(min_length=1, max_length=len(calculator.EFFECTS))
    percentiles: list[Annotated[float, Field(gt=0, lt=1, allow_inf_nan=False, strict=True)]] = Field(
        default_factory=lambda: [0.5, 0.75, 0.9, 0.95, 0.99], max_length=20)


class CubeEstimate(BaseModel):
    target_probability: float
    cubes: int | None


class CalculationResult(BaseModel):
    probability: float
    percentage: float
    one_in: float | None
    cube_estimates: list[CubeEstimate]


@app.get('/api/health')
def health():
    return {'status': 'ok'}


@app.get('/api/options')
def options():
    """Supported choices; some equipment/level pairs have no published table."""
    return {
        'equipment_types': calculator.EQUIPMENT_TYPES,
        'levels': calculator.SUPPORTED_LEVELS,
        'cube_types': calculator.CUBE_TYPES,
        'effects': calculator.EFFECTS,
    }


@app.get('/api/item-options')
def item_options(
    level: Annotated[int, Field(gt=0, le=300)],
    potential_equipment_type: str | None = None,
    flame_equipment_type: str | None = None,
    cube_type: str = 'black',
    boss_equipment: bool = True,
    offense_stat: str = 'ATT',
    base_weapon_offense: Annotated[float, Field(gt=0, allow_inf_nan=False)] | None = None,
):
    """Return the potential effects and flame options available for one item."""
    if type(level) is not int or level <= 0:
        raise HTTPException(status_code=422, detail='level must be a positive integer')
    if cube_type not in calculator.CUBE_TYPES:
        raise HTTPException(status_code=422, detail=f'cube_type must be one of {calculator.CUBE_TYPES}')
    if potential_equipment_type and potential_equipment_type not in calculator.EQUIPMENT_TYPES:
        raise HTTPException(
            status_code=422, detail=f'potential_equipment_type must be one of {calculator.EQUIPMENT_TYPES}'
        )
    if flame_equipment_type and flame_equipment_type not in ('armor', 'weapon'):
        raise HTTPException(status_code=422, detail="flame_equipment_type must be 'armor' or 'weapon'")

    potential = {'available': False, 'effects': [], 'values_by_line': []}
    if potential_equipment_type and level in calculator.SUPPORTED_LEVELS:
        try:
            table = calculator.get_potentials_by_line(potential_equipment_type, level, cube_type)
        except ValueError as error:
            if not str(error).startswith('Nexon lists no equipment/probability table'):
                raise HTTPException(status_code=422, detail=str(error)) from error
        else:
            effects = {
                effect for rows in table.values() for option in rows for effect in option.effects
            }
            if any('올스탯' in option.name for rows in table.values() for option in rows):
                effects.add('ALL_STAT_PCT')
            ordered_effects = [effect for effect in calculator.EFFECTS if effect in effects]
            if 'ALL_STAT_PCT' in effects:
                ordered_effects.insert(4, 'ALL_STAT_PCT')
            values_by_line = []
            probabilities_by_line = calculator.line_value_probabilities_by_line(table)
            for line, rows in table.items():
                line_values = {}
                for option in rows:
                    if '올스탯' in option.name:
                        all_stat_value = next(iter(option.effects.values()), None)
                        if all_stat_value is not None:
                            line_values.setdefault('ALL_STAT_PCT', set()).add(all_stat_value)
                        continue
                    for effect, value in option.effects.items():
                        line_values.setdefault(effect, set()).add(value)
                values_by_line.append({
                    'line': line,
                    'values': {
                        effect: sorted(values)
                        for effect, values in line_values.items()
                    },
                    'probabilities': probabilities_by_line[line],
                })
            potential = {
                'available': True,
                'effects': ordered_effects,
                'values_by_line': values_by_line,
            }

    flame_options = []
    flame_stages = []
    flame_tier_ranges = {}
    flame_values = []
    if flame_equipment_type:
        try:
            flame_options = list(flames.eligible_option_types(flame_equipment_type, level))
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        if offense_stat not in ('ATT', 'MATT'):
            raise HTTPException(status_code=422, detail="offense_stat must be 'ATT' or 'MATT'")
        if flame_equipment_type == 'weapon' and (
            base_weapon_offense is None or base_weapon_offense <= 0
        ):
            raise HTTPException(
                status_code=422, detail='Weapon flame values require positive base_weapon_offense'
            )

        tier_modifier = 2 if boss_equipment else 0
        flame_tier_ranges = {
            flame_type: [
                min(tiers) + tier_modifier,
                max(tiers) + tier_modifier,
            ]
            for flame_type, tiers in flames.FLAME_TIER_PROBABILITIES.items()
        }
        flame_stages = sorted({
            stage
            for minimum, maximum in flame_tier_ranges.values()
            for stage in range(minimum, maximum + 1)
        })
        config = flames.FlameConfig(
            equipment_level=level,
            equipment_type=flame_equipment_type,
            boss_equipment=boss_equipment,
            flame_type='black',
            main_stat='STR',
            offense_stat=offense_stat,
            base_weapon_offense=base_weapon_offense,
        )
        for option in flame_options:
            if flame_equipment_type == 'weapon' and option in ('ATT', 'MATT') and option != offense_stat:
                continue
            values_by_stage = []
            for stage in flame_stages:
                if option == 'LEVEL_REDUCTION':
                    values = {option: float(-5 * stage)}
                elif option == 'DEF':
                    values = {option: float(flames.single_stat_coefficient(level) * stage)}
                elif option in ('MOVE_SPEED', 'JUMP', 'DAMAGE_PCT'):
                    values = {option: float(stage)}
                else:
                    values = flames.option_values(option, stage, config)
                values_by_stage.append({
                    'stage': stage,
                    'values': [{'stat': stat, 'value': value} for stat, value in values.items()],
                })
            flame_values.append({'option': option, 'values': values_by_stage})

    return {
        'potential': potential,
        'flame_options': flame_options,
        'flame_stages': flame_stages,
        'flame_tier_ranges': flame_tier_ranges,
        'flame_values': flame_values,
    }


@app.post('/api/probability', response_model=CalculationResult, dependencies=[Depends(calculation_slot)])
def probability(request: CalculationRequest):
    """Probability that all minimum targets are met on one roll.

    Cooldown targets are positive seconds of reduction. Cube estimates assume
    independent rolls. Impossible targets return null one_in and cube counts.
    """
    pairs = [value for target in request.targets for value in (target.effect, target.target)]
    try:
        chance = calculator.probability_at_least(
            *pairs, equipment_type=request.equipment_type,
            level=request.level, cube_type=request.cube_type)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    # Floating-point summation can put an otherwise certain result just above 1.
    chance = min(1.0, max(0.0, chance))
    estimates = [CubeEstimate(
        target_probability=percentile,
        cubes=(None if chance == 0 else 1 if chance == 1 else
               calculator.cubes_for_probability(chance, percentile)),
    ) for percentile in request.percentiles]
    return CalculationResult(probability=chance, percentage=chance * 100,
                             one_in=1 / chance if chance else None,
                             cube_estimates=estimates)


class FlameWeightsRequest(RequestModel):
    all_stat_pct_value: float = Field(ge=0, allow_inf_nan=False, strict=True)
    secondary_stat_value: float = Field(ge=0, allow_inf_nan=False)
    attack_value: float = Field(ge=0, allow_inf_nan=False, strict=True)
    boss_damage_pct_value: float = Field(default=0, ge=0, allow_inf_nan=False)


class FlameConfigRequest(RequestModel):
    equipment_level: int = Field(gt=0, le=300)
    equipment_type: Literal['armor', 'weapon']
    boss_equipment: bool
    flame_type: Literal['powerful', 'black', 'abyssal']
    main_stat: Literal['STR', 'DEX', 'INT', 'LUK', 'HP', 'MAX_HP', 'MAX_MP'] | Annotated[tuple[Literal['STR', 'DEX', 'INT', 'LUK'], ...], Field(min_length=1, max_length=3)]
    secondary_stats: tuple[Literal['STR', 'DEX', 'INT', 'LUK', 'HP', 'MAX_HP', 'MAX_MP'], ...] = Field(max_length=3)
    offense_stat: Literal['ATT', 'MATT']
    weights: FlameWeightsRequest
    base_weapon_offense: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    weapon_offense_by_stage: dict[int, Annotated[float, Field(ge=0, allow_inf_nan=False)]] | None = None

    @model_validator(mode='after')
    def distinct_scoring_stats(self):
        if self.main_stat == 'HP':
            self.main_stat = 'MAX_HP'
        self.secondary_stats = tuple('MAX_HP' if stat == 'HP' else stat for stat in self.secondary_stats)
        primary = flames.primary_stats(self.main_stat)
        if len(set(primary)) != len(primary) or len(set(self.secondary_stats)) != len(self.secondary_stats):
            raise ValueError('Scoring stats must be distinct.')
        if set(primary).intersection(self.secondary_stats):
            raise ValueError('Primary and secondary stats must not overlap.')
        return self


class FlameProbabilityRequest(RequestModel):
    config: FlameConfigRequest
    target_score: float = Field(allow_inf_nan=False)


class FlameScoreBin(BaseModel):
    lower: float
    upper: float
    probability: float


class FlameProbabilityResult(BaseModel):
    target_score: float
    probability: float
    percentage: float
    one_in: float | None
    score_distribution: list[FlameScoreBin]


class StarForceEstimateRequest(RequestModel):
    destiny_transcendence: int | None = Field(default=None, ge=1, le=2, strict=True)

    @model_validator(mode='after')
    def destiny_configuration(self):
        starforce.validate_destiny_range(self.item_level, self.start_star, self.target_star, self.destiny_transcendence)
        if not {'mode_by_star', 'mode_15_17', 'mode_18_21'}.intersection(self.model_fields_set):
            self.mode_by_star = starforce.default_enhancement_modes(self.destiny_transcendence)
        if self.destiny_transcendence == 2 and 'replacement_cost_mesos' not in self.model_fields_set:
            self.replacement_cost_mesos = 10_000_000_000
        return self
    include_budget_distribution: bool = Field(default=False, strict=True)
    replacement_cost_mesos: float = Field(default=0, ge=0, le=1e15, allow_inf_nan=False, strict=True)
    percentiles: list[Annotated[float, Field(gt=0, lt=1, allow_inf_nan=False, strict=True)]] = Field(
        default_factory=list, max_length=20)
    item_level: int = Field(gt=0, le=300, strict=True)
    start_star: int = Field(ge=0, le=29, strict=True)
    target_star: int = Field(ge=1, le=30, strict=True)
    mode_15_17: int = Field(default=1, ge=1, le=3, strict=True)
    mode_18_21: int = Field(default=1, ge=1, le=4, strict=True)
    boom_reset_star: int | None = Field(default=None, ge=0, le=29, strict=True)
    mode_by_star: dict[int, Annotated[int, Field(strict=True)]] = Field(default_factory=dict)
    safeguard_15_17: bool = Field(default=False, strict=True)
    safeguard_by_star: dict[int, Annotated[bool, Field(strict=True)]] = Field(default_factory=dict)
    shining_starforce_sunday: bool = Field(default=False, strict=True)
    mvp_rank: Literal['none', 'silver', 'gold', 'diamond_plus'] = 'none'
    superior_item: bool = Field(default=False, strict=True)


class AttemptEstimate(BaseModel):
    target_probability: float
    attempts: int | None


class MesoEstimate(BaseModel):
    target_probability: float
    mesos: int | None
    rounding_unit_mesos: int
    calculation_limit_mesos: int


class BudgetDistribution(BaseModel):
    step_mesos: int
    probabilities: list[float]
    mean_success_probability: float
    rounding_unit_mesos: int
    calculation_limit_mesos: int


class StarForceEstimateResult(BaseModel):
    expected_replacement_cost: float
    expected_cost: float
    expected_attempts: float
    expected_booms: float
    attempt_estimates: list[AttemptEstimate] = Field(default_factory=list)
    meso_estimates: list[MesoEstimate] = Field(default_factory=list)
    budget_distribution: BudgetDistribution | None = None


class UpgradeFlameWeightsRequest(RequestModel):
    all_stat_pct_value: float = Field(ge=0, allow_inf_nan=False)
    secondary_stat_value: float = Field(ge=0, allow_inf_nan=False)
    attack_value: float = Field(ge=0, allow_inf_nan=False)
    boss_damage_pct_value: float = Field(ge=0, allow_inf_nan=False)


class UpgradePotentialWeightsRequest(RequestModel):
    base_stat_pct_value: float = Field(ge=0, allow_inf_nan=False)
    attack_pct_value: float = Field(ge=0, allow_inf_nan=False)
    crit_damage_pct_value: float = Field(ge=0, allow_inf_nan=False)


class CurrentPotentialLine(RequestModel):
    effect: str
    value: float = Field(allow_inf_nan=False)

    @field_validator('effect')
    @classmethod
    def supported_effect(cls, value):
        if value not in (*calculator.EFFECTS, 'ALL_STAT_PCT'):
            raise ValueError('Unknown potential effect.')
        return value


class CurrentFlameLine(RequestModel):
    option: str
    stage: int = Field(ge=1, le=10, strict=True)

    @field_validator('option')
    @classmethod
    def supported_option(cls, value):
        if value not in (*flames.ARMOR_OPTION_TYPES, *flames.WEAPON_OPTION_TYPES):
            raise ValueError('Unknown flame option.')
        return value


class LadderingCopyRequest(RequestModel):
    current_star_force: int = Field(default=0, ge=0, le=30, strict=True)
    current_flames: list[CurrentFlameLine] = Field(default_factory=list, max_length=4)
    current_potential: list[CurrentPotentialLine] = Field(default_factory=list, max_length=3)


class GolluxTransferRequest(RequestModel):
    donor_star: int = Field(default=0, ge=0, le=30, strict=True)
    donor_target: int = Field(default=26, ge=16, le=30, strict=True)
    donor_cost_mesos: float = Field(default=0, ge=0, le=1e15, strict=True, allow_inf_nan=False)
    tier_up_cost_mesos: float | None = Field(default=None, ge=0, le=1e15, strict=True, allow_inf_nan=False)
    restore_trace: bool = Field(default=True, strict=True)

    @model_validator(mode='after')
    def donor_range(self):
        if self.donor_star > self.donor_target:
            raise ValueError('Donor stars exceed the maximum transfer star.')
        return self


class LadderingRequest(RequestModel):
    transfer: GolluxTransferRequest | None = None
    start_star: int = Field(ge=0, le=30, strict=True)
    second_copy: LadderingCopyRequest | None = None
    minimum_flame_score: float = Field(default=0, ge=0, le=1e9, strict=True, allow_inf_nan=False)
    minimum_potential_score: float = Field(default=0, ge=0, le=1e9, strict=True, allow_inf_nan=False)


class MagnificentSoulStat(RequestModel):
    effect: str = Field(max_length=50)
    value: float = Field(ge=0, le=100000, allow_inf_nan=False, strict=True)


class EquipmentSoulLine(RequestModel):
    option_id: str = Field(max_length=80)
    source_rank: Literal['normal', 'rare', 'epic', 'unique', 'legendary']


class EquipmentSoulRequest(RequestModel):
    region: Literal['KMS']
    magnificent: bool = Field(strict=True)
    amplification: int = Field(default=0, ge=0, le=4, strict=True)
    rank: Literal['rare', 'epic', 'unique', 'legendary'] = 'rare'
    lines: list[EquipmentSoulLine] = Field(default_factory=list, max_length=3)
    amplification_pity: int = Field(default=0, ge=0, le=50, strict=True)
    tier_up_pity: int = Field(default=0, ge=0, le=451, strict=True)
    ether_prices: dict[int, Annotated[int, Field(ge=0, le=10**15, strict=True)]] = Field(default_factory=dict)
    miracle_time: bool = Field(default=False, strict=True)
    genesis_liberated: bool = Field(default=False, strict=True)
    magnificent_stats: list[MagnificentSoulStat] = Field(default_factory=list, max_length=3)


class UpgradeEquipmentRequest(RequestModel):
    soul: EquipmentSoulRequest | None = None
    time_limited: bool = Field(default=False, strict=True)

    laddering: LadderingRequest | None = None

    @model_validator(mode='after')
    def laddering_star_cap(self):
        if self.laddering:
            if self.slot == 'secondary' and self.name.startswith('Astra '):
                raise ValueError('Astra secondaries cannot be laddered.')
            if self.laddering.transfer and (self.name != 'Source of Suffering' or self.equipment_level != 160
                                           or self.slot.split('-', 1)[0] != 'pendant'):
                raise ValueError('Gollux transfer planning is only supported for Source of Suffering.')
            cap = equipment_upgrade.maximum_star_force(self.equipment_level, self.name, self.destiny_transcendence)
            if cap == 0 or self.laddering.start_star > cap or (self.laddering.second_copy and self.laddering.second_copy.current_star_force > cap):
                raise ValueError('Laddering stars must be within this equipment’s Star Force cap.')
        return self
    minimum_cooldown_seconds: int = Field(default=0, ge=0, le=6, strict=True)

    @model_validator(mode='after')
    def cooldown_hat_only(self):
        if self.minimum_cooldown_seconds and (self.slot != 'hat' or self.potential_equipment_type != 'hat'):
            raise ValueError('A cooldown minimum is only supported for hats.')
        return self
    replacement_cost_mesos: float | None = Field(default=None, ge=0, le=1e15, allow_inf_nan=False, strict=True)
    safeguard_by_star: dict[int, Annotated[bool, Field(strict=True)]] = Field(default_factory=dict)

    @field_validator('safeguard_by_star')
    @classmethod
    def supported_starforce_safeguards(cls, value):
        if any(star not in (15, 16, 17) for star in value):
            raise ValueError('Safeguard is only available from 15 to 17 stars.')
        return value

    mode_by_star: dict[int, Annotated[int, Field(strict=True)]] = Field(default_factory=dict)

    @field_validator('mode_by_star')
    @classmethod
    def supported_starforce_modes(cls, value):
        for star, mode in value.items():
            if star not in range(15, 22) or mode not in (range(1, 4) if star <= 17 else range(1, 5)):
                raise ValueError('Invalid per-star enhancement mode.')
        return value

    name: str = Field(min_length=1, max_length=200)
    slot: str = Field(max_length=16, pattern=r'^(ring-[1-4]|pendant-[1-2]|hat|emblem|face|badge|eye|earring|medal|weapon|top|shoulder|secondary|shield|pocket|belt|bottom|gloves|cape|shoes|android|heart)$')
    equipment_level: int = Field(gt=0, le=300, strict=True)
    equipment_type: Literal['armor', 'weapon']
    potential_equipment_type: str | None = None
    current_star_force: int = Field(ge=0, le=30, strict=True)
    max_star_force: int | None = Field(default=None, ge=0, le=30, strict=True)
    current_potential: list[CurrentPotentialLine] = Field(default_factory=list, max_length=3)
    current_flames: list[CurrentFlameLine] = Field(default_factory=list, max_length=4)
    boss_equipment: bool = False
    base_weapon_offense: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    scrolling_weapon_offense: int = Field(default=0, ge=0, le=100000, strict=True)
    destiny_transcendence: int | None = Field(default=None, ge=1, le=2, strict=True)

    @model_validator(mode='after')
    def destiny_equipment(self):
        from backend.calc.equipment_soul import validate_equipment_soul
        validate_equipment_soul(self.model_dump())
        destiny = self.name.startswith('Destiny ')
        if self.destiny_transcendence is not None and not destiny:
            raise ValueError('Transcendence applies only to Destiny weapons.')
        if destiny:
            if 'mode_by_star' not in self.model_fields_set:
                self.mode_by_star = starforce.default_enhancement_modes(self.destiny_transcendence)
            if self.slot != 'weapon' or self.equipment_type != 'weapon' or self.equipment_level != 250:
                raise ValueError('Destiny weapons require a level-250 weapon configuration.')
            stage = self.destiny_transcendence or 1
            cap = equipment_upgrade.maximum_star_force(250, self.name, stage)
            if (stage == 1 and self.current_star_force != 22) or (stage == 2 and not 12 <= self.current_star_force <= cap):
                raise ValueError('First Transcendence is fixed at 22; second Transcendence supports 12–25 stars.')
            if self.max_star_force is not None and self.max_star_force > cap:
                raise ValueError('Destiny upgrade target exceeds its Transcendence cap.')
            if self.laddering and (stage == 1 or (self.laddering.second_copy and self.laddering.second_copy.current_star_force < 12)):
                raise ValueError('Destiny laddering requires second Transcendence and a spare at 12–25 stars.')
        if self.scrolling_weapon_offense and self.equipment_type != 'weapon':
            raise ValueError('Scrolling offense applies only to weapons.')
        return self

    @field_validator('potential_equipment_type')
    @classmethod
    def supported_potential_type(cls, value):
        if value is not None and value not in calculator.EQUIPMENT_TYPES:
            raise ValueError(f'potential_equipment_type must be one of {calculator.EQUIPMENT_TYPES}')
        return value


class EquipmentUpgradePlanRequest(RequestModel):
    soul_amplification_enabled: bool = Field(default=False, strict=True)
    laddering_enabled: bool = Field(default=False, strict=True)
    include_overall: bool = Field(default=False, strict=True)
    soul_weights: dict[str, Annotated[float, Field(ge=0, le=100000, allow_inf_nan=False)]] = Field(default_factory=dict)
    categories: list[Literal['starforce', 'flames', 'potential', 'soul']] = Field(
        default_factory=lambda: ['starforce', 'flames', 'potential'], min_length=1, max_length=4)
    main_stat: Literal['STR', 'DEX', 'INT', 'LUK', 'HP'] | Annotated[
        tuple[Literal['STR', 'DEX', 'INT', 'LUK'], ...], Field(min_length=1, max_length=3)]
    secondary_stats: tuple[Literal['STR', 'DEX', 'INT', 'LUK', 'HP'], ...] = Field(max_length=3)
    offense_stat: Literal['ATT', 'MATT']
    cube_type: Literal['red', 'black'] = 'black'
    cube_sale: bool = Field(default=False, strict=True)
    flame_weights: UpgradeFlameWeightsRequest
    potential_weights: UpgradePotentialWeightsRequest
    shining_starforce_sunday: bool = Field(default=False, strict=True)
    mvp_rank: Literal['none', 'silver', 'gold', 'diamond_plus'] = 'none'
    equipment: list[UpgradeEquipmentRequest] = Field(min_length=1, max_length=40)

    @model_validator(mode='after')
    def distinct_stats(self):
        if len(set(self.secondary_stats)) != len(self.secondary_stats):
            raise ValueError('secondary_stats must be distinct.')
        main_stats = flames.primary_stats(self.main_stat)
        if len(set(main_stats)) != len(main_stats):
            raise ValueError('primary stats must be distinct.')
        if set(main_stats).intersection(self.secondary_stats):
            raise ValueError('main_stat must not appear in secondary_stats.')
        return self


@app.post('/api/flame-probability', response_model=FlameProbabilityResult, dependencies=[Depends(calculation_slot)])
def flame_probability(request: FlameProbabilityRequest):
    """Probability of meeting the target flame score on one roll."""
    data = request.config
    try:
        config = flames.FlameConfig(
            equipment_level=data.equipment_level,
            equipment_type=data.equipment_type,
            boss_equipment=data.boss_equipment,
            flame_type=data.flame_type,
            main_stat=data.main_stat,
            secondary_stats=data.secondary_stats,
            offense_stat=data.offense_stat,
            weights=flames.ScoreWeights(**data.weights.model_dump()),
            base_weapon_offense=data.base_weapon_offense,
            weapon_offense_by_stage=data.weapon_offense_by_stage,
        )
        # Same unrounded distribution and fsum threshold as probability_at_least;
        # reuse it for the chart instead of running the engine a second time.
        distribution = flames.FlameProbabilityEngine(config).score_distribution(decimals=None)
        chance = fsum(probability for score, probability in distribution.items()
                      if score >= request.target_score)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    chance = min(1.0, max(0.0, chance))
    return FlameProbabilityResult(
        target_score=request.target_score,
        probability=chance,
        percentage=chance * 100,
        one_in=1 / chance if chance else None,
        score_distribution=flame_histogram(distribution),
    )


@app.get('/api/starforce-costs')
def starforce_costs(
    level: Annotated[int, Field(gt=0, le=300)],
    shining_starforce_sunday: bool = False,
    mvp_rank: Literal['none', 'silver', 'gold', 'diamond_plus'] = 'none',
    superior_item: bool = False,
):
    """Return per-tap costs and outcome rates by star and Enhancement Mode."""
    try:
        base_costs = starforce.starforce_costs_by_star(level)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    return {
        'item_level': level,
        'shining_starforce_sunday': shining_starforce_sunday,
        'mvp_rank': mvp_rank,
        'superior_item': superior_item,
        'costs_by_star': [
            {
                'star': current_star,
                'base_cost': base_cost,
                'mode_rates': {
                    str(mode): (
                        None if current_star in (15, 16, 17) and mode == 4
                        else asdict(starforce.attempt_rates(
                            current_star,
                            mode,
                            shining_starforce_sunday=shining_starforce_sunday,
                        ))
                    )
                    for mode in range(1, 5)
                },
                'safeguard_rates': (
                    asdict(starforce.attempt_rates(
                        current_star,
                        safeguard=True,
                        shining_starforce_sunday=shining_starforce_sunday,
                    ))
                    if current_star in (15, 16, 17) else None
                ),
                'mode_costs': {
                    str(mode): (
                        int(base_cost * starforce.enhancement_mode_multiplier(
                            current_star,
                            1 if current_star in (15, 16, 17) and mode == 4 else mode,
                            safeguard=current_star in (15, 16, 17) and mode == 4,
                            shining_starforce_sunday=shining_starforce_sunday,
                            mvp_rank=mvp_rank,
                            superior_item=superior_item,
                        ))
                    )
                    for mode in range(1, 5)
                },
            }
            for current_star, base_cost in base_costs.items()
        ],
    }


@app.post('/api/starforce-estimate', response_model=StarForceEstimateResult, dependencies=[Depends(calculation_slot)])
def starforce_estimate(request: StarForceEstimateRequest):
    """Estimate expected mesos, attempts, and booms to reach a target star."""
    try:
        estimate = starforce.estimate_starforce(
            item_level=request.item_level,
            destiny_transcendence=request.destiny_transcendence,
            start_star=request.start_star,
            target_star=request.target_star,
            mode_15_17=request.mode_15_17,
            mode_18_21=request.mode_18_21,
            boom_reset_star=request.boom_reset_star,
            mode_by_star=request.mode_by_star,
            safeguard_15_17=request.safeguard_15_17,
            safeguard_by_star=request.safeguard_by_star,
            percentiles=request.percentiles,
            replacement_cost_mesos=request.replacement_cost_mesos,
            include_budget_distribution=request.include_budget_distribution,
            shining_starforce_sunday=request.shining_starforce_sunday,
            mvp_rank=request.mvp_rank,
            superior_item=request.superior_item,
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    require_finite(asdict(estimate))
    return StarForceEstimateResult(
        expected_replacement_cost=estimate.expected_replacement_cost,
        expected_cost=estimate.expected_cost,
        expected_attempts=estimate.expected_attempts,
        expected_booms=estimate.expected_booms,
        attempt_estimates=estimate.attempt_estimates,
        meso_estimates=estimate.meso_estimates,
        budget_distribution=estimate.budget_distribution,
    )


@app.post('/api/equipment-upgrade-plan', dependencies=[Depends(calculation_slot)])
def equipment_upgrade_plan(request: EquipmentUpgradePlanRequest):
    """Rank equipped items by current score, expected gain, and meso efficiency."""
    try:
        return require_finite(equipment_upgrade.equipment_upgrade_plan(request.model_dump()))
    except (ValueError, KeyError, OverflowError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
