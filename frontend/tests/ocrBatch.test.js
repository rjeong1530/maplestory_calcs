import test from 'node:test'
import assert from 'node:assert/strict'
import { createBatchSession, BATCH_LIMITS } from '../src/ocr/batchSession.js'
import { createScreenshotSession } from '../src/ocr/screenshotSession.js'
import { createRecognitionPipeline } from '../src/ocr/recognitionPipeline.js'
import { batchReviewState, batchFieldValue } from '../src/ocr/batchReview.js'
import { applyImportChanges } from '../src/ocr/importChanges.js'
import { mergeRecognitionDrafts } from '../src/ocr/importDraft.js'
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { exportEquipment, importEquipment } from '../src/data/equipmentSave.js'
import flame from './fixtures/flameItemOptions.json' with { type: 'json' }
import potential from './fixtures/potentialItemOptions.json' with { type: 'json' }

const hat = equipmentChoices('hat', 'Hero').find(item => item.config.equipment_level === 200)
const ring = equipmentChoices('ring-1', 'Hero').find(item => item.config.equipment_level === 200)
const empty = exportEquipment({}, 'Hero')
const file = (name, options = {}) => new File([JSON.stringify({ name: hat.name, ...options })], name, { type: 'image/png' })
const tick = () => new Promise(resolve => setImmediate(resolve))
function words(data) {
  const lines = [data.name, 'Required Level Lv. 200', 'Star Force: 25 Star (Max 30-Star)', 'Bonus Stats',
    'STR +44 (Tier 4)', data.partial ? 'DEX +999 (Tier 4)' : 'DEX +44 (Tier 4)',
    'Potential: Legendary', 'STR +13%', 'STR +13%', 'STR +10%']
  return lines.flatMap((line, i) => {
    let x = 10
    return line.split(' ').map(text => { const box = { x0: x, x1: x + text.length * 5, y0: 20 + i * 25, y1: 30 + i * 25 }; x = box.x1 + 4; return { text, confidence: 99, bbox: box } })
  })
}
function harness(t, extra = {}) {
  const stats = { workers: 0, calls: 0, live: 0, peak: 0, requests: 0, closed: 0 }
  const queue = createBatchSession({ equipmentClass: 'Hero', inspect() {}, hash: async bytes => new TextDecoder().decode(bytes),
    createSource: () => {
      const controller = new AbortController(); let data, decoded = false, closed = false
      const release = () => { if (decoded) { stats.live--; decoded = false } }
      return { get signal() { return controller.signal }, revision: 1, get closed() { return closed },
        get dimensions() { return decoded ? { width: 800, height: 700 } : null },
        async load(input) { data = JSON.parse(await input.text()); decoded = true; stats.live++; stats.peak = Math.max(stats.peak, stats.live); return this.dimensions },
        async process(_settings, consume) { await consume({ data }, { width: 800, height: 700, scaleX: 1, scaleY: 1, source: { x: 0, y: 0 } }) },
        drawPreview() {}, releaseImage: release, close() { closed = true; controller.abort(); release() } }
    },
    createOcr: () => { stats.workers++; return { async recognize(canvas, { signal }) {
      stats.calls++
      if (extra.pendingOcr) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      return { words: words(canvas.data) }
    }, cancel() {}, close() { stats.closed++ } } },
    request: async (url, { signal }) => {
      stats.requests++
      if (extra.pendingApi) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      return { ...flame.armor.data, ...potential[url.includes('accessory') ? 'accessory200' : 'hat200'].data }
    }, ...extra.overrides })
  t.after(() => queue.close())
  return { queue, stats }
}

test('batch admission is atomic, bounded and byte-duplicate detection permits different copies', async t => {
  const { queue } = harness(t)
  const input = file('one.png')
  assert.equal((await queue.add([input, input])).duplicates.length, 1)
  assert.equal(queue.snapshot().length, 1)
  await queue.add([file('copy.png', { unique: true })])
  assert.equal(queue.snapshot().length, 2)
  await assert.rejects(queue.add(Array(BATCH_LIMITS.files).fill(input)), /at most/)
  assert.equal(queue.snapshot().length, 2)
  await assert.rejects(queue.add([new File([new Uint8Array(12 * 1024 * 1024 + 1)], 'huge.png')]), /12 MiB/)
  const small = harness(t, { overrides: { limits: { ...BATCH_LIMITS, bytes: 2 } } }).queue
  await assert.rejects(small.add([input]), /48 MiB/)
  assert.equal(small.snapshot().length, 0)
})

