import test from 'node:test'
import assert from 'node:assert/strict'
import flame from './fixtures/flameItemOptions.json' with { type: 'json' }
import potential from './fixtures/potentialItemOptions.json' with { type: 'json' }
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { createScreenshotSession } from '../src/ocr/screenshotSession.js'
import { createRecognitionPipeline } from '../src/ocr/recognitionPipeline.js'
import { mapRecognitionToOriginal, retryCrop } from '../src/ocr/recognitionCoordinates.js'
import { flameOptionsContext } from '../src/ocr/flameOptions.js'
import { potentialOptionsContext } from '../src/ocr/potentialOptions.js'

const hat = equipmentChoices('hat', 'Hero').find(item => item.config.equipment_level === 200)
const fullData = () => ({ ...structuredClone(flame.armor.data), ...structuredClone(potential.hat200.data) })
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture({ name = hat.name, slotType = 'Hat', badFlame = false, badPotential = false, lowStars = false, emptyFlames = false } = {}) {
  const words = []
  let y = 70
  const row = (text, confidence = 95) => {
    let x = 120
    for (const token of text.split(' ')) {
      words.push({ text: token, confidence, bbox: { x0: x, x1: x + token.length * 5, y0: y, y1: y + 10 } })
      x += token.length * 5 + 4
    }
    y += 25
  }
  row(name); row('(Legendary Item)'); row('REQ JOB : Warrior'); row('REQ LEV : 200'); row(`Equipment Type: ${slotType}`)
  row('Star Force : 25 Star (Max 30-Star)', lowStars ? 20 : 95)
  row('Expanded Bonus Stats')
  if (!emptyFlames) { row('STR +44 (Tier 4)'); row(badFlame ? 'DEX +999 (Tier 4)' : 'DEX +44 (Tier 4)') }
  else y += 50
  row('Potential (Legendary)'); row('STR +13%'); row(badPotential ? 'Unsupported +13%' : 'STR +13%'); row('Cooldown reduction -2 sec')
  row('Bonus Potential'); row('STR +99%')
  return words
}
async function harness(t, { words = fixture(), recognize, request, context = {} } = {}) {
  let allocations = 0, closes = 0, cancels = 0
  const canvases = [], calls = [], requests = []
  const source = createScreenshotSession({
    decode: async () => ({ width: 800, height: 700, close() { closes++ } }),
    makeCanvas: () => {
      allocations++
      const canvas = { width: 0, height: 0, rect: null }
      canvas.getContext = () => ({ fillRect() {}, drawImage(_, x, y, width, height) { canvas.rect = { x, y, width, height } } })
      canvases.push(canvas)
      return canvas
    },
  })
  await source.load({})
  const pipeline = createRecognitionPipeline({
    createOcr: () => ({
      async recognize(canvas, options) {
        calls.push({ region: { ...canvas.rect }, width: canvas.width, height: canvas.height, signal: options.signal })
        if (calls.length > 1) assert.equal(canvases.at(-2).width, 0, 'previous process consumer has finished')
        const sourceWords = recognize ? await recognize(calls.length, words, options) : words
        const sx = canvas.width / canvas.rect.width, sy = canvas.height / canvas.rect.height
        return { words: sourceWords.filter(word => word.bbox.x0 >= canvas.rect.x && word.bbox.y0 >= canvas.rect.y
          && word.bbox.x1 <= canvas.rect.x + canvas.rect.width && word.bbox.y1 <= canvas.rect.y + canvas.rect.height)
          .map(word => ({ ...word, bbox: { x0: (word.bbox.x0 - canvas.rect.x) * sx, x1: (word.bbox.x1 - canvas.rect.x) * sx,
            y0: (word.bbox.y0 - canvas.rect.y) * sy, y1: (word.bbox.y1 - canvas.rect.y) * sy } })) }
      },
      cancel() { cancels++ }, close() {},
    }),
    request: async (path, options) => { requests.push({ path, signal: options.signal }); return request ? request(path, options) : fullData() },
  })
  t.after(() => { pipeline.close(); source.close() })
  const input = { source, equipmentClass: 'Hero', slot: 'hat', itemId: null, ...context }
  return { pipeline, source, input, calls, requests, canvases, get allocations() { return allocations }, get closes() { return closes }, get cancels() { return cancels } }
}

