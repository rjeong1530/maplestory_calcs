import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { importEquipment } from '../src/data/equipmentSave.js'
import { compareRecognition } from './fixtures/ocr/comparison.js'
import { detectTooltipLayout } from '../src/ocr/tooltipLayout.js'
import { identifyEquipmentFromLayout } from '../src/ocr/equipmentIdentification.js'
import { extractStarForceFromLayout } from '../src/ocr/starForceExtraction.js'
import { parseFlameCell, parseFlameLine } from '../src/ocr/flameExtraction.js'
import { reconcileLayoutRetry } from '../src/ocr/recognitionCoordinates.js'
import { tooltipPreprocessing, preprocessingPlan } from '../src/ocr/preprocess.js'

function positioned(lines) {
  const words = []
  lines.forEach((text, index) => {
    let x = 20
    for (const token of text.split(' ')) {
      words.push({ text: token, confidence: 95, bbox: { x0: x, x1: x + token.length * 6, y0: 20 + index * 25, y1: 30 + index * 25 } })
      x += token.length * 6 + 4
    }
  })
  return { words }
}

test('real fixture mapping validates export and assigns every image to a unique explicit slot', async () => {
  const root = new URL('./fixtures/ocr/', import.meta.url)
  const mapping = JSON.parse(await readFile(new URL('mapping.json', root)))
  const profile = importEquipment(await readFile(new URL(mapping.export, root), 'utf8'))
  const files = (await readdir(new URL('screenshots/', root))).filter(file => file.endsWith('.png')).sort()
  assert.deepEqual(mapping.fixtures.map(row => row.file).sort(), files)
  assert.equal(new Set(mapping.fixtures.map(row => row.slot)).size, files.length)
  for (const row of mapping.fixtures) assert.equal(profile.equipment[row.slot].id, row.id)
  assert.deepEqual(mapping.fixtures.filter(row => row.discrepancies.length), [])
})

test('real heading syntax, level prefix, shared jobs and decorative name rows resolve without an expected ID', () => {
  const layout = detectTooltipLayout(positioned(['*** ***', 'Berserked', 'Combat Power Increase', 'Required Job Shared',
    'Required Level Lv. 160', '* Star Force : 23 Star (Max 30-Star)', '# Bonus Stats', 'STR +54',
    '0 Potential : Legendary', '= STR: +13%', '= STR: +13%', '= STR: +10%', 'EX Exceptional: None']))
  const identity = identifyEquipmentFromLayout(layout, { equipmentClass: 'Demon Slayer', slot: 'face' })
  assert.equal(identity.equipment.id, 1012632)
  assert.equal(extractStarForceFromLayout(layout, identity.equipment).current, 23)
  assert.equal(layout.sections.find(row => row.kind === 'mainPotential').rows.length, 3)
})

test('a tall cursor word cannot bridge Star Force and Bonus Stats into a single row', () => {
  const result = positioned(['Star Force: 23 Star (Max 30-Star)', 'Bonus Stats', 'STR +54'])
  result.words.push({ text: '_', confidence: 0, bbox: { x0: 0, x1: 10, y0: 25, y1: 60 } })
  const layout = detectTooltipLayout(result)
  assert.equal(layout.identity.starForce.candidates.length, 1)
  assert.equal(layout.sections[0].kind, 'bonusStats')
})

test('tier icons remain explicit when legible; unknown icons allow only existing value inference', () => {
  assert.deepEqual(parseFlameLine('5 STR, DEX +25').displayed, { STR: 25, DEX: 25 })
  assert.equal(parseFlameLine('5 STR, DEX +25').stage, 5)
  assert.equal(parseFlameLine('£5 STR +60').stage, null)
  assert.equal(parseFlameCell({ text: '3 STR +54', words: [{ text: '3', confidence: 20 }] }).stage, null)
  assert.equal(parseFlameCell({ text: '3 STR +54', words: [{ text: '3', confidence: 95 }] }).stage, 3)
  assert.equal(parseFlameLine('STR +54 (Tier 3)').stage, 3)
})

test('retry formatting agrees, numeric conflicts block, unreadable retries preserve the full pass', () => {
  const layout = lines => detectTooltipLayout(positioned(['0 Potential : Legendary', ...lines]))
  const original = layout(['= STR: +13%', '= STR: +10%', '= STR: +10%'])
  const request = { kind: 'mainPotential' }
  assert.equal(reconcileLayoutRetry(original, layout(['STR +13%', 'STR +10%', 'STR +10%']), request).decision, 'agreed')
  assert.equal(reconcileLayoutRetry(original, layout(['STR +13%', 'STR +13%', 'STR +10%']), request).decision, 'conflict')
  assert.equal(reconcileLayoutRetry(original, layout(['STR +13%', '???', 'STR +10%']), request).decision, 'unresolved')
})

test('unreadable compound tier icons preserve stat values and explicit tier evidence', () => {
  const cell = text => ({ text, words: [{ text: '£2', confidence: 20 }] })
  assert.deepEqual(parseFlameCell(cell('£2 STR +54')).displayed, { STR: 54 })
  assert.equal(parseFlameCell(cell('£2 STR +54')).stage, null)
  assert.equal(parseFlameCell(cell('£2 STR +54 (Tier 3)')).stage, 3)
  assert.notEqual(parseFlameCell({ ...cell('£2 STR +54'), words: [{ text: '£2', confidence: 95 }] }).status, 'parsed')
  assert.notEqual(parseFlameCell({ text: '99 STR +54', words: [{ text: '99', confidence: 20 }] }).status, 'parsed')
})

test('exceptional footer with a missing closing parenthesis ends the potential section', () => {
  for (const footer of ['(Max 1 time(s))', '(Max 1 time(s)']) {
    const layout = detectTooltipLayout(positioned(['Potential : Legendary', 'STR +13%', 'STR +13%', 'STR +10%',
      footer, 'All Stats +20', 'Max HP & MP 1000']))
    assert.equal(layout.sections.find(section => section.kind === 'mainPotential').rows.length, 3)
  }
})

test('benchmark preserves potential order and duplicates, sorts flames, and never rewards missing fields', () => {
  const item = { id: 1, slot: 'hat', config: { equipment_level: 200 }, currentStarForce: 23,
    currentFlames: [{ option: 'STR', stage: 6 }, { option: 'DEX', stage: 5 }],
    currentPotential: [{ effect: 'STR_PCT', value: '13' }, { effect: 'STR_PCT', value: '10' }, { effect: 'STR_PCT', value: '13' }] }
  const actual = { fields: { equipment: { status: 'resolved', value: { id: 1, slot: 'hat' } },
    starForce: { status: 'missing', value: null }, flames: { status: 'accepted', value: [...item.currentFlames].reverse() },
    potential: { status: 'accepted', value: [item.currentPotential[0], item.currentPotential[2], item.currentPotential[1]] } } }
  const result = compareRecognition(actual, item, { slot: 'hat', discrepancies: [] })
  assert.equal(result.comparison.flames, 'exact')
  assert.equal(result.comparison.starForce, 'missing')
  assert.equal(result.comparison.potential, 'incorrect-accepted')
  assert.equal(result.potentialLines, 1)
})

test('chosen interpolation stays inside canvas limits for large inputs', () => {
  for (const [width, height] of [[320, 600], [8192, 1024], [4096, 4096]]) {
    const [plan] = preprocessingPlan(width, height, tooltipPreprocessing(width, height))
    assert.ok(plan.width * plan.height <= 4194304)
    assert.ok(plan.width <= 4096 && plan.height <= 4096)
  }
})
