import test from 'node:test'
import assert from 'node:assert/strict'
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { exportEquipment, importEquipment } from '../src/data/equipmentSave.js'
import { mergeRecognitionDraft, editorCorrections } from '../src/ocr/importDraft.js'
import { parsePotentialLine } from '../src/ocr/potentialExtraction.js'
import { parseFlameLine } from '../src/ocr/flameExtraction.js'
import { FLAME_WEIGHT_LABELS, POTENTIAL_WEIGHT_LABELS } from '../src/data/equipmentUpgrade.js'
import flame from './fixtures/flameItemOptions.json' with { type: 'json' }

const hat = equipmentChoices('hat', 'Hero').find(item => item.config.equipment_level === 200)
const gloves = equipmentChoices('gloves', 'Hero')[0]
const saved = { hat: { ...hat, currentStarForce: 17, currentPotential: [{ effect: 'STR_PCT', value: 13 }],
  currentFlames: [{ option: 'STR', stage: 4 }], maxStarForce: 22, starForceModes: { 17: 2 },
  starForceSafeguards: { 15: true }, replacementCostMesos: 123, minimumCooldownSeconds: 2 }, gloves }
const profile = exportEquipment(saved, 'Hero', { flame: { [Object.keys(FLAME_WEIGHT_LABELS)[0]]: 1 }, potential: { [Object.keys(POTENTIAL_WEIGHT_LABELS)[0]]: 1 } })

test('same-item OCR merge preserves unrecognized fields, unrelated equipment and score settings', () => {
  const original = importEquipment(profile)
  const merged = importEquipment(mergeRecognitionDraft(profile, { equipment: { id: hat.id, slot: 'hat' }, updates: { currentStarForce: 25 } }))
  assert.deepEqual(merged.equipment.hat, { ...original.equipment.hat, currentStarForce: 25 })
  assert.deepEqual(merged.equipment.gloves, original.equipment.gloves)
  assert.deepEqual(merged.scoreWeights, original.scoreWeights)
  assert.equal(importEquipment(profile).equipment.hat.currentStarForce, 17, 'review never mutates the saved profile')
})

test('replacement uses fresh catalog defaults and complete import validation rejects conflicts', () => {
  const replacement = equipmentChoices('hat', 'Hero').find(item => item.id !== hat.id)
  const merged = importEquipment(mergeRecognitionDraft(profile, { equipment: { id: replacement.id, slot: 'hat' }, updates: { currentStarForce: 10 } }))
  assert.deepEqual(merged.equipment.hat.currentPotential, [])
  assert.deepEqual(merged.equipment.hat.currentFlames, [])
  assert.equal(merged.equipment.hat.starForceModes, undefined)
  assert.equal(merged.equipment.hat.minimumCooldownSeconds, 0)
  const overall = equipmentChoices('top', 'Hero').find(item => item.overall)
  const bottom = equipmentChoices('bottom', 'Hero')[0]
  assert.throws(() => mergeRecognitionDraft(exportEquipment({ bottom }, 'Hero'), {
    equipment: { id: overall.id, slot: 'top' }, updates: {},
  }), /overall and bottom/)
  assert.throws(() => mergeRecognitionDraft(profile, { equipment: { id: hat.id, slot: 'hat' }, updates: { maxStarForce: 30 } }), /Unsupported/)
})

test('editor corrections preserve potential row positions, signs and API flame values', () => {
  const edits = editorCorrections({ currentPotential: [{ effect: 'STR_PCT', value: 13 }, { effect: '', value: '' },
    { effect: 'COOLDOWN_SEC', value: -2 }], currentFlames: [{ option: 'STR', stage: 4 }, { option: 'ALL_STAT_PCT', stage: 4 }] }, { flame: flame.armor })
  assert.equal(edits.potential.lines.length, 3)
  assert.equal(edits.potential.lines[1], '')
  assert.equal(parsePotentialLine(edits.potential.lines[2]).value, -2)
  assert.equal(parseFlameLine(edits.flames[0]).displayed.STR, 44)
  assert.equal(parseFlameLine(edits.flames[1]).option, 'ALL_STAT_PCT')
})