test('one worker, one decoded image, shared option cache and two-phase atomic application', async t => {
  const { queue, stats } = harness(t)
  await queue.add([file('a.png'), file('b.png', { copy: 2 })])
  await queue.process()
  assert.equal(stats.workers, 1); assert.equal(stats.peak, 1); assert.equal(stats.live, 0)
  assert.equal(stats.requests, 1, 'same canonical item options reused across rows')
  const ids = queue.snapshot().map(row => row.id)
  await assert.rejects(queue.confirm(ids, empty), /Multiple screenshots/)
  assert.ok(queue.snapshot().every(row => !row.confirmed))
  queue.remove(ids[1])
  const profile = exportEquipment({ hat: { ...hat, currentStarForce: 0, replacementCostMesos: 123, maxStarForce: 22 } }, 'Hero')
  await queue.confirm([ids[0]], profile)
  assert.equal(importEquipment(profile).equipment.hat.currentStarForce, 0)
  const result = importEquipment(await queue.apply(profile))
  assert.equal(result.equipment.hat.currentStarForce, 25)
  assert.equal(result.equipment.hat.maxStarForce, 22)
  assert.equal(result.equipment.hat.replacementCostMesos, 123)
  queue.close(); assert.equal(stats.closed, 1); assert.deepEqual(queue.snapshot(), [])
})

test('repeated ring IDs require explicit destinations and distinct copies may coexist', async t => {
  const { queue } = harness(t)
  await queue.add([file('ring-a.png', { name: ring.name }), file('ring-b.png', { name: ring.name, copy: 2 })])
  await queue.process()
  const [a, b] = queue.snapshot()
  assert.equal(a.status, 'needs-destination'); assert.equal(a.slot, undefined)
  await assert.rejects(queue.confirm([a.id], empty), /explicit destination/)
  await queue.destination(a.id, 'ring-1'); await queue.destination(b.id, 'ring-2')
  await queue.confirm([a.id, b.id], empty)
  const result = importEquipment(await queue.apply(empty))
  assert.equal(result.equipment['ring-1'].id, ring.id); assert.equal(result.equipment['ring-2'].id, ring.id)
  assert.deepEqual(result.equipment['ring-1'].currentFlames, [], 'unsupported ring flames omitted')
})

test('changing a partial-flame match to a ring clears inapplicable flame consent', async t => {
  const { queue } = harness(t)
  await queue.add([file('partial.png', { partial: true })])
  await queue.process()
  const row = queue.snapshot()[0]
  assert.equal(row.needsPartial, true)
  await queue.destination(row.id, 'ring-1', ring)
  const corrected = queue.snapshot()[0]
  assert.equal(corrected.candidate.fields.flames.reason, 'enhancement-not-applicable')
  assert.equal(corrected.needsPartial, false)
  assert.equal(batchReviewState(corrected, [corrected], {}, 'Hero').ready, true)
  const review = await queue.prepareSummary(empty, { all: true })
  const result = importEquipment(applyImportChanges(review, empty, [row.id]))
  assert.deepEqual(result.equipment['ring-1'].currentFlames, [])
})

