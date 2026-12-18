import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectScreenshot, decodeScreenshot, screenshotFromTransfer, MAX_SCREENSHOT_BYTES } from '../src/ocr/screenshot.js'
import { preprocessingPlan, splitColumns, transformPixels, DEFAULT_PREPROCESSING } from '../src/ocr/preprocess.js'
import { createScreenshotSession } from '../src/ocr/screenshotSession.js'

function png(width = 100, height = 50, animated = false) {
  const bytes = new Uint8Array(animated ? 57 : 45)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13); view.setUint32(12, 0x49484452)
  view.setUint32(16, width); view.setUint32(20, height)
  if (animated) view.setUint32(37, 0x6163544c)
  view.setUint32(animated ? 49 : 37, 0x49454e44)
  return bytes
}
test('header preflight rejects oversized, animated, malformed and disguised inputs', () => {
  assert.deepEqual(inspectScreenshot(png(), 'image/png'), { width: 100, height: 50 })
  for (const bytes of [png(8193, 1), png(5000, 5000), png(0, 2), png(1, 1, true), png().slice(0, 20)]) {
    assert.throws(() => inspectScreenshot(bytes, 'image/png'))
  }
  assert.throws(() => inspectScreenshot(png(), 'image/jpeg'))
  const jpeg = new Uint8Array([255, 216, 255, 194, 0, 8, 8, 0, 50, 0, 100, 1, 255, 218, 0, 2])
  assert.deepEqual(inspectScreenshot(jpeg, 'image/jpeg'), { width: 100, height: 50 })
  assert.throws(() => inspectScreenshot(jpeg.slice(0, 7), 'image/jpeg'))
  const duplicateFrame = new Uint8Array([...jpeg.slice(0, 12), ...jpeg.slice(2)])
  assert.throws(() => inspectScreenshot(duplicateFrame, 'image/jpeg'))
})

test('file type/size/dimensions are checked before decode; late cancellation closes bitmaps', async () => {
  let decodes = 0, closes = 0
  const controller = new AbortController()
  const decode = async () => { decodes++; controller.abort(); return { width: 100, height: 50, close() { closes++ } } }
  for (const file of [new Blob(['svg'], { type: 'image/svg+xml' }), new Blob([png(8193, 1)], { type: 'image/png' }),
    new Blob([new Uint8Array(MAX_SCREENSHOT_BYTES + 1)], { type: 'image/png' })]) {
    await assert.rejects(decodeScreenshot(file, { decode }))
  }
  assert.equal(decodes, 0)
  await assert.rejects(decodeScreenshot(new Blob([png()], { type: 'image/png' }), { decode, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(closes, 1)
})

test('decoded dimensions must agree and failed validation releases bitmap', async () => {
  let closes = 0
  await assert.rejects(decodeScreenshot(new Blob([png()], { type: 'image/png' }), {
    decode: async () => ({ width: 200, height: 50, close() { closes++ } }),
  }), /dimensions/)
  assert.equal(closes, 1)
})

test('default decoding disables browser color conversion for OCR', async t => {
  const file = new Blob([png()], { type: 'image/png' })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'createImageBitmap', previous)
    else delete globalThis.createImageBitmap
  })
  let called = false
  globalThis.createImageBitmap = async (blob, options) => {
    called = true
    assert.equal(blob, file)
    assert.deepEqual(options, { colorSpaceConversion: 'none' })
    return { width: 100, height: 50, close() {} }
  }
  await decodeScreenshot(file)
  assert.equal(called, true)
})

test('transfers require exactly one file, without URL/text fallback', () => {
  const file = new Blob([png()], { type: 'image/png' })
  assert.equal(screenshotFromTransfer({ files: [file] }), file)
  for (const files of [[], [file, file]]) assert.throws(() => screenshotFromTransfer({ files }))
})

test('crop and split preserve pixel coverage and reject invalid/oversized transformations', () => {
  assert.deepEqual(splitColumns({ x: 10, y: 4, width: 101, height: 20 }, 3).map(r => [r.x, r.width]), [[10, 33], [43, 34], [77, 34]])
  const [plan] = preprocessingPlan(100, 100, { region: { x: 5, y: 6, width: 20, height: 30 }, scale: 2 })
  assert.equal(plan.width, 40)
  assert.equal(plan.scaleY, 2)
  for (const settings of [{ scale: 5 }, { scale: NaN }, { threshold: 256 }, { contrast: -1 }, { columns: 9 },
    { region: { x: 99, y: 0, width: 2, height: 1 } }]) assert.throws(() => preprocessingPlan(100, 100, settings))
  assert.throws(() => preprocessingPlan(3000, 2000))
  assert.equal(preprocessingPlan(3000, 2000, { columns: 2 }).length, 2)
})

test('conservative defaults preserve pixels; grayscale, contrast, invert, threshold and alpha are deterministic', () => {
  const original = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0])
  const pixels = original.slice()
  transformPixels(pixels, DEFAULT_PREPROCESSING)
  assert.deepEqual([...pixels], [255, 0, 0, 255, 255, 255, 255, 255])
  transformPixels(pixels, { ...DEFAULT_PREPROCESSING, grayscale: true })
  assert.deepEqual([...pixels.slice(0, 4)], [54, 54, 54, 255])
  transformPixels(pixels, { ...DEFAULT_PREPROCESSING, invert: true, threshold: 128 })
  assert.deepEqual([...pixels], [255, 255, 255, 255, 0, 0, 0, 255])
  transformPixels(pixels, { ...DEFAULT_PREPROCESSING, contrast: 0 })
  assert.equal(pixels[0], 128)
  assert.equal(original[1], 0)
})

function fakeSession() {
  let closes = 0, allocations = 0
  const source = { width: 100, height: 50, close() { closes++ } }
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }) }
  return { source, canvas, get closes() { return closes }, get allocations() { return allocations },
    session: createScreenshotSession({ decode: async () => source, makeCanvas: () => { allocations++; return canvas } }) }
}
test('processing is sequential, rejects overlap, reuses one canvas and retains original for retries', async () => {
  const h = fakeSession()
  await h.session.load({})
  const seen = []
  await h.session.process({ columns: 3 }, async (canvas, plan) => {
    seen.push(plan.index)
    await assert.rejects(h.session.process({}, () => {}), /already running/)
    await assert.rejects(h.session.load({}), /already running/)
    assert.equal(canvas, h.canvas)
  })
  assert.deepEqual(seen, [0, 1, 2])
  assert.equal(h.allocations, 1)
  assert.equal(h.canvas.width, 0)
  assert.equal(h.closes, 0)
  await h.session.process({}, async () => {})
  await h.session.load({})
  assert.equal(h.closes, 1)
  h.session.close(); h.session.close()
  assert.equal(h.closes, 2)
})

test('consumer failure releases canvas; closing aborts consumers and stops remaining columns', async () => {
  const h = fakeSession()
  await h.session.load({})
  await assert.rejects(h.session.process({}, () => { throw new Error('consumer failed') }), /consumer/)
  assert.equal(h.canvas.width, 0)
  let calls = 0
  await assert.rejects(h.session.process({ columns: 3 }, (_, { signal }) => {
    calls++; h.session.close(); assert.equal(signal.aborted, true)
  }), { name: 'AbortError' })
  assert.equal(calls, 1)
  assert.equal(h.closes, 1)
})
