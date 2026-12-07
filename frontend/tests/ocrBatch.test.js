import test from 'node:test'
import assert from 'node:assert/strict'
import { createBatchSession, BATCH_LIMITS } from '../src/ocr/batchSession.js'
import { createScreenshotSession } from '../src/ocr/screenshotSession.js'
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