test('shoulder flame absence is not an OCR failure', async t => {
  const shoulder = equipmentChoices('shoulder', 'Hero').find(item => item.config.equipment_level === 200)
  const h = await harness(t, { words: fixture({ name: shoulder.name, slotType: 'Shoulder Accessory', emptyFlames: true }), context: { slot: 'shoulder' } })
  const candidate = await h.pipeline.recognize(h.input, { maxRetries: 0, reviewOptions: true })
  assert.equal(candidate.fields.equipment.value.id, shoulder.id)
  assert.equal(candidate.fields.flames.status, 'unsupported')
  assert.equal(candidate.fields.flames.reason, 'enhancement-not-applicable')
  assert.ok(h.requests.every(request => !request.path.includes('flame_equipment_type')))
  assert.equal(candidate.updates.currentFlames, undefined)
})

test('full pipeline returns validated fields and one canonical combined options request', async t => {
  const h = await harness(t)
  const candidate = await h.pipeline.recognize(h.input, { preprocessing: { region: { x: 100, y: 50, width: 600, height: 600 }, scale: 2 } })
  assert.equal(candidate.status, 'ready')
  assert.equal(candidate.fields.equipment.value.id, hat.id)
  assert.equal(candidate.fields.equipment.evidence.rows[0].bbox.x0, 120)
  assert.equal(candidate.fields.starForce.value, 25)
  assert.equal(candidate.fields.flames.value.length, 2)
  assert.equal(candidate.fields.potential.value.length, 3)
  assert.equal(candidate.fields.starForce.confidence, 95)
  assert.match(candidate.confidenceMeaning, /not a correctness probability/)
  assert.equal(h.calls.length, 1)
  assert.equal(h.requests.length, 1)
  assert.deepEqual(Object.fromEntries(new URL(h.requests[0].path, 'https://local.test').searchParams), {
    level: '200', cube_type: 'black', boss_equipment: 'true', flame_equipment_type: 'armor', potential_equipment_type: 'hat',
  })
  // Caller mutations are not an acceptance API.
  candidate.updates.currentStarForce = 99
  candidate.fields.equipment.value.item.config.equipment_level = 1
  const accepted = await h.pipeline.accept(candidate)
  assert.equal(accepted.updates.currentStarForce, 25)
  assert.equal(accepted.equipment.item.config.equipment_level, 200)
  assert.equal(h.requests.length, 1, 'acceptance reuses the matching option snapshots')
  assert.equal(h.canvases[0].width, 0)
  await h.pipeline.recognize(h.input)
  assert.equal(h.cancels, 0, 'review and repeated recognition reuse the idle worker')
})

test('partial flames need explicit acceptance and invalid potential rows are never compacted', async t => {
  const h = await harness(t, { words: fixture({ badFlame: true, badPotential: true }) })
  const candidate = await h.pipeline.recognize(h.input)
  assert.equal(candidate.status, 'partial')
  assert.equal(candidate.fields.flames.status, 'partial')
  assert.equal(candidate.fields.potential.status, 'invalid')
  assert.equal(candidate.fields.potential.details.lines.length, 3)
  assert.deepEqual(candidate.updates, { currentStarForce: 25 })
  const accepted = await h.pipeline.accept(candidate, { acceptPartialFlames: true })
  assert.deepEqual(accepted.updates, { currentStarForce: 25, currentFlames: [{ option: 'STR', stage: 4 }] })
  assert.equal(accepted.omitted.potential, 'potential-lines-invalid')
})

test('unsupported and ambiguous equipment block enhancements and API requests', async t => {
  const h = await harness(t, { words: fixture({ name: 'Unsupported Imaginary Sword' }) })
  const candidate = await h.pipeline.recognize(h.input)
  assert.equal(candidate.status, 'rejected')
  assert.deepEqual(candidate.updates, {})
  assert.equal(h.requests.length, 0)
  await assert.rejects(h.pipeline.accept(candidate), /unsupported/)
  const ring = await harness(t, { words: fixture({ name: 'Endless Terror', slotType: 'Ring' }), context: { slot: undefined } })
  const ambiguous = await ring.pipeline.recognize(ring.input)
  assert.equal(ambiguous.fields.equipment.reason, 'ambiguous-slot')
  assert.equal(ring.requests.length, 0)
  const reviewed = await ring.pipeline.revalidate(ambiguous, { slot: 'ring-2' })
  assert.equal(reviewed.fields.equipment.value.slot, 'ring-2')
})

