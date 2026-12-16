import { FIXED_RING_SLOT, FLAME_SLOTS, potentialEquipmentType } from './flameEquipment.js'
import { supportsStarForce } from './starforce.js'

export function enhancementSupport(item, slot = item?.slot) {
  // Unknown equipment still needs review; never suppress unresolved fields.
  if (!item || !slot) return { starForce: true, flames: true, potential: true }
  const fixed = slot === FIXED_RING_SLOT
  return {
    starForce: !fixed && supportsStarForce(item, slot),
    flames: !fixed && FLAME_SLOTS.has(item.slot),
    potential: !fixed && Boolean(potentialEquipmentType(slot, item)),
  }
}
