import catalog from '../data/equipment_140_250.json' with { type: 'json' }
import { CLASS_FAMILIES, EQUIPMENT_SLOTS, FIXED_RING_SLOT, equipmentChoices } from '../data/flameEquipment.js'

export const normalizeEquipmentText = text => String(text ?? '').normalize('NFKC').toLowerCase()
  .replace(/[’‘`]/g, "'").replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
const repairedKey = text => normalizeEquipmentText(text.replace(/\|/g, 'l')).replace(/0/g, 'o').replace(/[1il]/g, 'l').replace(/rn/g, 'm')
const slots = [...new Set(EQUIPMENT_SLOTS.filter(slot => slot && slot !== 'android' && slot !== FIXED_RING_SLOT))]
const classes = [...new Set(Object.values(CLASS_FAMILIES).flat())]
const records = catalog.map(item => ({ item, key: normalizeEquipmentText(item.name), repaired: repairedKey(item.name) }))
const typeAliases = { gloves: 'glove', earring: 'earrings', 'eye accessory': 'eye decoration', heart: 'mechanical heart',
  'shoulder': 'shoulder accessory', pocket: 'pocket item', outfit: 'overall' }
const jobAliases = { mage: 'Magician', magician: 'Magician', archer: 'Bowman', bowman: 'Bowman',
  warrior: 'Warrior', thief: 'Thief', pirate: 'Pirate', all: 'All', shared: 'All', 'all jobs': 'All' }

function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] !== b[j - 1]))
    previous = row
  }
  return previous[b.length]
}

function metadata(input) {
  const issues = []
  let level = null, job = null, type = null
  if (input.level != null && input.level !== '') {
    const raw = String(input.level).replace(/^(?:req(?:uired)?\.?\s*(?:level|lev|lv)\.?)\s*[:：]?\s*/i, '').trim()
    const corrected = raw.replace(/^L[vVyY]\.\s*/i, '').replace(/[oO]/g, '0').replace(/[Il|]/g, '1')
    if (/^\d{1,3}$/.test(corrected) && Number(corrected) > 0) level = Number(corrected)
    else issues.push('unreadable-level')
  }
  if (input.job) {
    const key = normalizeEquipmentText(String(input.job).replace(/^(?:req(?:uired)?\.?\s*(?:job|class)|job)\s*[:：]?\s*/i, ''))
    job = jobAliases[key] ?? classes.find(name => normalizeEquipmentText(name) === key) ?? null
    if (!job) issues.push('unreadable-job')
  }
  if (input.type) {
    const key = normalizeEquipmentText(String(input.type).replace(/^(?:equipment type|item type|weapon type|category|type)\s*[:：]\s*/i, ''))
    type = typeAliases[key] ?? key
    if (!catalog.some(item => normalizeEquipmentText(item.equipment_type) === type || normalizeEquipmentText(item.slot) === type)) issues.push('unreadable-type')
  }
  return { level, job, type, issues }
}

// Pure suggestions. Always resolve eligibility through the same picker as manual setup.
export function identifyEquipment(input, { equipmentClass, slot, selectionId } = {}) {
  const reject = reason => ({ status: 'rejected', reason, candidates: [], equipment: null })
  if (!classes.includes(equipmentClass)) return reject('invalid-class')
  if (slot !== undefined && !slots.includes(slot)) return reject('unsupported-slot')
  if (typeof input?.name !== 'string' || !input.name.trim() || input.name.length > 200) return reject('invalid-name')
  const name = input.name.trim(), key = normalizeEquipmentText(name)
  let method = 'exact', matches = records.filter(record => record.item.name === name)
  if (!matches.length) { method = 'normalized'; matches = records.filter(record => record.key === key) }
  if (!matches.length) { method = 'repaired'; matches = records.filter(record => record.repaired === repairedKey(name)) }
  if (!matches.length && key.length >= 6) {
    method = 'fuzzy'
    const limit = Math.min(4, Math.floor(key.length * 0.16))
    matches = records.filter(record => Math.abs(record.key.length - key.length) <= limit)
      .map(record => ({ ...record, distance: distance(key, record.key) })).filter(record => record.distance <= limit)
      .sort((a, b) => a.distance - b.distance || a.item.itemid - b.item.itemid)
  }
  if (!matches.length) return reject('unsupported-equipment')
  // Never replace an exact but incompatible name with a similar eligible item.
  const details = metadata(input)
  const families = Object.entries(CLASS_FAMILIES).filter(([, members]) => members.includes(equipmentClass)).map(([name]) => name)
  if (details.job && details.job !== 'All' && details.job !== equipmentClass && !families.includes(details.job)) return reject('class-conflict')
  const candidateSlots = slot ? [slot] : slots
  const eligible = new Map()
  for (const position of candidateSlots) for (const choice of equipmentChoices(position, equipmentClass)) {
    if (!eligible.has(choice.id)) eligible.set(choice.id, { item: choice, slots: [] })
    eligible.get(choice.id).slots.push(position)
  }
  if (['exact', 'normalized'].includes(method) && !matches.some(({ item }) => eligible.has(item.itemid))) {
    const available = (item, job) => {
      const position = item.slot === 'overall' ? 'top' : item.slot === 'ring' ? 'ring-1' : item.slot === 'pendant' ? 'pendant-1' : item.slot
      return slots.includes(position) && equipmentChoices(position, job).some(choice => choice.id === item.itemid)
    }
    if (slot && matches.some(({ item }) => available(item, equipmentClass))) return reject('incompatible-slot')
    if (matches.some(({ item }) => classes.some(job => available(item, job)))) return reject('unsupported-for-class')
    return reject('unsupported-equipment')
  }
  const candidates = matches.filter(({ item }) => eligible.has(item.itemid))
    .filter(({ item }) => details.level === null || item.level === details.level)
    .filter(({ item }) => !details.type || details.issues.includes('unreadable-type')
      || normalizeEquipmentText(item.equipment_type) === details.type || normalizeEquipmentText(item.slot) === details.type)
    .filter(({ item }) => !details.job || details.job === 'All' || !Object.hasOwn(CLASS_FAMILIES, details.job)
      || item.class.includes('All') || item.class.includes(details.job))
    .map(({ item, distance: edits = 0 }) => ({ id: item.itemid, name: item.name, level: item.level,
      type: item.equipment_type, slots: eligible.get(item.itemid).slots, method, edits }))
  if (!candidates.length) return reject('incompatible-or-conflicting-metadata')
  if (selectionId !== undefined && !candidates.some(candidate => candidate.id === selectionId)) return reject('invalid-manual-selection')
  const selected = selectionId === undefined ? candidates.length === 1 ? candidates[0] : null : candidates.find(c => c.id === selectionId)
  const requiresReview = details.issues.length > 0 || (selectionId === undefined && ['repaired', 'fuzzy'].includes(method))
  const resolved = selected && selected.slots.length === 1 && !requiresReview
  return { status: resolved ? 'resolved' : 'manual-selection', reason: details.issues.length ? 'unreadable-metadata'
    : !selected ? 'ambiguous-name' : selected.slots.length > 1 ? 'ambiguous-slot' : requiresReview ? 'ocr-name-correction' : null,
  candidates, issues: details.issues, equipment: resolved ? { id: selected.id, slot: selected.slots[0], item: eligible.get(selected.id).item } : null }
}

export function identifyEquipmentFromLayout(layout, context) {
  const input = {}
  for (const [field, key] of [['name', 'name'], ['level', 'level'], ['requiredJob', 'job'], ['type', 'type']]) {
    const evidence = layout.identity[field]
    if (field === 'name' && evidence.status === 'ambiguous') continue
    if (evidence.status === 'ambiguous') return { status: 'manual-selection', reason: `ambiguous-${field}`, candidates: [], equipment: null }
    if (evidence.status === 'candidate') input[key] = evidence.candidates[0].text
  }
  if (layout.identity.name.status === 'ambiguous') {
    // Decorative stars, trade notices and item categories also occupy name rows.
    // Resolve only a unique catalog-matching row; never choose by destination ID.
    const results = layout.identity.name.candidates.map(row => ({ row, result: identifyEquipment({ ...input, name: row.text }, context) }))
    const matches = results.map(({ result }) => result).filter(result => result.status !== 'rejected')
    if (matches.length === 1) return matches[0]
    // Preserve a known item's rejection instead of calling decorative name rows ambiguous.
    // This only improves diagnostics: rejected identities never become import candidates.
    if (!matches.length) {
      const known = results.filter(({ row }) => records.some(record => record.key === normalizeEquipmentText(row.text)))
      if (known.length === 1) return known[0].result
    }
    return { status: 'manual-selection', reason: 'ambiguous-name', candidates: [], equipment: null }
  }
  return identifyEquipment(input, context)
}