test('replacement and partial imports require separate consent; manual edits are semantically revalidated', async t => {
  const { queue } = harness(t)
  await queue.add([file('partial.png', { partial: true })]); await queue.process()
  const id = queue.snapshot()[0].id
  const replacement = equipmentChoices('hat', 'Hero').find(item => item.id !== hat.id)
  const profile = exportEquipment({ hat: replacement }, 'Hero')
  await assert.rejects(queue.confirm([id], profile), /replacement/)
  queue.consent(id, { replace: true })
  await assert.rejects(queue.confirm([id], profile), /incomplete/)
  queue.consent(id, { incomplete: true, partialFlames: true })
  await queue.edit(id, { currentStarForce: 99 })
  assert.notEqual(queue.snapshot()[0].candidate.fields.starForce.status, 'accepted')
  await queue.edit(id, { currentStarForce: 21 })
  await assert.rejects(queue.confirm([id], profile), /incomplete/)
  queue.consent(id, { incomplete: true, partialFlames: true })
  await queue.confirm([id], profile)
  const result = importEquipment(await queue.apply(profile))
  assert.equal(result.equipment.hat.currentStarForce, 21)
  assert.deepEqual(result.equipment.hat.currentFlames, [{ option: 'STR', stage: 4 }])
})

test('cancellation aborts OCR/API work, leaves later images queued and blocks late approval', async t => {
  for (const mode of ['pendingOcr', 'pendingApi']) {
    const { queue, stats } = harness(t, { [mode]: true })
    await queue.add([file('a.png'), file('b.png', { copy: 2 })])
    const pending = queue.process(); const failed = assert.rejects(pending, { name: 'AbortError' })
    while (!(mode === 'pendingOcr' ? stats.calls : stats.requests)) await tick()
    await assert.rejects(queue.process(), /Wait/)
    queue.cancel(); await failed
    assert.equal(queue.snapshot()[0].status, 'cancelled')
    assert.equal(queue.snapshot()[1].status, 'queued')
    assert.equal(stats.live, 0)
    await assert.rejects(queue.confirm([queue.snapshot()[0].id], empty), /destination/)
  }
})

test('review memory exhaustion releases evidence and pixel resources', async t => {
  const { queue, stats } = harness(t, { overrides: { limits: { ...BATCH_LIMITS, reviewBytes: 1 } } })
  await queue.add([file('a.png')]); await queue.process()
  const row = queue.snapshot()[0]
  assert.equal(row.status, 'error'); assert.match(row.error, /memory/)
  assert.equal(row.candidate, null); assert.equal(stats.live, 0)
})

test('removal during recognition and closure during admission prevent stale queue results', async t => {
  const { queue, stats } = harness(t, { pendingOcr: true })
  await queue.add([file('a.png'), file('b.png', { copy: 2 })])
  const pending = queue.process(); const failed = assert.rejects(pending, { name: 'AbortError' })
  while (!stats.calls) await tick()
  queue.remove(queue.snapshot()[0].id); await failed
  assert.equal(queue.snapshot().length, 1); assert.equal(queue.snapshot()[0].status, 'queued'); assert.equal(stats.live, 0)
  let resolveHash
  const admission = harness(t, { overrides: { hash: () => new Promise(resolve => { resolveHash = resolve }) } }).queue
  const adding = admission.add([file('pending.png')]); const rejected = assert.rejects(adding, { name: 'AbortError' })
  while (!resolveHash) await tick()
  admission.close(); resolveHash('digest'); await rejected
  assert.deepEqual(admission.snapshot(), [])
})

test('unsupported items are rejected and mutating a snapshot cannot bypass confirmation', async t => {
  const { queue } = harness(t)
  await queue.add([file('unsupported.png', { name: 'Unsupported imaginary equipment' }), file('valid.png')])
  await queue.process()
  const [bad, good] = queue.snapshot()
  assert.equal(bad.status, 'rejected')
  await assert.rejects(queue.confirm([bad.id], empty), /supported equipment/)
  good.confirmed = true; good.candidate.updates.currentStarForce = 99
  await assert.rejects(queue.apply(empty), /Choose distinct/)
  await queue.confirm([good.id], empty)
  assert.equal(importEquipment(await queue.apply(empty)).equipment.hat.currentStarForce, 25)
  await queue.process([good.id]); assert.equal(queue.snapshot().find(row => row.id === good.id).confirmed, false)
})

