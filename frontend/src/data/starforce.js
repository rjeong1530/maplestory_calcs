import destinyModes from '../../../backend/data/destiny_starforce_policy.json' with { type: 'json' }

export const DESTINY_SECOND_MODES = Object.freeze(destinyModes)
export const defaultEnhancementModes = (stage, configured) => configured ?? (stage === 2 ? DESTINY_SECOND_MODES : {})
export const enhancementModesForEquipment = item => defaultEnhancementModes(isDestinyWeapon(item) ? item.destinyTranscendence : null, item.starForceModes)

const LIMITED_SWEETWATER_ITEMS = new Set([
  'Sweetwater Shoes', 'Sweetwater Gloves', 'Sweetwater Cape',
])
const LIMITED_BADGES = new Set(['Ghost Ship Exorcist', 'Sengoku Hakase Badge'])

export const isDestinyWeapon = item => item?.config?.weapon_series === 'destiny' || item?.name?.startsWith('Destiny ') === true
export const minimumStarForceForEquipment = item => isDestinyWeapon(item) ? (item.destinyTranscendence === 2 ? 12 : 22) : 0
export const defaultStarForceForEquipment = item => isDestinyWeapon(item) ? 22 : 0
export function destinyTranscendencePatch(item, stage) {
  if (!isDestinyWeapon(item) || ![1, 2].includes(stage)) throw new Error('Choose a Destiny Transcendence state.')
  return { destinyTranscendence: stage, currentStarForce: 22, maxStarForce: stage === 2 ? 25 : 22,
    replacementCostMesos: item.replacementCostMesos ?? (stage === 2 ? 10_000_000_000 : 0) }
}

export function replacementCostForEquipment(item, slot = item?.slot ?? '') {
  return item.replacementCostMesos ??
    (isDestinyWeapon(item) && item.destinyTranscendence === 2 ? 10_000_000_000
      : slot.split('-')[0] === 'secondary' && item.name?.startsWith('Astra ') ? 1_000_000_000 : 0)
}

export function supportsStarForce(item, slot = item?.slot ?? '') {
  const type = slot.split('-')[0]
  const name = item?.name ?? ''
  return !['medal', 'badge', 'pocket','emblem'].includes(type)
    && (!['secondary', 'shield'].includes(type) || /^(Astra|Deimos)\b/i.test(name)
      || (type === 'secondary' && / Talisman$/i.test(name)))
}

export function maxStarForceForEquipment(item) {
  const level = item?.config?.equipment_level
  if (!Number.isInteger(level) || level < 0) return 0

  const name = item.name || ''
  if (isDestinyWeapon(item)) return item.destinyTranscendence === 2 ? 25 : 22
  if (name.startsWith('Elite Heliseum')) return 3
  if (name.startsWith('Nova ')) return 8
  if (name.includes('Tyrant')) return 15
  if (LIMITED_SWEETWATER_ITEMS.has(name)) return 15
  if (LIMITED_BADGES.has(name)) return 22
  if (level < 95) return 5
  if (level < 108) return 8
  if (level < 118) return 10
  if (level < 128) return 15
  if (level < 138) return 20
  return 30
}
