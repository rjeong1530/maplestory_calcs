import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewEquipmentChoices, reviewDestinations } from '../src/ocr/reviewEquipment.js'
import { identifyEquipment } from '../src/ocr/equipmentIdentification.js'

const choices = reviewEquipmentChoices('Hero')
const candidate = result => ({ fields: { equipment: { value: result.equipment, details: result } } })

test('review choices retain eligibility, deduplicate IDs and resolve unique destinations automatically', () => {
  assert.equal(new Set(choices.map(choice => choice.item.id)).size, choices.length)
  assert.ok(choices.every(choice => !choice.slots.includes('ring-4') && !choice.slots.includes('android')))
  for (const slot of ['hat', 'gloves', 'earring']) {
    const choice = choices.find(choice => choice.slots.length === 1 && choice.slots[0] === slot)
    const result = identifyEquipment({ name: choice.item.name }, { equipmentClass: 'Hero', selectionId: choice.item.id })
    assert.equal(result.equipment.slot, slot)
    assert.deepEqual(reviewDestinations(candidate(result), choices), [])
  }
})

test('only repeated ring and pendant positions require selection, also after an explicit choice', () => {
  for (const prefix of ['ring', 'pendant']) {
    const choice = choices.find(choice => choice.slots.length > 1 && choice.slots.every(slot => slot.startsWith(prefix + '-')))
    const context = { equipmentClass: 'Hero', selectionId: choice.item.id }
    const unresolved = identifyEquipment({ name: choice.item.name }, context)
    assert.equal(unresolved.reason, 'ambiguous-slot')
    assert.equal(unresolved.equipment, null)
    assert.deepEqual(reviewDestinations(candidate(unresolved), choices), choice.slots)
    const selected = identifyEquipment({ name: choice.item.name }, { ...context, slot: choice.slots[1] })
    assert.equal(selected.equipment.slot, choice.slots[1])
    assert.deepEqual(reviewDestinations(candidate(selected), choices), choice.slots)
  }
  assert.deepEqual(reviewDestinations(null, choices), [])
})
