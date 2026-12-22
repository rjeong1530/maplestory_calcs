import { importEquipment } from '../data/equipmentSave.js'
import { equipmentChoices } from '../data/flameEquipment.js'
import { isDestinyWeapon } from '../data/starforce.js'
import { enhancementSupport } from '../data/enhancementSupport.js'
import { mergeRecognitionDrafts, recognitionConflictRemovals } from './importDraft.js'

const fieldKeys = { starForce: 'currentStarForce', flames: 'currentFlames', potential: 'currentPotential' }
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
const change = (before, after) => ({ before, after, status: JSON.stringify(before) === JSON.stringify(after) ? 'unchanged'
  : before == null ? 'added' : after == null ? 'removed' : 'modified' })
const potential = line => line ? { effect: line.effect, value: Number(line.value) } : null

// Pure canonical comparison; no mutation, OCR, option lookup or persistence.
export function diffEquipment(current, proposed) {
  return [...new Set([...Object.keys(current), ...Object.keys(proposed)])].sort().map(slot => {
    const before = current[slot] ?? null, after = proposed[slot] ?? null
    const oldFlames = new Map((before?.currentFlames ?? []).map(line => [line.option, Number(line.stage)]))
    const newFlames = new Map((after?.currentFlames ?? []).map(line => [line.option, Number(line.stage)]))
    const flames = [...new Set([...oldFlames.keys(), ...newFlames.keys()])].sort().map(option => ({ option,
      ...change(oldFlames.get(option) ?? null, newFlames.get(option) ?? null) }))
    const potentials = Array.from({ length: Math.max(before?.currentPotential?.length ?? 0, after?.currentPotential?.length ?? 0) }, (_, index) => ({
      position: index + 1, ...change(potential(before?.currentPotential?.[index]), potential(after?.currentPotential?.[index])),
    }))
    const stars = change(before ? Number(before.currentStarForce ?? 0) : null, after ? Number(after.currentStarForce ?? 0) : null)
    const transcendence = change(isDestinyWeapon(before) ? before.destinyTranscendence ?? 1 : null,
      isDestinyWeapon(after) ? after.destinyTranscendence ?? 1 : null)
    const changed = transcendence.status !== 'unchanged' || stars.status !== 'unchanged' || flames.some(line => line.status !== 'unchanged') || potentials.some(line => line.status !== 'unchanged')
    return { slot, before, after, stars, flames, potentials,
      ...(transcendence.before !== null || transcendence.after !== null ? { transcendence } : {}), kind: !before ? 'added' : !after ? 'removed'
      : before.id !== after.id ? 'replaced' : changed ? 'updated' : 'unchanged' }
  })
}

// Compact only validated values and field dispositions. Never retain raw evidence here.
export function importReviewEntry(id, accepted, candidate, { label = '', selectedFields = Object.keys(fieldKeys), replacementConfirmed = false, flameOptions } = {}) {
  return { id, label, slot: accepted?.equipment.slot ?? candidate?.fields.equipment.value?.slot ?? null,
    accepted: accepted ? { equipment: { id: accepted.equipment.id, slot: accepted.equipment.slot }, updates: accepted.updates } : null,
    replacementConfirmed,
    flameOptions: flameOptions ? { equipmentId: candidate?.fields.equipment.value?.id, flame_values: flameOptions.flame_values } : null,
    fields: Object.entries(fieldKeys).map(([name, key]) => ({ name, key,
      status: !selectedFields.includes(name) ? 'excluded' : candidate?.fields[name]?.status ?? 'unresolved',
      imported: Boolean(accepted && Object.hasOwn(accepted.updates, key)),
      reason: accepted?.omitted?.[name] ?? candidate?.fields[name]?.reason ?? null })),
  }
}

export function createImportReview(baseline, entries) {
  const profile = importEquipment(baseline)
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('Duplicate review entries.')
  return freeze({ baseline, equipmentClass: profile.equipmentClass, entries: structuredClone(entries) })
}

export function refreshImportReview(review, profile) {
  if (importEquipment(profile).equipmentClass !== review.equipmentClass) throw new Error('Equipment class changed. Reopen screenshot import.')
  return createImportReview(profile, review.entries.map(entry => ({ ...entry, replacementConfirmed: false })))
}

