import assert from 'node:assert/strict'
import test from 'node:test'
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { exportEquipment, importEquipment, restoreEquipment, serializeEquipment } from '../src/data/equipmentSave.js'
import { newEquipmentSoul, validEquipmentSoul, soulLineStats, changeSoulAmplification, soulEligible } from '../src/data/equipmentSoul.js'
import { destinyTranscendencePatch } from '../src/data/starforce.js'
import { buildUpgradeRequest, restoreUpgradeSettings, DEFAULT_FLAME_WEIGHTS } from '../src/data/equipmentUpgrade.js'
import { CLASS_STATS } from '../src/data/classStats.js'
import { saveEquipmentSelection, readEquipmentSelection } from '../src/data/equipmentStorage.js'

const weapon = equipmentChoices('weapon', 'Hero').find(item => item.name.startsWith('Destiny '))
const soul = { ...newEquipmentSoul(), amplification: 3, rank: 'legendary', amplification_pity: 12,
  lines: ['legendary:ATT_PCT', 'unique:ATT_PCT', 'unique:ALL_STATS_PCT'].map(option_id => ({ option_id, source_rank: option_id.split(':')[0] })),
  magnificent_stats: [{ effect: 'ATT_PCT', value: 3 }], ether_prices: { 4: 123456789 } }

test('Soul identities, pity, original bonus and prices survive JSON and localStorage', () => {
  const item = { ...weapon, currentStarForce: 22, soul }
  const imported = importEquipment(exportEquipment({ weapon: item }, 'Hero')).equipment.weapon
  assert.deepEqual(imported.soul, soul)
  let stored
  const browser = { localStorage: { setItem: (_key, value) => { stored = value }, getItem: () => stored }, document: { cookie: '' } }
  saveEquipmentSelection({ equipment: serializeEquipment({ weapon: item }) }, browser)
  const restored = restoreEquipment(readEquipmentSelection(browser).equipment, 'Hero')
  assert.deepEqual(restored.weapon.soul, soul)
  assert.equal('value' in restored.weapon.soul.lines[0], false)
})

test('legacy profiles remain unamplified and malformed Soul data is rejected or safely restored', () => {
  const item = { ...weapon, currentStarForce: 22 }
  assert.equal(importEquipment(exportEquipment({ weapon: item }, 'Hero')).equipment.weapon.soul?.amplification ?? 0, 0)
  const bad = { ...soul, lines: [{ option_id: 'unique:STR', source_rank: 'unique' }, ...soul.lines.slice(1)] }
  assert.throws(() => importEquipment(exportEquipment({ weapon: { ...item, soul: bad } }, 'Hero')), /Invalid equipment/)
  assert.equal(restoreEquipment({ weapon: { id: weapon.id, soul: bad } }, 'Hero').weapon.soul, undefined)
})

test('amplification rescales values without changing prime identities or the Magnificent bonus', () => {
  const changed = changeSoulAmplification(soul, 4)
  assert.deepEqual(changed.lines, soul.lines)
  assert.deepEqual(changed.magnificent_stats, soul.magnificent_stats)
  assert.equal(changed.amplification_pity, 0)
  assert.ok(soulLineStats(changed)[0].value > soulLineStats(soul)[0].value)
  assert.equal(changed.lines[1].source_rank, 'unique')
  assert.deepEqual(soulLineStats(changeSoulAmplification(soul, 0)), [])
})

test('Soul eligibility, exact ordered line ranks and pity are validated', () => {
  assert.equal(validEquipmentSoul(soul, weapon), true)
  assert.equal(soulEligible(equipmentChoices('hat', 'Hero')[0]), false)
  for (const patch of [{ region: 'GMS' }, { amplification: 5 }, { amplification_pity: 51 },
    { tier_up_pity: 1 }, { magnificent: false }, { lines: soul.lines.slice(1) }, { ether_prices: { 0: 2 } }]) {
    assert.equal(validEquipmentSoul({ ...soul, ...patch }, weapon), false)
  }
  const genesis = { ...weapon, name: 'Genesis Axe' }
  assert.equal(validEquipmentSoul(soul, genesis), false)
  assert.equal(validEquipmentSoul({ ...soul, genesis_liberated: true }, genesis), true)
})

