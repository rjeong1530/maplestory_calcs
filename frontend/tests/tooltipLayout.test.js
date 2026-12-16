import test from 'node:test'
import assert from 'node:assert/strict'
import { tooltipFixture } from './fixtures/tooltipLayout.js'
import { detectTooltipLayout, recognizeTooltipLayout, targetedLayoutRequests } from '../src/ocr/tooltipLayout.js'
import { DEFAULT_LAYOUT_CONFIG } from '../src/ocr/layoutConfig.js'

test('identity, stars and enhancement sections retain separate evidence without parsing values', () => {
  const layout = detectTooltipLayout(tooltipFixture())
  for (const key of ['name', 'requiredJob', 'level', 'type', 'starForce']) assert.equal(layout.identity[key].status, 'candidate', key)
  assert.equal(layout.identity.name.candidates[0].text, 'Arcane Umbra Knight Gloves')
  assert.match(layout.identity.starForce.candidates[0].text, /★/)
  assert.deepEqual(layout.sections.map(s => s.kind), ['bonusStats', 'mainPotential', 'bonusPotential'])
  assert.equal(layout.sections[2].supported, false)
  assert.deepEqual(layout.sections[1].rows.map(row => row.text), ['STR +12%', 'All Stats +9%'])
  assert.equal(layout.sections[0].layout.mode, 'two-column')
  assert.deepEqual(layout.sections[0].layout.columns[1].map(cell => cell.text), ['DEX +16', 'All Stats +3%'])
  assert.deepEqual(targetedLayoutRequests(layout), [])
})

test('layout survives translations/scales, shuffled OCR words and variable tooltip heights', () => {
  for (const scale of [0.5, 1, 3]) {
    const fixture = tooltipFixture({ scale, offsetX: 90, offsetY: 140 })
    fixture.words.reverse()
    const layout = detectTooltipLayout(fixture)
    assert.equal(layout.identity.name.status, 'candidate')
    assert.equal(layout.sections[0].layout.mode, 'two-column')
    assert.equal(layout.sections[1].rows.length, 2)
  }
  const shortened = detectTooltipLayout(tooltipFixture({ bonus: false, unsupported: false }))
  assert.deepEqual(shortened.sections.map(s => s.kind), ['mainPotential'])
  assert.deepEqual(targetedLayoutRequests(shortened), [])
})

test('optional sections are not invented and one-column bonus stats remain one column', () => {
  assert.equal(detectTooltipLayout(tooltipFixture({ bonus: false, potential: false, unsupported: false })).sections.length, 0)
  assert.equal(detectTooltipLayout(tooltipFixture({ twoColumns: false })).sections[0].layout.mode, 'single-column')
  const unsupportedOnly = detectTooltipLayout(tooltipFixture({ bonus: false, potential: false }))
  assert.equal(unsupportedOnly.sections[0].kind, 'bonusPotential')
  assert.deepEqual(targetedLayoutRequests(unsupportedOnly), [])
})

test('columns need repeated gutter evidence; partial imports can leave only that section unresolved', () => {
  const fixture = tooltipFixture()
  // Remove one bonus row, retaining a single two-cell row.
  fixture.words = fixture.words.filter(word => word.bbox.y0 !== 186)
  const layout = detectTooltipLayout(fixture)
  assert.equal(layout.sections[0].layout.mode, 'unresolved')
  assert.equal(layout.sections[1].status, 'detected')
  assert.equal(targetedLayoutRequests(layout)[0].reason, 'unresolved-columns')
})

