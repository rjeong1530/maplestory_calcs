import test from 'node:test'
import assert from 'node:assert/strict'
import fixtures from './fixtures/flameItemOptions.json' with { type: 'json' }
import { FLAME_LABELS } from '../src/data/equipmentLines.js'
import { identifyEquipment } from '../src/ocr/equipmentIdentification.js'
import { detectTooltipLayout } from '../src/ocr/tooltipLayout.js'
import { parseFlameLine, extractFlamesFromLayout } from '../src/ocr/flameExtraction.js'
import { flameOptionsContext, loadFlameOptions } from '../src/ocr/flameOptions.js'

// API fixtures captured from unchanged backend.api.main.item_options; test-only,
// not formulas/tables used by the runtime parser. Parameters are recorded in JSON.
const armor = identifyEquipment({ name: 'Arcane Umbra Knight Gloves' }, { equipmentClass: 'Hero' }).equipment
const weapon = identifyEquipment({ name: 'Arcane Umbra Two-handed Sword' }, { equipmentClass: 'Hero' }).equipment
const magic = identifyEquipment({ name: 'Arcane Umbra Staff' }, { equipmentClass: 'Bishop' }).equipment
function snapshot(equipment = armor, key = 'armor', offenseStat) {
  return { key: flameOptionsContext(equipment, offenseStat).key, data: structuredClone(fixtures[key].data) }
}
function layout(lines, twoColumns = false) {
  const words = []
  function write(text, x, y) {
    for (const token of text.split(' ')) {
      const width = token.length * 5
      words.push({ text: token, confidence: 95, bbox: { x0: x, x1: x + width, y0: y, y1: y + 10 } })
      x += width + 4
    }
  }
  write('Aggregate STR +999', 10, 10) // Must never be treated as a flame.
  write('Expanded Bonus Stats', 10, 40)
  lines.forEach((text, index) => write(text, twoColumns && index % 2 ? 400 : 10, 65 + (twoColumns ? Math.floor(index / 2) : index) * 25))
  write('Bonus Potential', 10, 90 + lines.length * 25)
  write('STR +999%', 10, 115 + lines.length * 25)
  return detectTooltipLayout({ words })
}
const extract = (lines, extra = {}) => extractFlamesFromLayout(layout(lines), armor, { options: snapshot(), ...extra })
function displayed(option, values, tier = 4) {
  const percentage = option.endsWith('_PCT') ? '%' : ''
  return `${FLAME_LABELS[option].replace(/ %$/, '')}: ${values.map(({ value }) => Number(value.toFixed(2))).join(' + ')}${percentage} (Tier ${tier})`
}

test('all existing armor/weapon flame options use API values and canonical option/stage lines', () => {
  for (const [equipment, kind, offenseStat] of [[armor, 'armor'], [weapon, 'weapon', 'ATT'], [magic, 'magicWeapon', 'MATT']]) {
    const options = snapshot(equipment, kind, offenseStat)
    for (const row of options.data.flame_values) {
      const values = row.values.find(value => value.stage === 4).values
      const result = extractFlamesFromLayout(layout([displayed(row.option, values)]), equipment, { options, offenseStat })
      assert.equal(result.status, 'accepted', `${kind}: ${row.option}: ${JSON.stringify(result.lines)}`)
      assert.deepEqual(result.updates, { currentFlames: [{ option: row.option, stage: 4 }] })
    }
  }
})

test('four unique lines in two columns are preserved, without reading other sections', () => {
  const result = extractFlamesFromLayout(layout(['STR +44 (Tier 4)', 'DEX +55 [T5]', 'Attack +4 (Stage 4)', 'All Stats +3% (Tier 3)'], true), armor, { options: snapshot() })
  assert.equal(result.status, 'accepted')
  assert.equal(result.flames.length, 4)
  assert.deepEqual(new Set(result.flames.map(line => line.option)), new Set(['STR', 'DEX', 'ATT', 'ALL_STAT_PCT']))
  assert.ok(result.flames.every(line => Object.keys(line).join(',') === 'option,stage'))
})

test('missing or unreadable tiers infer only from a unique API value', () => {
  for (const line of ['STR +44', 'STR +44 (Tier ?)', 'Tier ? STR +44']) {
    const result = extract([line])
    assert.equal(result.status, 'accepted')
    assert.equal(result.lines[0].inferred, true)
    assert.deepEqual(result.flames, [{ option: 'STR', stage: 4 }])
  }
  const options = snapshot()
  const rows = options.data.flame_values.find(row => row.option === 'STR').values
  rows.find(row => row.stage === 5).values = structuredClone(rows.find(row => row.stage === 4).values)
  const ambiguous = extract(['STR +44 (Tier ?)'], { options })
  assert.equal(ambiguous.lines[0].reason, 'ambiguous-tier')
  assert.deepEqual(ambiguous.updates, {})
  assert.equal(extract(['STR +44 (Tier 4)'], { options }).status, 'accepted')
})

test('invalid tiers, unavailable boss tiers and inconsistent values reject without inference', () => {
  for (const text of ['STR +44 (Tier 8)', 'STR +44 (Tier 0)', 'STR +44 (Tier -1)', 'STR +44 (Tier 4.5)', 'STR +44 (Tier 2)', 'STR +55 (Tier 4)']) {
    const result = extract([text])
    assert.equal(result.lines[0].status, 'rejected', text)
    assert.deepEqual(result.updates, {})
  }
})

