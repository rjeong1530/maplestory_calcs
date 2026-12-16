import { apiRequest } from '../api.js'
import { FLAME_SLOTS, FIXED_RING_SLOT } from '../data/flameEquipment.js'

export function flameOptionsContext(equipment, offenseStat) {
  const item = equipment?.item
  if (!item || item.id !== equipment.id || equipment.slot === FIXED_RING_SLOT || !FLAME_SLOTS.has(item.slot)) {
    throw new Error('Choose resolved equipment that supports flames.')
  }
  const { equipment_level: level, equipment_type: type, base_weapon_offense: base } = item.config
  if (!Number.isInteger(level) || level < 1 || !['armor', 'weapon'].includes(type)) throw new Error('Invalid flame equipment configuration.')
  if (type === 'weapon' && (!['ATT', 'MATT'].includes(offenseStat) || !Number.isFinite(base) || base <= 0)) {
    throw new Error('Weapon flame validation requires its class offense stat and base offense.')
  }
  // Same configuration and parameter names as the existing EquipmentAnalysis editor.
  const boss = item.config.boss_equipment ?? item.currentBossEquipment ?? false
  const params = new URLSearchParams({ level: String(level), cube_type: 'black',
    boss_equipment: String(boss), flame_equipment_type: type })
  if (type === 'weapon') {
    params.set('offense_stat', offenseStat)
    params.set('base_weapon_offense', String(base))
  }
  return { key: JSON.stringify([equipment.id, equipment.slot, params.toString()]), params }
}

// Existing public option data only. No OCR text, pixels or screenshot metadata is sent.
export async function loadFlameOptions(equipment, { offenseStat, signal, request = apiRequest } = {}) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled.', 'AbortError')
  const { key, params } = flameOptionsContext(equipment, offenseStat)
  const data = await request(`/api/item-options?${params}`, { signal })
  if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled.', 'AbortError')
  return { key, data }
}
