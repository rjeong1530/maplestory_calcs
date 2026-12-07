import test from 'node:test'
import assert from 'node:assert/strict'
import fixtures from './fixtures/potentialItemOptions.json' with { type: 'json' }
import { POTENTIAL_LABELS } from '../src/data/equipmentLines.js'
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { identifyEquipment } from '../src/ocr/equipmentIdentification.js'
import { detectTooltipLayout } from '../src/ocr/tooltipLayout.js'
import { parsePotentialLine, extractPotentialFromLayout } from '../src/ocr/potentialExtraction.js'
import { potentialOptionsContext, loadPotentialOptions } from '../src/ocr/potentialOptions.js'

// Snapshots captured from unchanged backend.api.main.item_options. OCR is synthetic.
function equipment(slot, level = 200) {
  const item = equipmentChoices(slot, 'Hero').find(item => item.config.equipment_level === level)
  return identifyEquipment({ name: item.name }, { equipmentClass: 'Hero', slot }).equipment
}
const hat = equipment('hat'), gloves = equipment('gloves'), weapon = equipment('weapon'), accessory = equipment('ring-1')
const snapshot = (item = hat, key = 'hat200') => ({ key: potentialOptionsContext(item).key, data: structuredClone(fixtures[key].data) })
function layout(lines = [], { heading = 'Potential (Legendary)', banner, bonus = true, main = true } = {}) {
  const words = []
  let y = 10
  function row(text) {
    let x = 10
    for (const token of text.split(' ')) {
      words.push({ text: token, confidence: 95, bbox: { x0: x, x1: x + token.length * 5, y0: y, y1: y + 10 } })
      x += token.length * 5 + 4
    }
    y += 20
  }
  row('Equipment name')
  if (banner) row(banner)
  row('REQ LEV : 200')
  if (main) { row(heading); lines.forEach(row) }
  if (bonus) { row('Bonus Potential (Legendary)'); row('STR +109%') }
  return detectTooltipLayout({ words })
}
const extract = (lines, parameters = {}, settings = {}) => extractPotentialFromLayout(layout(lines, parameters), hat, { options: snapshot(), ...settings })
const lineText = (effect, value) => `${POTENTIAL_LABELS[effect].replace(/ %$/, '')}: ${value}${effect === 'COOLDOWN_SEC' ? ' sec' : '%'}`

test('wrapped cooldown lines join only adjacent valid syntax without losing duplicate positions', () => {
  const result = extract(['STR +13%', 'Skill Cooldowns', '-2 sec', 'Skill Cooldowns -2 sec'], { heading: '0 Potential : Legendary' })
  assert.equal(result.status, 'accepted')
  assert.deepEqual(result.potential.map(row => [row.effect, Number(row.value)]), [['STR_PCT', 13], ['COOLDOWN_SEC', -2], ['COOLDOWN_SEC', -2]])
})

test('all returned effects and per-line values map to existing schema using API snapshots', () => {
  for (const [item, kind] of [[hat, 'hat200'], [gloves, 'gloves200'], [weapon, 'weapon200'], [accessory, 'accessory200']]) {
    const options = snapshot(item, kind)
    for (const table of options.data.potential.values_by_line) for (const [effect, values] of Object.entries(table.values)) {
      for (const value of values) {
        const texts = options.data.potential.values_by_line.slice(0, table.line - 1).map(row => {
          const [key, choices] = Object.entries(row.values)[0]
          return lineText(key, choices[0])
        })
        texts.push(lineText(effect, value))
        const result = extractPotentialFromLayout(layout(texts), item, { options })
        assert.equal(result.status, 'accepted', `${kind} line ${table.line} ${effect} ${value}: ${JSON.stringify(result.lines)}`)
        assert.deepEqual(result.potential.at(-1), { effect, value })
      }
    }
  }
})

test('duplicate lines and signed cooldown values preserve order and emit only currentPotential', () => {
  const result = extract(['STR +13%', 'STR +13%', 'All Skill Cooldowns: −2 sec'])
  assert.equal(result.status, 'accepted')
  assert.deepEqual(result.updates, { currentPotential: [
    { effect: 'STR_PCT', value: 13 }, { effect: 'STR_PCT', value: 13 }, { effect: 'COOLDOWN_SEC', value: -2 },
  ] })
  assert.deepEqual(result.lines.map(line => line.unit), ['%', '%', 'seconds'])
  assert.equal(result.unsupportedSections[0].reason, 'bonus-potential-unsupported')
})

test('rank is explicit in a header, standalone section rank or item banner, never inferred from values', () => {
  for (const heading of ['Legendary Potential', 'Main Potential (Legendary)']) assert.equal(extract(['STR +13%'], { heading }).status, 'accepted')
  assert.equal(extract(['Legendary', 'STR +13%'], { heading: 'Main Potential' }).status, 'accepted')
  assert.equal(extract(['STR +13%'], { heading: 'Main Potential', banner: '(Legendary Item)' }).status, 'accepted')
  assert.equal(extract(['STR +13%'], { heading: 'Potential', bonus: false }).reason, 'potential-rank-missing')
  assert.equal(extract(['STR +13%'], { heading: 'Unique Potential', banner: '(Legendary Item)' }).reason, 'conflicting-potential-ranks')
})