test('dual stats preserve both named values and do not decompose aggregate totals', () => {
  const options = snapshot()
  const row = options.data.flame_values.find(row => row.option === 'STR+DEX').values.find(row => row.stage === 4)
  const value = row.values[0].value
  for (const text of [`STR + DEX +${value} (Tier 4)`, `DEX + STR +${value} / +${value} (Tier 4)`]) {
    assert.deepEqual(extract([text], { options }).flames, [{ option: 'STR+DEX', stage: 4 }])
  }
  assert.equal(extract([`STR + DEX ${value} + ${value + 1} (Tier 4)`]).lines[0].reason, 'tier-value-conflict')
  assert.equal(extract(['STR +44 (20 + 24)']).lines[0].status, 'manual-review')
})

test('missing section, missing values, unknown units and unsupported options remain unresolved', () => {
  const missing = extractFlamesFromLayout({ sections: [] }, armor, { options: snapshot() })
  assert.equal(missing.reason, 'bonus-stats-missing')
  assert.deepEqual(missing.updates, {})
  for (const line of ['STR (Tier 4)', 'All Stats +4', 'STR +44%', 'STR +??', 'Attack Speed +1', 'Critical Damage +8%']) {
    assert.notEqual(extract([line]).status, 'accepted', line)
    assert.deepEqual(extract([line]).updates, {})
  }
})

test('duplicates and overflow never silently deduplicate or truncate', () => {
  const duplicate = extract(['STR +44 (Tier 4)', 'STR +44 (Tier 4)', 'Attack +4 (Tier 4)'])
  assert.equal(duplicate.lines[0].reason, 'duplicate-option')
  assert.equal(duplicate.lines[1].reason, 'duplicate-option')
  assert.deepEqual(duplicate.flames, [{ option: 'ATT', stage: 4 }])
  assert.deepEqual(duplicate.updates, {})
  assert.equal(extract(['STR +44', 'DEX +44', 'INT +44', 'LUK +44', 'Attack +4'], { acceptPartial: true }).reason, 'too-many-flame-lines')
})

test('partial proposals retain valid lines, but require explicit partial acceptance for a patch', () => {
  const lines = ['STR +44 (Tier 4)', 'Critical Rate +8%']
  const partial = extract(lines)
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.flames, [{ option: 'STR', stage: 4 }])
  assert.deepEqual(partial.updates, {})
  assert.deepEqual(extract(lines, { acceptPartial: true }).updates, { currentFlames: [{ option: 'STR', stage: 4 }] })
})

test('weapon offense restrictions and stale item-option snapshots are enforced', () => {
  const options = snapshot(weapon, 'weapon', 'ATT')
  const rejected = extractFlamesFromLayout(layout(['Magic Attack +4 (Tier 4)']), weapon, { options, offenseStat: 'ATT' })
  assert.equal(rejected.lines[0].status, 'rejected')
  assert.equal(rejected.lines[0].reason, 'option-unavailable')
  assert.equal(extractFlamesFromLayout(layout(['STR +44']), magic, { options, offenseStat: 'MATT' }).reason, 'missing-or-stale-item-options')
  assert.equal(extract(['STR +44'], { options: null }).reason, 'missing-or-stale-item-options')
  assert.equal(extractFlamesFromLayout(layout(['STR +44']), null, { options }).reason, 'unsupported-or-unresolved-equipment')
})

test('malformed tables cannot validate or infer a flame', () => {
  for (const data of [null, {}, { flame_options: ['STR'], flame_stages: [4], flame_values: [null, { option: 'STR', values: [{ stage: 4, values: [null] }] }] }]) {
    const options = { ...snapshot(), data }
    assert.deepEqual(extract(['STR +44'], { options }).updates, {})
  }
  assert.equal(parseFlameLine('STR +44 (Tier 4) (Tier 5)').reason, 'multiple-tier-indicators')
})

test('non-boss option stages come from API rather than assumed boss tier ranges', () => {
  const item = identifyEquipment({ name: 'Tyrant Hyades Belt' }, { equipmentClass: 'Hero' }).equipment
  const nonBoss = { ...item, item: { ...item.item, config: { ...item.item.config, boss_equipment: false } } }
  const options = snapshot(nonBoss, 'nonBoss')
  const values = options.data.flame_values.find(row => row.option === 'STR').values.find(row => row.stage === 1).values
  assert.equal(extractFlamesFromLayout(layout([displayed('STR', values, 1)]), nonBoss, { options }).status, 'accepted')
  assert.equal(extractFlamesFromLayout(layout(['STR +44 (Tier 7)']), nonBoss, { options }).lines[0].reason, 'tier-unavailable')
})

test('option loader sends only existing numeric configuration parameters and propagates cancellation', async () => {
  let calls = 0
  const request = async (path, init) => {
    calls++
    const url = new URL(path, 'https://local.test')
    assert.equal(url.pathname, '/api/item-options')
    assert.deepEqual(Object.fromEntries(url.searchParams), { level: '200', cube_type: 'black', boss_equipment: 'true',
      flame_equipment_type: 'weapon', offense_stat: 'MATT', base_weapon_offense: '353' })
    assert.ok(init.signal)
    return fixtures.magicWeapon.data
  }
  const controller = new AbortController()
  const loaded = await loadFlameOptions(magic, { offenseStat: 'MATT', request, signal: controller.signal })
  assert.equal(loaded.key, flameOptionsContext(magic, 'MATT').key)
  controller.abort()
  await assert.rejects(loadFlameOptions(magic, { offenseStat: 'MATT', request, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls, 1)
})