test('retained canonical options survive cache eviction without skipping corrected-field validation', async t => {
  let cache
  const { queue, stats } = harness(t, { overrides: { createPipeline(options) {
    cache = options.sharedOptions
    return createRecognitionPipeline(options)
  } } })
  await queue.add([file('valid.png')]); await queue.process()
  const id = queue.snapshot()[0].id, requests = stats.requests
  cache.clear()
  await queue.edit(id, { currentStarForce: 99 })
  assert.notEqual(queue.snapshot()[0].candidate.fields.starForce.status, 'accepted')
  await queue.edit(id, { currentStarForce: 21 })
  cache.clear(); await queue.confirm([id], empty)
  cache.clear(); const imported = importEquipment(await queue.apply(empty))
  assert.equal(imported.equipment.hat.currentStarForce, 21)
  assert.equal(stats.requests, requests)
})

test('cached bulk confirmation yields to cancellation before committing approvals', async t => {
  const { queue } = harness(t)
  await queue.add([file('valid.png')]); await queue.process()
  const id = queue.snapshot()[0].id
  const confirming = queue.confirm([id], empty)
  queue.cancel()
  await assert.rejects(confirming, { name: 'AbortError' })
  assert.equal(queue.snapshot()[0].confirmed, false)
  await assert.rejects(queue.apply(empty), /Choose distinct/)
})

test('immutable presentation snapshots reuse detached evidence and refresh after validation', async t => {
  const { queue } = harness(t)
  await queue.add([file('valid.png')]); await queue.process()
  const first = queue.snapshot({ immutable: true })[0]
  const again = queue.snapshot({ immutable: true })[0]
  assert.equal(first.candidate, again.candidate)
  assert.equal(first.snapshots, again.snapshots)
  assert.throws(() => { first.candidate.updates.currentStarForce = 99 }, TypeError)
  first.fields.length = 0
  assert.equal(queue.snapshot({ immutable: true })[0].fields.length, 3)
  const mutable = queue.snapshot()[0]
  mutable.candidate.updates.currentStarForce = 99
  assert.equal(again.candidate.updates.currentStarForce, 25)
  await queue.edit(first.id, { currentStarForce: 21 })
  const edited = queue.snapshot({ immutable: true })[0]
  assert.notEqual(edited.candidate, first.candidate)
  assert.equal(edited.candidate.fields.starForce.value, 21)
  assert.equal(first.candidate.fields.starForce.value, 25)
  queue.close(); assert.deepEqual(queue.snapshot({ immutable: true }), [])
})

test('atomic merge rejects fixed slots, class-ineligible equipment, and overall/bottom conflicts', () => {
  const overall = equipmentChoices('top', 'Hero').find(item => item.overall)
  const bottom = equipmentChoices('bottom', 'Hero')[0]
  const proposal = (item, slot) => ({ equipment: { id: item.id, slot }, updates: { currentStarForce: 0 } })
  assert.throws(() => mergeRecognitionDrafts(empty, [proposal(overall, 'top'), proposal(bottom, 'bottom')]), /overall and bottom|conflicting slots/)
  assert.throws(() => mergeRecognitionDrafts(empty, [proposal(ring, 'ring-4')]), /supported/)
  assert.throws(() => mergeRecognitionDrafts(empty, [proposal(hat, 'weapon')]), /supported/)
})

test('releaseImage frees pixels without invalidating review, reload and close still invalidate', async () => {
  let closes = 0
  const source = createScreenshotSession({ decode: async () => ({ width: 10, height: 10, close() { closes++ } }) })
  await source.load({}); const revision = source.revision, signal = source.signal
  source.releaseImage(); assert.equal(closes, 1); assert.equal(source.dimensions, null)
  assert.equal(source.revision, revision); assert.equal(signal.aborted, false)
  await source.load({}); assert.ok(source.revision > revision); assert.equal(signal.aborted, true)
  source.close(); assert.equal(closes, 2)
})


