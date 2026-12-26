import { effectLabels } from '../ui/potentialLabels.js'

export const rankLabel = rank => rank[0].toUpperCase() + rank.slice(1)
export const soulUpgradeLabel = entry => entry.soul_steps?.map(step => ({
  amplification: 'Amplification', tier_up: 'Tier-up', rolling: 'Roll potential lines',
})[step]).join(' → ') || entry.soul_action || 'Soul upgrade'
const flatLabels = { STR: 'STR', DEX: 'DEX', INT: 'INT', LUK: 'LUK', ATT: 'ATT', MAGIC_ATT: 'MATT',
  MAX_HP: 'Max HP', MAX_MP: 'Max MP', ALL_STATS: 'All stats', DEF: 'Defense', SPEED: 'Speed', JUMP: 'Jump' }

export function optionLabel(option, level) {
  const value = option?.values[level]
  if (!value) return 'No Soul Potential'
  if (option.effect.endsWith('_RECOVERY_ON_ATTACK')) {
    return `${option.effect.startsWith('HP') ? 'HP' : 'MP'} recovery +${value.amount} (${value.trigger_chance_percent}% on attack)`
  }
  const label = effectLabels[option.effect] ?? flatLabels[option.effect] ?? option.effect
  return option.effect.endsWith('_PCT') ? `${label.replace(/ %$/, '')} +${value.amount}%` : `${label} +${value.amount}`
}

export function lineChoices(catalog, rank, order, index) {
  const pools = catalog.line_pools[rank]
  return order === 'ordered' ? pools[index] : [...new Map(pools.flat().map(option => [option.option_id, option])).values()]
}

export function reconcileLines(ids, catalog, rank, order = 'ordered') {
  return ids.map((id, index) => lineChoices(catalog, rank, order, index).some(option => option.option_id === id) ? id : '')
}

function whole(value, label, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value)
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(number) || number < 0 || number > max) throw new Error(`${label} must be a whole number from 0 to ${max}.`)
  return number
}

export function tierUpPayload(fields, catalog, budget) {
  const current = catalog.ranks.indexOf(fields.current)
  const target = catalog.ranks.indexOf(fields.target)
  if (current < 0 || target < current) throw new Error('Choose a target rank at or above the current rank.')
  const pity = current === target ? 0 : catalog.tiers[fields.current].pity_failures
  if (typeof fields.miracle !== 'boolean') throw new Error('Miracle Time must be on or off.')
  return { region: catalog.region, current_rank: fields.current, target_rank: fields.target,
    pity_count: whole(fields.pity, 'Pity count', pity), miracle_time: fields.miracle, budget: whole(budget, 'Budget') }
}

export function rollingPayload(fields, catalog, budget) {
  if (!catalog.ranks.includes(fields.rank) || !catalog.amplification_levels.includes(Number(fields.level))) throw new Error('Choose a supported rank and amplification level.')
  const totals = {}
  for (const row of fields.totals) {
    if (!catalog.total_effects.includes(row.effect)) throw new Error('Unsupported total stat target.')
    if (Object.hasOwn(totals, row.effect)) throw new Error('Use each stat once; all requirements are combined.')
    if (String(row.target).trim() === '' || !Number.isFinite(Number(row.target)) || Number(row.target) < 0) throw new Error('Stat targets must be finite, nonnegative numbers.')
    totals[row.effect] = Number(row.target)
  }
  if (!['ordered', 'unordered'].includes(fields.order)) throw new Error('Choose ordered or unordered targets.')
  const valid = reconcileLines(fields.lines, catalog, fields.rank, fields.order)
  if (valid.some((id, index) => id !== fields.lines[index])) throw new Error('A selected line is unavailable at this rank or position.')
  if (!Object.keys(totals).length && !valid.some(Boolean)) throw new Error('Select an exact line or a minimum total stat.')
  const payload = { region: catalog.region, rank: fields.rank, amplification_level: Number(fields.level),
    target: { minimum_totals: totals, lines: valid.map(id => id ? { option_id: id } : null), order: fields.order }, budget: whole(budget, 'Budget') }
  if (fields.useCurrent) {
    const current = reconcileLines(fields.currentLines, catalog, fields.rank)
    if (current.length !== 3 || current.some((id, index) => !id || id !== fields.currentLines[index])) throw new Error('Select all three valid current lines, in order.')
    payload.current_lines = current
  }
  return payload
}
