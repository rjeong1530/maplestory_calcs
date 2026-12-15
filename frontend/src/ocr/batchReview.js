import { equipmentIssue } from './reviewEquipment.js'
import { batchRequirements } from './batchSession.js'
import { FLAME_LABELS, POTENTIAL_LABELS, formatFlameTotals } from '../data/equipmentLines.js'

export const batchFlameTotals = formatFlameTotals

export const batchFieldLabels = { starForce: 'Star Force', flames: 'Flames', potential: 'Potential' }


export function batchReviewState(row, rows, equipment, equipmentClass) {
  if (row.status === 'queued') return { ready: false, label: 'Waiting' }
  if (row.status === 'recognizing') return { ready: false, label: 'Reading screenshot' }
  if (row.status === 'cancelled') return { ready: false, label: 'Paused' }
  if (!row.candidate) return { ready: false, label: 'Could not read screenshot' }
  const needs = batchRequirements(row.candidate, row.fields, equipment, row.partialFlames)
  const match = row.candidate.fields.equipment.value
  if (needs.unresolved && ['unsupported-for-class', 'class-conflict', 'unsupported-equipment', 'incompatible-slot'].includes(row.candidate.fields.equipment.reason)) return { ready: false, label: equipmentIssue(row.candidate.fields.equipment.reason, equipmentClass) }
  if (needs.unresolved) return { ready: false, label: row.status === 'needs-destination' ? 'Choose equipment position' : 'Check equipment' }
  if (rows.some(other => other.id !== row.id && other.candidate?.fields.equipment.value?.slot === match.slot)) return { ready: false, label: 'Destination already used' }
  if (((needs.incomplete || row.needsPartial) && !row.incomplete) || (row.needsPartial && row.fields.includes('flames') && !row.partialFlames)) return { ready: false, label: 'Review missing stats' }
  if (!row.fields.some(key => row.candidate.fields[key].status === 'accepted' || (key === 'flames' && row.partialFlames && row.candidate.fields[key].status === 'partial'))) return { ready: false, label: 'No supported stats selected' }
  return { ready: true, label: 'Ready to import' }
}

export function batchFieldValue(key, field) {
  if (field.reason === 'enhancement-not-applicable') return 'Not applicable to this equipment'
  if (field.status === 'unsupported') return 'Not supported — excluded'
  if (!['accepted', 'partial'].includes(field.status)) return 'Could not read — review needed'
  if (key === 'starForce') return `${field.value} stars`
  if (key === 'flames') return (field.value.map(line => `${FLAME_LABELS[line.option] ?? line.option} · Tier ${line.stage}`).join(', ') || 'No flame lines') + (field.status === 'partial' ? ' (some lines unreadable)' : '')
  return field.value.map(line => `${POTENTIAL_LABELS[line.effect]?.replace(/\s*%$/, '') ?? line.effect} ${line.value}${line.effect === 'COOLDOWN_SEC' ? ' sec' : '%'}`).join(', ') || 'No potential lines'
}
