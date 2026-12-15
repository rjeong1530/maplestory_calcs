import test from 'node:test'
import assert from 'node:assert/strict'
import { identifyEquipment, identifyEquipmentFromLayout } from '../src/ocr/equipmentIdentification.js'
import { extractStarForce, extractStarForceFromLayout, extractEquipmentFromLayout } from '../src/ocr/starforceExtraction.js'
import { detectTooltipLayout } from '../src/ocr/tooltipLayout.js'
import { tooltipFixture } from './fixtures/tooltipLayout.js'
import { equipmentChoices } from '../src/data/flameEquipment.js'

const name = 'Arcane Umbra Knight Gloves'
const hero = { equipmentClass: 'Hero' }
const gloves = () => identifyEquipment({ name }, hero).equipment

test('exact and normalized names resolve canonical IDs and catalog-backed equipment', () => {
  const exact = identifyEquipment({ name, level: 'REQ LEV : 2OO', job: 'REQ JOB : Warrior', type: 'Equipment Type: Gloves' }, hero)
  assert.equal(exact.status, 'resolved')
  assert.equal(exact.equipment.id, 1082695)
  assert.equal(exact.equipment.slot, 'gloves')
  assert.equal(exact.equipment.item.config.equipment_level, 200)
  assert.equal(identifyEquipment({ name: '  ARCANE UMBRA KNIGHT GLOVES ' }, hero).candidates[0].method, 'normalized')
})

test('character repair and fuzzy suggestions require confirmation, never auto-replace a name', () => {
  for (const text of ['Arcane Umbra Knight G1oves', 'Arcane Umbra Knight Glves']) {
    const match = identifyEquipment({ name: text }, hero)
    assert.equal(match.status, 'manual-selection')
    assert.equal(match.equipment, null)
    assert.ok(match.candidates.some(candidate => candidate.id === 1082695))
    assert.equal(identifyEquipment({ name: text }, { ...hero, selectionId: 1082695 }).status, 'resolved')
  }
  assert.equal(identifyEquipment({ name: 'an unknown equipment name' }, hero).status, 'rejected')
})

test('exact class-incompatible names and contradictory metadata never fall back to fuzzy matching', () => {
  for (const input of [{ name, level: 150 }, { name, type: 'Hat' }, { name, job: 'Magician' }]) {
    assert.equal(identifyEquipment(input, hero).status, 'rejected')
  }
  assert.equal(identifyEquipment({ name }, { equipmentClass: 'Bishop' }).status, 'rejected')
  assert.equal(identifyEquipment({ name }, { equipmentClass: 'Unknown' }).status, 'rejected')
  assert.equal(identifyEquipment({ name, level: '???' }, hero).status, 'manual-selection')
})

test('secondary-specific job eligibility and weapon eligibility come from existing picker', () => {
  assert.equal(identifyEquipment({ name: 'Deimos Shadow Shield' }, hero).status, 'rejected')
  assert.equal(identifyEquipment({ name: 'Deimos Shadow Shield' }, { equipmentClass: 'Shadower' }).status, 'resolved')
  const staff = equipmentChoices('weapon', 'Bishop').find(item => item.config.weapon_kind === 'staff')
  assert.equal(identifyEquipment({ name: staff.name }, hero).status, 'rejected')
})

test('known incompatible items retain specific rejection reasons through decorative name rows', () => {
  assert.equal(identifyEquipment({ name }, { equipmentClass: 'Bishop' }).reason, 'unsupported-for-class')
  assert.equal(identifyEquipment({ name: 'Deimos Shadow Shield' }, hero).reason, 'unsupported-for-class')
  assert.equal(identifyEquipment({ name }, { ...hero, slot: 'hat' }).reason, 'incompatible-slot')
  const layout = detectTooltipLayout(tooltipFixture())
  layout.identity.name = { status: 'ambiguous', candidates: [{ text: name }, { text: 'Untradeable' }] }
  layout.identity.requiredJob = { status: 'missing', candidates: [] }
  const result = identifyEquipmentFromLayout(layout, { equipmentClass: 'Bishop' })
  assert.equal(result.reason, 'unsupported-for-class')
  assert.equal(result.equipment, null)
  assert.deepEqual(result.candidates, [])
  layout.identity.requiredJob = { status: 'candidate', candidates: [{ text: 'Warrior' }] }
  assert.equal(identifyEquipmentFromLayout(layout, { equipmentClass: 'Bishop' }).reason, 'class-conflict')
  layout.identity.name.candidates = [{ text: 'Unknown item alpha' }, { text: 'Unknown item beta' }]
  assert.equal(identifyEquipmentFromLayout(layout, hero).reason, 'ambiguous-name')
})