test('missing, bonus-only, non-legendary and malformed sections have distinct outcomes', () => {
  assert.equal(extract([], { main: false, bonus: false }).status, 'missing')
  assert.equal(extract([], { main: false }).status, 'unsupported')
  for (const rank of ['Rare', 'Epic', 'Unique']) {
    const result = extract(['STR +13%'], { heading: `${rank} Potential` })
    assert.equal(result.status, 'unsupported')
    assert.equal(result.reason, 'non-legendary-potential')
    assert.deepEqual(result.updates, {})
  }
  assert.equal(extract([]).reason, 'potential-lines-missing')
  assert.equal(extract(['STR +13%', 'DEX +13%', 'INT +13%', 'LUK +13%']).reason, 'too-many-potential-lines')
})

test('only unambiguous character corrections supported by the specific roll become accepted', () => {
  const result = extract(['STR: +I3%', 'AII stats +10%'])
  // No broad fuzzy substitution for AII -> All: unsupported spelling remains reviewable.
  assert.equal(result.status, 'invalid')
  const corrected = extract(['STR: +I3%', 'A11 stats +10%'])
  assert.equal(corrected.status, 'accepted')
  assert.ok(corrected.lines.every(line => line.corrected))
  assert.equal(extract(['STR: +IO%']).status, 'invalid')
  assert.equal(parsePotentialLine('Unknown stat +13%').reason, 'unsupported-effect')
  assert.equal(parsePotentialLine('STR2 +13%').reason, 'unsupported-effect')
})

test('units and signs are never invented or silently inverted', () => {
  for (const text of ['STR +13', 'STR -13%', 'STR +13 sec', 'Cooldown reduction +2 sec', 'Cooldown reduction -2%', 'STR +??%', 'STR +13% +9%']) {
    assert.equal(extract([text]).status, 'invalid', text)
    assert.deepEqual(extract([text]).updates, {})
  }
  assert.equal(extract(['STR %: +13']).status, 'accepted')
  assert.equal(parsePotentialLine('Cooldown reduction: -2 seconds').value, -2)
})

test('equipment type, level and original line position constrain available rolls', () => {
  assert.equal(extract(['Boss Damage +40%']).status, 'invalid')
  const olderHat = equipment('hat', 150)
  const options = snapshot(olderHat, 'hat150')
  const result = extractPotentialFromLayout(layout(['STR +13%']), olderHat, { options })
  assert.equal(result.status, 'invalid')
  const positioned = snapshot()
  positioned.data.potential.values_by_line[1].values.STR_PCT = [9]
  assert.equal(extract(['STR +13%', 'STR +13%'], {}, { options: positioned }).status, 'invalid')
})

test('invalid middle lines are not dropped and other equipment fields remain untouched', () => {
  const original = structuredClone(hat)
  const result = extract(['STR +13%', 'Unsupported Effect +13%', 'STR +10%'])
  assert.equal(result.status, 'invalid')
  assert.deepEqual(result.lines.map(line => line.position), [1, 2, 3])
  assert.equal(result.lines[2].status, 'accepted')
  assert.deepEqual(result.potential, [])
  assert.deepEqual(result.updates, {})
  assert.deepEqual(hat, original)
})

test('missing, stale or malformed item-options data never validates potential', () => {
  assert.equal(extract(['STR +13%'], {}, { options: null }).reason, 'missing-or-stale-item-options')
  assert.equal(extract(['STR +13%'], {}, { options: snapshot(gloves, 'gloves200') }).reason, 'missing-or-stale-item-options')
  for (const potential of [null, {}, { available: true, effects: [], values_by_line: [] }]) {
    const options = { ...snapshot(), data: { potential } }
    assert.equal(extract(['STR +13%'], {}, { options }).status, 'invalid')
  }
  assert.equal(extract(['STR +13%'], {}, { options: { ...snapshot(), data: { potential: { available: false } } } }).status, 'unsupported')
})

test('option loader uses existing type/level mapping and sends no OCR text', async () => {
  const controller = new AbortController()
  let calls = 0
  const request = async (path, init) => {
    calls++
    const url = new URL(path, 'https://local.test')
    assert.deepEqual(Object.fromEntries(url.searchParams), { level: '200', cube_type: 'black', potential_equipment_type: 'hat' })
    assert.equal(url.pathname, '/api/item-options')
    assert.equal(init.signal, controller.signal)
    return fixtures.hat200.data
  }
  const options = await loadPotentialOptions(hat, { signal: controller.signal, request })
  assert.equal(extract(['STR +13%'], {}, { options }).status, 'accepted')
  controller.abort()
  await assert.rejects(loadPotentialOptions(hat, { signal: controller.signal, request }), { name: 'AbortError' })
  assert.equal(calls, 1)
})
