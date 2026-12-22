import test from 'node:test'
import assert from 'node:assert/strict'
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { maxStarForceForEquipment, minimumStarForceForEquipment, destinyTranscendencePatch, replacementCostForEquipment } from '../src/data/starforce.js'
import { exportEquipment, importEquipment, restoreEquipment } from '../src/data/equipmentSave.js'
import { buildUpgradeRequest, DEFAULT_UPGRADE_SETTINGS, DEFAULT_FLAME_WEIGHTS } from '../src/data/equipmentUpgrade.js'
import { extractStarForce } from '../src/ocr/starforceExtraction.js'
import { mergeRecognitionDraft } from '../src/ocr/importDraft.js'
import { importReviewEntry, createImportReview, previewImportChanges, applyImportChanges } from '../src/ocr/importChanges.js'
import { DEFAULT_LADDERING, secondCopyItem, updateSecondCopy } from '../src/data/laddering.js'
import { DESTINY_SECOND_MODES, enhancementModesForEquipment, defaultEnhancementModes } from '../src/data/starforce.js'

const weapon = () => equipmentChoices('weapon', 'Demon Slayer').find(item => item.name === 'Destiny Axe')

test('shared Destiny policy defaults survive persistence and planner requests without replacing explicit settings', () => {
  const preset = { 15: 2, 16: 2, 17: 3, 18: 1, 19: 1, 20: 3, 21: 3 }
  assert.deepEqual(DESTINY_SECOND_MODES, preset)
  const item = { ...weapon(), destinyTranscendence: 2 }
  assert.deepEqual(enhancementModesForEquipment(item), preset)
  assert.deepEqual(defaultEnhancementModes(1), {})
  assert.deepEqual(enhancementModesForEquipment({ ...item, name: 'Arcane weapon', config: { weapon_series: 'arcane' } }), {})
  for (const configured of [undefined, {}, { 15: 1, 20: 4 }]) {
    const selected = { ...item, starForceModes: configured, starForceSafeguards: { 16: true } }
    const restored = importEquipment(exportEquipment({ weapon: selected }, 'Demon Slayer')).equipment.weapon
    assert.deepEqual(restored.starForceModes, configured ?? preset)
    assert.deepEqual(restored.starForceSafeguards, { 16: true })
    const request = buildUpgradeRequest({ weapon: restored }, { main: 'STR', secondary: ['DEX'], offense: 'ATT' }, DEFAULT_FLAME_WEIGHTS, DEFAULT_UPGRADE_SETTINGS)
    assert.deepEqual(request.equipment[0].mode_by_star, configured ?? preset)
    assert.equal(request.equipment[0].replacement_cost_mesos, 10e9)
  }
  const edited = { ...preset, 15: 1 }
  assert.deepEqual(defaultEnhancementModes(2, edited), edited)
  assert.deepEqual(defaultEnhancementModes(1, edited), edited)
})

test('Destiny state changes keep enhancements and overrides, and enforce stage-specific limits', () => {
  const first = { ...weapon(), currentPotential: [{ effect: 'STR_PCT', value: 13 }], currentFlames: [{ option: 'ATT', stage: 7 }] }
  assert.equal(first.currentStarForce, 22)
  assert.equal(maxStarForceForEquipment(first), 22)
  assert.equal(minimumStarForceForEquipment(first), 22)
  const second = { ...first, ...destinyTranscendencePatch(first, 2) }
  assert.equal(second.currentStarForce, 22)
  assert.equal(maxStarForceForEquipment(second), 25)
  assert.equal(minimumStarForceForEquipment(second), 12)
  assert.equal(replacementCostForEquipment(second), 10e9)
  assert.equal(replacementCostForEquipment({ ...second, replacementCostMesos: 1e9 }), 1e9)
  assert.equal(replacementCostForEquipment({ name: 'Astra Shield', slot: 'secondary' }), 1e9)
  assert.equal(destinyTranscendencePatch({ ...second, replacementCostMesos: 42 }, 1).replacementCostMesos, 42)
  assert.deepEqual(second.currentPotential, first.currentPotential)
  assert.deepEqual(second.currentFlames, first.currentFlames)
})

test('version-1 JSON and localStorage restoration retain explicit states and scrolling offense', () => {
  const item = { ...weapon(), destinyTranscendence: 2, currentStarForce: 12, maxStarForce: 25,
    scrollingWeaponOffense: 30, replacementCostMesos: 2e9, currentFlames: [{ option: 'STR', stage: 6 }] }
  const text = exportEquipment({ weapon: item }, 'Demon Slayer')
  const result = importEquipment(text).equipment.weapon
  for (const key of ['destinyTranscendence', 'currentStarForce', 'maxStarForce', 'scrollingWeaponOffense', 'replacementCostMesos']) assert.equal(result[key], item[key])
  const legacy = JSON.parse(text)
  delete legacy.equipment.weapon.destiny_transcendence
  delete legacy.equipment.weapon.max_star_force
  legacy.equipment.weapon.current_star_force = 22
  legacy.equipment.weapon.max_star_force = 30
  assert.equal(importEquipment(JSON.stringify(legacy)).equipment.weapon.destinyTranscendence, 1)
  assert.equal(importEquipment(JSON.stringify(legacy)).equipment.weapon.maxStarForce, 22)
  assert.equal(restoreEquipment({ weapon: { id: item.id } }, 'Demon Slayer').weapon.currentStarForce, 22)
  for (const changes of [{ current_star_force: 11 }, { current_star_force: 26 }, { max_star_force: 26 }, { destiny_transcendence: 1, current_star_force: 12 }]) {
    const invalid = JSON.parse(text)
    Object.assign(invalid.equipment.weapon, changes)
    assert.throws(() => importEquipment(JSON.stringify(invalid)))
  }
  const payload = buildUpgradeRequest({ weapon: result }, { main: 'STR', secondary: ['DEX'], offense: 'ATT' }, DEFAULT_FLAME_WEIGHTS, DEFAULT_UPGRADE_SETTINGS).equipment[0]
  assert.equal(payload.destiny_transcendence, 2)
  assert.equal(payload.base_weapon_offense, 358)
  assert.equal(payload.scrolling_weapon_offense, 30)
  assert.equal(payload.max_star_force, 25)
})