export function previewImportChanges(review, selectedIds, { removals = [], replacements = [] } = {}) {
  const current = importEquipment(review.baseline)
  const selected = new Set(selectedIds)
  const entries = review.entries.filter(entry => selected.has(entry.id))
  const errors = []
  if (selected.size !== selectedIds.length || [...selected].some(id => !review.entries.some(entry => entry.id === id))) errors.push('Choose distinct, known equipment changes.')
  if (entries.some(entry => !entry.accepted)) errors.push('Resolve and confirm every selected item before applying changes.')
  let text = review.baseline, conflicts = []
  const proposals = entries.flatMap(entry => entry.accepted ? [entry.accepted] : [])
  try {
    conflicts = recognitionConflictRemovals(current, proposals)
    text = mergeRecognitionDrafts(review.baseline, proposals, { removeConflicts: true })
  } catch (error) { errors.push(error.message) }
  const proposed = importEquipment(text)
  const diffs = diffEquipment(current.equipment, proposed.equipment)
  const invalidSelection = errors.length > 0
  const rows = review.entries.map(entry => {
    const diff = diffs.find(row => row.slot === entry.slot)
    const included = selected.has(entry.id)
    const item = entry.slot && equipmentChoices(entry.slot, review.equipmentClass).find(item => item.id === entry.accepted?.equipment.id)
    const supported = enhancementSupport(item, entry.slot)
    const fields = entry.fields.map(field => ({ ...field,
      applicable: supported[field.name],
      status: supported[field.name] ? field.status : 'not applicable',
      imported: included && !invalidSelection && field.imported,
      disposition: !supported[field.name] ? 'This equipment does not support this enhancement.' : !included ? 'This screenshot is not applied; the comparison shows the final state from selected imports.' : invalidSelection ? 'Not applied until selection conflicts are resolved.' : field.imported ? field.status === 'partial' ? 'Only explicitly accepted valid lines are imported.' : 'Validated import.'
        : current.equipment[entry.slot]?.id === entry.accepted?.equipment.id ? 'Not imported; current value is preserved.' : 'Not imported; new equipment uses its default value.' }))
    const excluded = fields.filter(field => field.applicable && (!field.imported || field.status !== 'accepted'))
    const replacement = included && diff?.kind === 'replaced'
    if (replacement && !entry.replacementConfirmed && !replacements.includes(entry.id)) errors.push(`Confirm replacement in ${entry.slot}.`)
    return { ...entry, ...(diff ?? { kind: entry.slot && entry.accepted && !included ? 'unchanged' : 'unresolved', before: null, after: null, stars: change(null, null), flames: [], potentials: [] }),
      selected: included, eligible: Boolean(entry.accepted), fields, excluded, attention: !entry.accepted || (included && (excluded.length > 0 || replacement || errors.length > 0)) }
  })
  const removed = conflicts.map(conflict => ({ ...diffs.find(row => row.slot === conflict.slot), ...conflict, id: `remove:${conflict.slot}`, attention: true }))
  for (const conflict of conflicts) if (!removals.includes(conflict.slot)) errors.push(`Confirm removal of ${conflict.slot} to resolve the equipment conflict.`)
  const counts = { recognized: review.entries.filter(entry => entry.slot).length, added: 0, updated: 0, replaced: 0, unchanged: 0,
    excluded: rows.filter(row => row.selected || !row.eligible).reduce((total, row) => total + row.excluded.length, 0), removed: removed.length }
  for (const row of rows.filter(row => row.selected && row.eligible)) if (Object.hasOwn(counts, row.kind)) counts[row.kind]++
  return { rows, removed, conflicts, counts, errors: [...new Set(errors)], text,
    canApply: entries.length > 0 && errors.length === 0 && [...rows.filter(row => row.selected), ...removed].some(row => row.kind !== 'unchanged') }
}

export function applyImportChanges(review, currentProfile, selectedIds, approvals) {
  if (currentProfile !== review.baseline) throw new Error('The setup draft changed. Refresh changes and review them before applying.')
  const preview = previewImportChanges(review, selectedIds, approvals)
  if (!preview.canApply) throw new Error(preview.errors.join(' ') || 'Select at least one eligible equipment change.')
  return preview.text
}
