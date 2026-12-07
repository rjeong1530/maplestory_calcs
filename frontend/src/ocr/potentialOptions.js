import { apiRequest } from '../api.js'
import { FIXED_RING_SLOT, potentialEquipmentType } from '../data/flameEquipment.js'

export function potentialOptionsContext(equipment) {
  const item = equipment?.item
  if (!item || item.id !== equipment.id || !equipment.slot || equipment.slot === FIXED_RING_SLOT) {
    throw new Error('Choose resolved equipment with main potential.')
  }
  const type = potentialEquipmentType(equipment.slot, item)
  const level = item.config?.equipment_level
  if (!type || !Number.isInteger(level) || level < 1) throw new Error('This equipment does not support main potential.')
  // Match the existing recorded-stats editor's item-option query, not upgrade targets.
  const params = new URLSearchParams({ level: String(level), cube_type: 'black', potential_equipment_type: type })
  return { key: JSON.stringify([equipment.id, equipment.slot, params.toString()]), params }
}

export async function loadPotentialOptions(equipment, { signal, request = apiRequest } = {}) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled.', 'AbortError')
  const { key, params } = potentialOptionsContext(equipment)
  const data = await request(`/api/item-options?${params}`, { signal })
  if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled.', 'AbortError')
  return { key, data }
}