test('batch summaries reuse validation snapshots, release pixels and revalidate Back edits without OCR', async t => {
  const { queue, stats } = harness(t)
  await queue.add([file('summary.png')]); await queue.process()
  const id = queue.snapshot()[0].id
  await queue.confirm([id], empty)
  const calls = stats.calls, requests = stats.requests
  const summary = await queue.prepareSummary(empty)
  assert.ok(Object.isFrozen(summary.entries[0].accepted.updates))
  assert.equal(stats.live, 0)
  assert.equal(importEquipment(empty).equipment.hat, undefined)
  assert.equal(importEquipment(applyImportChanges(summary, empty, [id])).equipment.hat.currentStarForce, 25)
  await queue.edit(id, { currentStarForce: 21 })
  await queue.confirm([id], empty)
  const corrected = await queue.prepareSummary(empty)
  assert.equal(importEquipment(applyImportChanges(corrected, empty, [id])).equipment.hat.currentStarForce, 21)
  assert.equal(summary.entries[0].accepted.updates.currentStarForce, 25)
  assert.equal(stats.calls, calls); assert.equal(stats.requests, requests)
  queue.close(); assert.deepEqual(queue.snapshot(), [])
})

test('cancelling batch summary validation prevents a late summary', async t => {
  const { queue } = harness(t)
  await queue.add([file('summary.png')]); await queue.process()
  await queue.confirm([queue.snapshot()[0].id], empty)
  const pending = queue.prepareSummary(empty)
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  queue.cancel(); await rejected
  assert.equal(importEquipment(empty).equipment.hat, undefined)
})


test('replacement consent carries into summary only for the draft confirmed by the batch', async t => {
  const { queue } = harness(t)
  await queue.add([file('replacement.png')]); await queue.process()
  const id = queue.snapshot()[0].id
  const other = equipmentChoices('hat', 'Hero').find(item => item.id !== hat.id)
  const profile = exportEquipment({ hat: other }, 'Hero')
  queue.consent(id, { replace: true })
  await queue.confirm([id], profile)
  assert.equal((await queue.prepareSummary(profile)).entries[0].replacementConfirmed, true)
  const changed = exportEquipment({ hat: { ...other, currentStarForce: 1 } }, 'Hero')
  assert.equal((await queue.prepareSummary(changed)).entries[0].replacementConfirmed, false)
})


test('whole-batch preparation needs no per-image confirmation and defers replacement approval', async t => {
  const { queue, stats } = harness(t)
  await queue.add([file('ready.png')])
  await assert.rejects(queue.prepareSummary(empty, { all: true }), /Finish processing/)
  await queue.process()
  const [row] = queue.snapshot(), calls = stats.calls, requests = stats.requests
  assert.equal(row.confirmed, false)
  assert.equal(batchReviewState(row, [row], {}).ready, true)
  assert.equal(batchFieldValue('starForce', row.candidate.fields.starForce), '25 stars')
  const other = equipmentChoices('hat', 'Hero').find(item => item.id !== hat.id)
  const profile = exportEquipment({ hat: other }, 'Hero')
  const summary = await queue.prepareSummary(profile, { all: true })
  assert.throws(() => applyImportChanges(summary, profile, [row.id]), /Confirm replacement/)
  assert.equal(importEquipment(applyImportChanges(summary, profile, [row.id], { replacements: [row.id] })).equipment.hat.id, hat.id)
  assert.equal(stats.calls, calls); assert.equal(stats.requests, requests)
})

test('whole-batch readiness blocks duplicates, incomplete imports and ambiguous positions', async t => {
  const { queue } = harness(t)
  await queue.add([file('a.png', { partial: true }), file('b.png', { copy: 2 })]); await queue.process()
  let rows = queue.snapshot()
  assert.ok(rows.every(row => !batchReviewState(row, rows, {}).ready))
  queue.remove(rows[1].id)
  await assert.rejects(queue.prepareSummary(empty, { all: true }), /incomplete/)
  queue.consent(rows[0].id, { incomplete: true, partialFlames: true })
  rows = queue.snapshot()
  assert.equal(batchReviewState(rows[0], rows, {}).ready, true)
  assert.equal((await queue.prepareSummary(empty, { all: true })).entries.length, 1)
  const rings = harness(t).queue
  await rings.add([file('ring.png', { name: ring.name })]); await rings.process()
  rows = rings.snapshot()
  assert.equal(batchReviewState(rows[0], rows, {}).ready, false)
  await assert.rejects(rings.prepareSummary(empty, { all: true }), /destination/)
})
