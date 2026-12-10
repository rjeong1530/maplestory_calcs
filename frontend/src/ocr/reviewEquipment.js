import { EQUIPMENT_SLOTS, FIXED_RING_SLOT, equipmentChoices } from '../data/flameEquipment.js'

// Reuse picker eligibility; repeated positions share one manual identity choice.
export function reviewEquipmentChoices(equipmentClass) {
  const choices = new Map()
  for (const slot of EQUIPMENT_SLOTS.filter(slot => slot && slot !== 'android' && slot !== FIXED_RING_SLOT)) {
    for (const item of equipmentChoices(slot, equipmentClass)) {
      if (!choices.has(item.id)) choices.set(item.id, { item, slots: [] })
      choices.get(item.id).slots.push(slot)
    }
  }
  return [...choices.values()]
}

export function reviewDestinations(candidate, choices) {
  const field = candidate?.fields.equipment
  const id = field?.value?.id ?? (field?.details.candidates?.length === 1 ? field.details.candidates[0].id : null)
  const slots = choices.find(choice => choice.item.id === id)?.slots ?? []
  return slots.length > 1 && slots.every(slot => /^(ring|pendant)-/.test(slot)) ? slots : []
}