test('repeated slots require position selection; fixed and unavailable slots reject', () => {
  const ring = equipmentChoices('ring-1', 'Hero')[0]
  const found = identifyEquipment({ name: ring.name }, hero)
  assert.equal(found.reason, 'ambiguous-slot')
  assert.deepEqual(found.candidates[0].slots, ['ring-1', 'ring-2', 'ring-3'])
  assert.equal(identifyEquipment({ name: ring.name }, { ...hero, slot: 'ring-2' }).equipment.slot, 'ring-2')
  for (const slot of ['ring-4', 'android', 'mount', 'unknown']) assert.equal(identifyEquipment({ name }, { ...hero, slot }).status, 'rejected')
  assert.equal(identifyEquipment({ name: 'Ring of Restraint' }, hero).status, 'rejected')
})

test('fuzzy ambiguity exposes candidates; metadata can narrow without bypassing confirmation', () => {
  const ambiguous = identifyEquipment({ name: 'Arcane Umbra Knight Glove' }, hero)
  assert.equal(ambiguous.reason, 'ambiguous-name')
  assert.ok(ambiguous.candidates.length > 1)
  const narrowed = identifyEquipment({ name: 'Arcane Umbra Knight Glove', type: 'Gloves' }, hero)
  assert.equal(narrowed.candidates.length, 1)
  assert.equal(narrowed.status, 'manual-selection')
  const result = identifyEquipment({ name: 'Arcane Umbra Knight' }, hero)
  // This truncated string is deliberately not strong enough for an automatic ID.
  assert.notEqual(result.status, 'resolved')
  const fuzzy = identifyEquipment({ name: 'Tyrant Hyade Belt', level: 150, type: 'Belt' }, hero)
  assert.equal(fuzzy.status, 'manual-selection')
  assert.ok(fuzzy.candidates.every(candidate => candidate.level === 150 && candidate.type === 'Belt'))
  assert.equal(identifyEquipment({ name }, { ...hero, selectionId: -1 }).status, 'rejected')
})

test('layout adapter respects ambiguous identity fields and passes canonical metadata', () => {
  const layout = detectTooltipLayout(tooltipFixture())
  assert.equal(identifyEquipmentFromLayout(layout, hero).equipment.id, 1082695)
  layout.identity.name.status = 'ambiguous'
  layout.identity.name.candidates.push({ ...layout.identity.name.candidates[0], text: 'Arcane Umbra Knight Gloves' })
  assert.equal(identifyEquipmentFromLayout(layout, hero).status, 'manual-selection')
})

test('Star Force current/max text produces only a currentStarForce update', () => {
  const equipment = gloves()
  const result = extractStarForce('Star Force : 25 Star (Max 30-Star)', equipment)
  assert.equal(result.status, 'accepted')
  assert.equal(result.observedMaximum, 30)
  assert.deepEqual(result.updates, { currentStarForce: 25 })
  assert.deepEqual(extractStarForce('Star Force : O Star (Max 3O-Star)', equipment).updates, { currentStarForce: 0 })
  assert.deepEqual(extractStarForce('Star Force : 2S Stars', equipment).updates, { currentStarForce: 25 })
  assert.equal(Object.hasOwn(equipment.item, 'currentStarForce'), false)
})

test('item limits and observed maxima reject conflicts without clamping or importing targets', () => {
  const equipment = identifyEquipment({ name: 'Tyrant Hyades Belt' }, hero).equipment
  assert.equal(extractStarForce('Star Force: 15 Star (Max 15-Star)', equipment).status, 'accepted')
  for (const text of ['Star Force: 16 Stars', 'Star Force: 10 Star (Max 30-Star)', 'Star Force: 15 Star (Max 10-Star)']) {
    assert.deepEqual(extractStarForce(text, equipment).updates, {})
    assert.equal(extractStarForce(text, equipment).status, 'rejected')
  }
  assert.equal(extractStarForce('Star Force: 31 Stars', gloves()).status, 'rejected')
})

test('unsupported equipment enhancements reject; missing/uncertain stars allow equipment-only import', () => {
  const emblem = equipmentChoices('emblem', 'Hero')[0]
  assert.equal(extractStarForce('Star Force: 0 Stars', identifyEquipment({ name: emblem.name }, hero).equipment).status, 'rejected')
  assert.equal(extractStarForce([], gloves()).status, 'missing')
  for (const text of ['★ ★ ☆', 'Star Force : -1 Stars', 'Star Force: 2.5 Stars', 'Star Force : ?? Star', 'Star Force: 25 Stars + Safeguard']) {
    assert.equal(extractStarForce(text, gloves()).status, 'manual-review')
  }
  assert.equal(extractStarForce(['Star Force: 20 Stars', 'Star Force: 21 Stars'], gloves()).reason, 'conflicting-starforce')
  assert.equal(extractStarForce('Star Force: 20 Stars', null).status, 'rejected')
  assert.equal(extractStarForceFromLayout(detectTooltipLayout(tooltipFixture()), gloves()).status, 'manual-review')
  const partial = extractEquipmentFromLayout(detectTooltipLayout(tooltipFixture()), hero)
  assert.equal(partial.identification.status, 'resolved')
  assert.deepEqual(partial.updates, {})
})
