import { importEquipment, exportEquipment } from '../data/equipmentSave.js'
import { equipmentChoices, FIXED_RING_SLOT } from '../data/flameEquipment.js'
import { POTENTIAL_LABELS, FLAME_LABELS } from '../data/equipmentLines.js'

// Complete profile validation, without changing state or silently removing another slot.
export function mergeRecognitionDraft(profile, accepted) {
  return mergeRecognitionDrafts(profile, [accepted])
}

export function mergeRecognitionDrafts(profile, proposals) {
  const current = importEquipment(profile)
  const destinations = new Set()
  const equipment = { ...current.equipment }
  for (const accepted of proposals) {
    const { slot, id } = accepted.equipment
    if (destinations.has(slot)) throw new Error(`Multiple screenshots target ${slot}. Choose distinct destination slots.`)
    destinations.add(slot)
    const item = equipmentChoices(slot, current.equipmentClass).find(choice => choice.id === id)
    if (!item || slot === FIXED_RING_SLOT) throw new Error('Choose supported equipment and a compatible destination slot.')
    if (Object.keys(accepted.updates).some(key => !['currentStarForce', 'currentFlames', 'currentPotential'].includes(key))) {
      throw new Error('Unsupported screenshot field.')
    }
    const previous = current.equipment[slot]
    const base = previous?.id === id ? previous : { ...item, currentStarForce: 0, currentPotential: [], currentFlames: [] }
    equipment[slot] = { ...base, ...accepted.updates }
  }
  const text = exportEquipment(equipment, current.equipmentClass, current.scoreWeights)
  importEquipment(text) // Includes overall/bottom conflicts and the entire unrelated set.
  return text
}

// Convert editor selections back into parser input; the pipeline validates them again.
export function editorCorrections(patch, options) {
  const edits = {}
  if (Object.hasOwn(patch, 'currentStarForce')) edits.starForce = `Star Force: ${patch.currentStarForce} Stars`
  if (patch.currentPotential) edits.potential = { rank: 'legendary', lines: patch.currentPotential.map(line =>
    line.effect && line.value !== '' ? `${POTENTIAL_LABELS[line.effect]?.replace(/\s*%$/, '')} ${line.value}${line.effect === 'COOLDOWN_SEC' ? ' sec' : '%'}` : '') }
  if (patch.currentFlames) edits.flames = patch.currentFlames.map(line => {
    const values = options?.flame?.data.flame_values.find(row => row.option === line.option)?.values.find(row => Number(row.stage) === Number(line.stage))?.values
    if (!values) return ''
    return `${FLAME_LABELS[line.option]} ${values.map(({ value }) => Number(value.toFixed(2))).join(' + ')} (Tier ${line.stage})`
  })
  return edits
}
