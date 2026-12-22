import { FIXED_RING_SLOT } from '../data/flameEquipment.js'
import { supportsStarForce, maxStarForceForEquipment, isDestinyWeapon } from '../data/starforce.js'
import { identifyEquipmentFromLayout } from './equipmentIdentification.js'
import { cleanTooltipHeading } from './layoutConfig.js'

// OCR corrections apply only inside explicitly labeled numeric fields.
const number = text => Number(text.replace(/[oO]/g, '0').replace(/[Il|]/g, '1').replace(/[sS]/g, '5'))
const numeric = '[0-9oOIl|sS]{1,2}'
const format = new RegExp(`^star\\s*force\\s*[:：]\\s*(${numeric})\\s*(?:stars?|★)(?:\\s*\\(\\s*max\\s*[:：]?\\s*(${numeric})\\s*[-–—]?\\s*stars?\\s*\\))?\\s*$`, 'i')

export function extractStarForce(texts, equipment) {
  const reject = reason => ({ status: 'rejected', reason, updates: {} })
  if (!equipment?.item || !Number.isInteger(equipment.id) || equipment.item.id !== equipment.id) return reject('unresolved-equipment')
  const { item, slot } = equipment
  if (slot === FIXED_RING_SLOT || !supportsStarForce(item, slot)) return reject('unsupported-starforce')
  const lines = (Array.isArray(texts) ? texts : [texts]).filter(text => typeof text === 'string' && text.trim())
  if (!lines.length) return { status: 'missing', updates: {} }
  const values = []
  for (const line of lines) {
    const clean = cleanTooltipHeading(line)
    const match = clean.replace(/\s*\(fully enhanced\)$/i, '').match(format)
    if (!match) return { status: 'manual-review', reason: 'unreadable-starforce', updates: {} }
    values.push({ current: number(match[1]), observedMaximum: match[2] === undefined ? null : number(match[2]) })
  }
  if (values.some(value => value.current !== values[0].current || value.observedMaximum !== values[0].observedMaximum)) {
    return { status: 'manual-review', reason: 'conflicting-starforce', updates: {} }
  }
  const { current, observedMaximum } = values[0]
  if (isDestinyWeapon(item)) {
    if (current < 12 || current > 25 || (observedMaximum !== null && ![22, 25, 30].includes(observedMaximum))
      || (observedMaximum !== null && current > observedMaximum)) return reject('starforce-limit-conflict')
    // Max 25 explicitly identifies second Transcendence, even at 22 stars.
    // A bare 22 or legacy generic Max 30 heading does not identify its state.
    const second = observedMaximum === 25 || current !== 22
    return { status: 'accepted', current, observedMaximum, itemLimit: second ? 25 : maxStarForceForEquipment(item),
      updates: { currentStarForce: current, ...(second ? { destinyTranscendence: 2 } : {}) } }
  }
  const limit = maxStarForceForEquipment(item)
  if (current > limit || (observedMaximum !== null && (observedMaximum !== limit || current > observedMaximum))) return reject('starforce-limit-conflict')
  // Maximum is evidence only, never a target override. This is the ONLY imported field.
  return { status: 'accepted', current, observedMaximum, itemLimit: limit, updates: { currentStarForce: current } }
}

export function extractStarForceFromLayout(layout, equipment) {
  return extractStarForce(layout.identity.starForce.candidates.map(candidate => candidate.text), equipment)
}

// Partial-import proposal only: callers still use the existing preview/Save flow.
export function extractEquipmentFromLayout(layout, context) {
  const identification = identifyEquipmentFromLayout(layout, context)
  const starForce = extractStarForceFromLayout(layout, identification.equipment)
  return { identification, starForce, updates: starForce.updates }
}