test('Transcendence and planner requests preserve Soul while saved category choices remain intact', () => {
  const item = { ...weapon, soul }
  const upgraded = { ...item, ...destinyTranscendencePatch(item, 2) }
  assert.deepEqual(upgraded.soul, soul)
  const settings = restoreUpgradeSettings({ categories: ['starforce', 'soul'], soul_weights: { IED_PCT: 4 } })
  const payload = buildUpgradeRequest({ weapon: upgraded }, CLASS_STATS.Hero, DEFAULT_FLAME_WEIGHTS, settings)
  assert.deepEqual(payload.equipment[0].soul, soul)
  assert.deepEqual(payload.categories, ['starforce', 'soul'])
  assert.equal(payload.soul_weights.IED_PCT, 0)
  assert.deepEqual(restoreUpgradeSettings({ categories: ['starforce'] }).categories, ['starforce'])
})

test('IED resets to zero on restore, allows manual overrides and excludes obsolete weights', () => {
  const saved = { soul_weights: { IED_PCT: 4, DAMAGE_PCT: 5, CRIT_RATE_PCT: 2,
    MAX_HP_PCT: 9, MAX_HP: 9, MAX_MP_PCT: 9, MAX_MP: 9, DEF: 9, SPEED: 9,
    JUMP: 9, HP_RECOVERY_ON_ATTACK: 9, MP_RECOVERY_ON_ATTACK: 9 } }
  const settings = restoreUpgradeSettings(saved)
  assert.deepEqual(settings.soul_weights, { IED_PCT: '0' })
  const payload = buildUpgradeRequest({ weapon: { ...weapon, soul } }, CLASS_STATS.Hero,
    DEFAULT_FLAME_WEIGHTS, { ...settings, soul_weights: saved.soul_weights })
  assert.deepEqual(payload.soul_weights, { IED_PCT: 4 })
  assert.equal(payload.potential_weights.base_stat_pct_value, Number(settings.base_stat_pct_value))
})

test('amplification is opt-in, persists and reaches the planner request', () => {
  assert.equal(restoreUpgradeSettings({}).soul_amplification_enabled, false)
  for (const enabled of [false, true]) {
    const settings = restoreUpgradeSettings(JSON.parse(JSON.stringify({ soul_amplification_enabled: enabled })))
    assert.equal(settings.soul_amplification_enabled, enabled)
    assert.equal(buildUpgradeRequest({ weapon: { ...weapon, soul } }, CLASS_STATS.Hero,
      DEFAULT_FLAME_WEIGHTS, settings).soul_amplification_enabled, enabled)
  }
})

test('optional Soul defaults and null profiles match the API contract', () => {
  const base = { ...weapon, currentStarForce: 22 }
  const empty = JSON.parse(exportEquipment({ weapon: base }, 'Hero'))
  empty.equipment.weapon.soul = null
  assert.equal(importEquipment(JSON.stringify(empty)).equipment.weapon.soul, undefined)
  empty.equipment.weapon.soul = { region: 'KMS', magnificent: true }
  assert.deepEqual(importEquipment(JSON.stringify(empty)).equipment.weapon.soul, newEquipmentSoul())
  for (const patch of [{ amplification_pity: null }, { tier_up_pity: null }, { miracle_time: null },
    { genesis_liberated: 1 }, { lines: [{ ...soul.lines[0], value: 123 }, ...soul.lines.slice(1)] },
    { magnificent_stats: [{ effect: 'IED_PCT', value: 101 }] }]) {
    assert.equal(validEquipmentSoul({ ...soul, ...patch }, weapon), false)
  }
})

test('Sealed Genesis eligibility is conditional on the second liberation quest', () => {
  const sealed = { ...weapon, name: 'Sealed Genesis Axe' }
  assert.equal(soulEligible(sealed), true)
  assert.equal(validEquipmentSoul(soul, sealed), false)
  assert.equal(validEquipmentSoul({ ...soul, genesis_liberated: true }, sealed), true)
})