test('targeted passes run after source consumers finish and conflicting text requires manual correction', async t => {
  const h = await harness(t, { words: fixture({ lowStars: true }), recognize: async (call, words) => call === 1 ? words
    : words.map(word => word.text === '25' ? { ...word, text: '24', confidence: 99 } : word) })
  const candidate = await h.pipeline.recognize(h.input, { preprocessing: { scale: 2 }, retryPreprocessing: { scale: 3 } })
  assert.equal(h.calls.length, 2)
  assert.equal(candidate.retries[0].decision, 'conflict')
  assert.equal(candidate.fields.starForce.reason, 'targeted-evidence-conflict')
  assert.equal(Object.hasOwn(candidate.updates, 'currentStarForce'), false)
  assert.equal(candidate.fields.starForce.evidence.originalRows[0].text.includes('25'), true)
  const reviewed = await h.pipeline.revalidate(candidate, { starForce: 'Star Force: 24 Stars' })
  assert.equal(reviewed.updates.currentStarForce, 24)
  assert.equal(reviewed.fields.starForce.confidence, null)
  assert.equal(reviewed.fields.starForce.evidence.source, 'manual')
})

test('agreeing and failed retries retain original evidence; empty regions can be supplemented', async t => {
  const h = await harness(t, { words: fixture({ lowStars: true }) })
  assert.equal((await h.pipeline.recognize(h.input)).retries[0].decision, 'agreed')
  const failure = await harness(t, { words: fixture({ lowStars: true }), recognize: async (call, words) => {
    if (call > 1) throw new Error('worker failed'); return words
  } })
  assert.equal((await failure.pipeline.recognize(failure.input)).retries[0].decision, 'failed')
  const empty = await harness(t, { words: fixture({ emptyFlames: true }), recognize: async (call, words) => call === 1 ? words : fixture() })
  const candidate = await empty.pipeline.recognize(empty.input)
  assert.equal(candidate.retries[0].decision, 'supplemented-empty')
  assert.equal(candidate.fields.flames.status, 'accepted')
})

test('coordinate transforms round outwards, stay inside full crop, and reject invalid OCR bounds', () => {
  const plan = { source: { x: 100, y: 50 }, scaleX: 2, scaleY: 3, width: 200, height: 300 }
  const result = mapRecognitionToOriginal({ words: [{ text: 'x', bbox: { x0: 1, y0: 2, x1: 20, y1: 30 } }] }, plan)
  assert.deepEqual(result.words[0].bbox, { x0: 100.5, y0: 50 + 2 / 3, x1: 110, y1: 60 })
  assert.deepEqual(retryCrop(result.words[0].bbox, { width: 800, height: 700 }, { x: 100, y: 50, width: 100, height: 100 }),
    { x: 100, y: 50, width: 10, height: 10 })
  assert.throws(() => mapRecognitionToOriginal({ words: [{ bbox: { x0: 0, y0: 0, x1: 201, y1: 1 } }] }, plan), /bounds/)
})

test('manual edits revalidate every domain; matching options are reused and unknown fields reject', async t => {
  const h = await harness(t)
  const candidate = await h.pipeline.recognize(h.input)
  const invalid = await h.pipeline.revalidate(candidate, { starForce: 'Star Force: 31 Stars', flames: ['STR +999 (Tier 4)'],
    potential: { rank: 'legendary', lines: ['STR +999%', 'STR +13%'] } })
  assert.deepEqual(invalid.updates, {})
  assert.equal(invalid.fields.potential.details.lines.length, 2)
  const corrected = await h.pipeline.revalidate(invalid, { starForce: 'Star Force: 20 Stars', flames: ['STR +44 (Tier 4)'],
    potential: { rank: 'legendary', lines: ['STR +13%', 'STR +13%'] } })
  assert.equal(corrected.status, 'ready')
  assert.equal(h.requests.length, 1)
  await assert.rejects(h.pipeline.revalidate(corrected, { safeguard: true }), /Unsupported correction/)
  const different = await h.pipeline.revalidate(corrected, { identity: { name: 'Royal Warrior Helm', level: '150' } })
  assert.equal(different.fields.equipment.value.item.config.equipment_level, 150)
  assert.equal(h.requests.length, 2, 'canonical configuration change fetches new data')
})

