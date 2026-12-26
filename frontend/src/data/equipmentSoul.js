import config from '../../../backend/data/soul_kms.json' with { type: 'json' }

export const soulConfig = config
export const soulRanks = Object.keys(config.potential)
export const soulEligible = item => item?.config?.equipment_type === 'weapon'
  && item.config.equipment_level >= config.mechanics.minimum_weapon_level
  && !item.timeLimited
export const soulRequiresLiberation = item => /^(Sealed )?Genesis /.test(item?.name ?? '')

export function newEquipmentSoul() {
  return { region: 'KMS', magnificent: true, amplification: 0, rank: 'rare', lines: [],
    amplification_pity: 0, tier_up_pity: 0, ether_prices: {}, miracle_time: false,
    genesis_liberated: false, magnificent_stats: [] }
}

export function soulOptions(rank, index) {
  return Object.keys(config.potential[rank].lines[String(index + 1)].option_probabilities_percent)
}

export const normalizeEquipmentSoul = soul => ({ ...newEquipmentSoul(), ...soul })

export function validEquipmentSoul(soul, item) {
  if (!soul || !soulEligible(item) || soul.region !== 'KMS' || soul.magnificent !== true) return false
  if (Object.keys(soul).some(key => !Object.hasOwn(newEquipmentSoul(), key))) return false
  soul = normalizeEquipmentSoul(soul)
  const integer = (n, max) => Number.isInteger(n) && n >= 0 && n <= max
  if (!integer(soul.amplification, 4) || !soulRanks.includes(soul.rank)) return false
  if (soulRequiresLiberation(item) && soul.genesis_liberated !== true) return false
  if (!integer(soul.amplification_pity, config.amplification[soul.amplification + 1]?.pity_failures ?? 0)
    || !integer(soul.tier_up_pity, soul.amplification ? config.potential[soul.rank].pity_failures ?? 0 : 0)) return false
  if (!Array.isArray(soul.lines) || ![0, 3].includes(soul.lines.length)
    || (!soul.amplification && (soul.lines.length || soul.rank !== 'rare'))) return false
  if (soul.lines.some((line, index) => !line || !soulOptions(soul.rank, index).includes(line.option_id)
    || Object.keys(line).some(key => !['option_id', 'source_rank'].includes(key))
    || config.options[line.option_id].source_rank !== line.source_rank)) return false
  if (typeof soul.miracle_time !== 'boolean' || typeof soul.genesis_liberated !== 'boolean') return false
  if (!soul.ether_prices || typeof soul.ether_prices !== 'object' || Array.isArray(soul.ether_prices)
    || Object.entries(soul.ether_prices).some(([level, cost]) => !/^[1-4]$/.test(level) || !integer(cost, 1e15))) return false
  return Array.isArray(soul.magnificent_stats) && soul.magnificent_stats.length <= 3
    && soul.magnificent_stats.every(line => line && Object.values(config.options).some(option => option.effect === line.effect)
      && Object.keys(line).every(key => ['effect', 'value'].includes(key))
      && typeof line.value === 'number' && Number.isFinite(line.value) && line.value >= 0
      && line.value <= (line.effect === 'IED_PCT' ? 100 : 100000))
}

// Identity is the source of truth. Never persist an amplified displayed value.
export function soulLineStats(soul) {
  if (!soul?.amplification) return []
  return soul.lines.map(line => ({ effect: config.options[line.option_id].effect,
    value: Number(config.options[line.option_id].values[soul.amplification].amount) }))
}

export function changeSoulAmplification(soul, amplification) {
  return { ...soul, amplification, amplification_pity: 0,
    ...(amplification === 0 ? { rank: 'rare', lines: [], tier_up_pity: 0 } : {}) }
}