test('low confidence, empty sections and duplicates produce bounded conservative recommendations', () => {
  const fixture = tooltipFixture()
  fixture.words.forEach(word => { word.confidence = 25 })
  const layout = detectTooltipLayout(fixture)
  assert.equal(targetedLayoutRequests(layout).length, 2)
  assert.ok(targetedLayoutRequests(layout).every(r => r.kind !== 'bonusPotential'))
  assert.equal(targetedLayoutRequests(layout, { maxTargetedPasses: 0 }).length, 0)
  const header = layout.sections[0].header.words
  const empty = detectTooltipLayout({ words: header }, { bounds: { x0: 0, y0: 0, x1: 400, y1: 500 } })
  assert.equal(empty.sections[0].status, 'empty')
  assert.equal(targetedLayoutRequests(empty)[0].bbox.y1, 500)
  const duplicate = detectTooltipLayout({ words: [...header, ...header.map(w => ({ ...w, bbox: { ...w.bbox, y0: w.bbox.y0 + 50, y1: w.bbox.y1 + 50 } }))] })
  assert.ok(duplicate.sections.every(s => s.status === 'ambiguous'))
  assert.ok(targetedLayoutRequests(duplicate).every(r => r.kind !== 'bonusStats'))
})

test('unpositioned text and invalid boxes are not assigned invented regions', () => {
  const layout = detectTooltipLayout({ text: 'Potential\nSTR +12%', words: [null, { text: 'x', bbox: { x0: 0, x1: 1, y0: NaN, y1: 1 } }] })
  assert.deepEqual(layout.unlocated, ['Potential', 'STR +12%'])
  assert.equal(layout.bbox, null)
  assert.equal(layout.identity.name.status, 'missing')
  assert.deepEqual(targetedLayoutRequests(layout), [])
  assert.throws(() => detectTooltipLayout({ words: Array(5001).fill(null) }), /bounded/)
  assert.throws(() => detectTooltipLayout(tooltipFixture(), { bounds: { x0: 0, y0: 0, x1: 20, y1: 20 } }), /outside/)
})

test('aliases and geometric thresholds can change without changing the downstream layout contract', () => {
  const fixture = tooltipFixture()
  for (const word of fixture.words) if (word.text === 'Expanded') word.text = 'Custom'
  const config = { headers: [{ kind: 'bonusStats', supported: true, pattern: /^Custom Bonus Stats$/gi }, ...DEFAULT_LAYOUT_CONFIG.headers] }
  assert.equal(detectTooltipLayout(fixture, config).sections[0].kind, 'bonusStats')
  assert.equal(detectTooltipLayout(fixture, config).sections[0].kind, 'bonusStats')
  assert.throws(() => detectTooltipLayout(fixture, { rowOverlap: 0 }), /limits/)
})

test('explicit unsupported main-potential tiers are isolated from supported evidence', () => {
  const fixture = tooltipFixture()
  const word = fixture.words.find(word => word.text === 'Main')
  word.text = 'Unique'
  const layout = detectTooltipLayout(fixture)
  assert.equal(layout.sections[1].kind, 'mainPotential')
  assert.equal(layout.sections[1].supported, false)
  assert.equal(layout.sections[1].reason, 'unsupported-potential-tier')
  assert.equal(layout.sections[0].supported, true)
})

test('full-tooltip pass precedes optional targeted passes and confident layouts request none', async () => {
  const calls = []
  const canvas = { width: 400, height: 500 }
  const fixture = tooltipFixture()
  await recognizeTooltipLayout(canvas, { recognize: async () => { calls.push('full'); return fixture },
    retryRegion: async () => { calls.push('retry') } })
  assert.deepEqual(calls, ['full'])
  fixture.words.forEach(word => { word.confidence = 30 })
  let busy = false
  const output = await recognizeTooltipLayout(canvas, {
    recognize: async () => { calls.push('full'); return fixture },
    retryRegion: async request => {
      assert.equal(busy, false); busy = true
      await Promise.resolve()
      calls.push(request.kind); busy = false
      return { text: 'transient retry', words: [] }
    },
  })
  assert.deepEqual(calls.slice(1), ['full', 'bonusStats', 'mainPotential'])
  assert.equal(output.targeted.length, 2)
  assert.equal(output.layout.sections[0].header.confidence, 30)
})

test('cancellation after full recognition prevents any targeted passes', async () => {
  const controller = new AbortController()
  await assert.rejects(recognizeTooltipLayout({ width: 400, height: 500 }, {
    signal: controller.signal, recognize: async () => { controller.abort(); return tooltipFixture() },
    retryRegion: () => { assert.fail('must not retry') },
  }), { name: 'AbortError' })
})