test('API failure permits equipment/stars; accepting stars alone does not retry optional APIs', async t => {
  const h = await harness(t, { request: async () => { throw new Error('offline') } })
  const candidate = await h.pipeline.recognize(h.input)
  assert.equal(candidate.fields.flames.reason, 'item-options-unavailable')
  assert.equal(candidate.fields.potential.reason, 'item-options-unavailable')
  const accepted = await h.pipeline.accept(candidate, { fields: ['starForce'] })
  assert.deepEqual(accepted.updates, { currentStarForce: 25 })
  assert.equal(h.requests.length, 1)
})

test('matching caller-provided option snapshots avoid requests', async t => {
  const h = await harness(t)
  const equipment = { item: hat, id: hat.id, slot: 'hat' }
  const candidate = await h.pipeline.recognize(h.input, { seeds: {
    flame: { key: flameOptionsContext(equipment).key, data: flame.armor.data },
    potential: { key: potentialOptionsContext(equipment).key, data: potential.hat200.data },
  } })
  assert.equal(candidate.status, 'ready')
  assert.equal(h.requests.length, 0)
})

test('cancellation during OCR releases the source consumer and ignores late recognition', async t => {
  let finish
  const h = await harness(t, { recognize: () => new Promise(resolve => { finish = resolve }) })
  const pending = h.pipeline.recognize(h.input)
  await tick(); h.pipeline.cancel()
  await assert.rejects(pending, { name: 'AbortError' })
  await tick()
  assert.equal(h.canvases[0].width, 0)
  finish(fixture()); await tick()
  assert.equal(h.requests.length, 0)
  assert.ok(h.cancels > 0)
})

test('API cancellation and context changes reject late results and invalidate prior candidates', async t => {
  let finish
  const h = await harness(t, { request: () => new Promise(resolve => { finish = resolve }) })
  const pending = h.pipeline.recognize(h.input)
  await tick()
  h.pipeline.setContext({ ...h.input, equipmentClass: 'Bishop' })
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(h.requests[0].signal.aborted, true)
  finish(fullData()); await tick()
  const valid = await harness(t)
  for (const patch of [{ slot: 'gloves' }, { itemId: 123 }, { equipmentClass: 'Bishop' }]) {
    const candidate = await valid.pipeline.recognize(valid.input)
    valid.pipeline.setContext({ ...valid.input, ...patch })
    await assert.rejects(valid.pipeline.accept(candidate), { name: 'AbortError' })
  }
})

test('source replacement and closure invalidate both running work and finished candidates', async t => {
  const h = await harness(t)
  const candidate = await h.pipeline.recognize(h.input)
  await h.source.load({})
  await assert.rejects(h.pipeline.accept(candidate), { name: 'AbortError' })
  let finish
  const pendingSource = await harness(t, { request: () => new Promise(resolve => { finish = resolve }) })
  const pending = pendingSource.pipeline.recognize(pendingSource.input)
  await tick(); pendingSource.source.close()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(pendingSource.requests[0].signal.aborted, true)
  finish(fullData())
})

test('retry count and whole-pipeline deadline are bounded, including API requests', async t => {
  const h = await harness(t, { request: () => new Promise(() => {}) })
  await assert.rejects(h.pipeline.recognize(h.input, { timeoutMs: 20 }), { name: 'TimeoutError' })
  assert.equal(h.requests[0].signal.aborted, true)
  await assert.rejects(h.pipeline.recognize(h.input, { maxRetries: 3 }), RangeError)
  const low = fixture().map(word => ({ ...word, confidence: 20 }))
  const bounded = await harness(t, { words: low })
  const candidate = await bounded.pipeline.recognize(bounded.input)
  assert.equal(candidate.retries.length, 2)
  assert.equal(bounded.calls.length, 3)
})