test('Destiny spare defaults and preserved ladder settings stay within stage-two bounds', () => {
  const item = { ...weapon(), destinyTranscendence: 2, laddering: { ...DEFAULT_LADDERING } }
  assert.equal(secondCopyItem(item).currentStarForce, 22)
  const settings = updateSecondCopy(item.laddering, { currentPotential: [{ effect: 'STR_PCT', value: 13 }] }, item)
  assert.equal(settings.second_copy.current_star_force, 22)
  settings.second_copy.current_star_force = 25
  const first = { ...item, laddering: settings, ...destinyTranscendencePatch(item, 1) }
  const restored = importEquipment(exportEquipment({ weapon: first }, 'Demon Slayer')).equipment.weapon
  assert.deepEqual(restored.laddering, settings)
  const payload = buildUpgradeRequest({ weapon: restored }, { main: 'STR', secondary: ['DEX'], offense: 'ATT' }, DEFAULT_FLAME_WEIGHTS, DEFAULT_UPGRADE_SETTINGS)
  assert.equal(payload.equipment[0].laddering, undefined)
})

test('OCR 22 stars without Max 25 preserves the existing Transcendence state', () => {
  const item = weapon(), match = { item, id: item.id, slot: 'weapon' }
  const read = extractStarForce('Star Force: 22 Stars (Max 30-Star)', match)
  assert.equal(read.status, 'accepted')
  assert.equal(read.updates.destinyTranscendence, undefined)
  for (const stage of [1, 2]) {
    const profile = exportEquipment({ weapon: { ...item, destinyTranscendence: stage } }, 'Demon Slayer')
    const merged = mergeRecognitionDraft(profile, { equipment: match, updates: read.updates })
    assert.equal(importEquipment(merged).equipment.weapon.destinyTranscendence, stage)
  }
  for (const star of [12, 23, 25]) {
    const read = extractStarForce(`Star Force: ${star} Stars (Max 25-Star)`, match)
    assert.equal(read.status, 'accepted')
    assert.equal(read.updates.destinyTranscendence, 2)
    const merged = mergeRecognitionDraft(exportEquipment({ weapon: item }, 'Demon Slayer'), { equipment: match, updates: read.updates })
    assert.equal(importEquipment(merged).equipment.weapon.currentStarForce, star)
    assert.equal(importEquipment(merged).equipment.weapon.destinyTranscendence, 2)
  }
  assert.equal(extractStarForce('Star Force: 26 Stars', match).status, 'rejected')
})

test('OCR Max 25 identifies Part 2 at 22 stars and permits a state-only review change', () => {
  const item = { ...weapon(), currentFlames: [{ option: 'STR', stage: 6 }], currentPotential: [{ effect: 'STR_PCT', value: 13 }] }
  const match = { item, id: item.id, slot: 'weapon' }
  for (const heading of ['Star Force: 22 Stars (Max 25-Star)', 'Star Force : 22 Star (Max: 25 Stars)']) {
    const read = extractStarForce(heading, match)
    assert.equal(read.status, 'accepted')
    assert.equal(read.updates.destinyTranscendence, 2)
    assert.equal(read.itemLimit, 25)
    const baseline = exportEquipment({ weapon: item }, 'Demon Slayer')
    const accepted = { equipment: match, updates: { ...read.updates, currentFlames: item.currentFlames, currentPotential: item.currentPotential } }
    const candidate = { fields: Object.fromEntries(['starForce', 'flames', 'potential'].map(key => [key, { status: 'accepted' }])) }
    const review = createImportReview(baseline, [importReviewEntry('destiny', accepted, candidate)])
    const preview = previewImportChanges(review, ['destiny'])
    assert.equal(preview.canApply, true)
    assert.equal(preview.rows[0].stars.status, 'unchanged')
    assert.deepEqual(preview.rows[0].transcendence, { before: 1, after: 2, status: 'modified' })
    assert.equal(preview.counts.updated, 1)
    const saved = importEquipment(applyImportChanges(review, baseline, ['destiny'])).equipment.weapon
    assert.equal(saved.destinyTranscendence, 2)
    assert.equal(saved.currentStarForce, 22)
    assert.deepEqual(saved.currentFlames, item.currentFlames)
    assert.deepEqual(saved.currentPotential, item.currentPotential)
  }
  for (const heading of ['Star Force: 22 Stars', 'Star Force: 22 Stars (Max 22-Star)', 'Star Force: 22 Stars (Max 30-Star)']) {
    assert.equal(extractStarForce(heading, match).updates.destinyTranscendence, undefined)
  }
  const conflict = extractStarForce(['Star Force: 22 Stars (Max 25-Star)', 'Star Force: 22 Stars (Max 30-Star)'], match)
  assert.equal(conflict.status, 'manual-review')
  assert.deepEqual(conflict.updates, {})
  const other = equipmentChoices('weapon', 'Demon Slayer').find(item => item.config.weapon_series === 'arcane')
  assert.equal(extractStarForce('Star Force: 22 Stars (Max 25-Star)', { item: other, id: other.id, slot: 'weapon' }).updates.destinyTranscendence, undefined)
})
