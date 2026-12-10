import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createOcrSession } from '../src/ocr/session.js'
import { createEngine } from '../src/ocr/engine.js'
import { ocrAssetPaths } from '../src/ocr/assets.js'
import { bindOcrLifecycle } from '../src/ocr/lifecycle.js'
import { encodeCanvas, MAX_OCR_PIXELS } from '../src/ocr/canvas.js'
import { ocrAssetFiles } from '../src/ocr/viteAssets.js'

test('OCR dependency pins, asset namespace and distributed notices stay aligned', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url)))
  for (const [name, version] of Object.entries({ 'tesseract.js': '7.0.0', 'tesseract.js-core': '7.0.0', '@tesseract.js-data/eng': '1.0.0' })) {
    assert.equal(manifest.dependencies[name], version)
    assert.equal(lock.packages['node_modules/' + name].version, version)
  }
  assert.match(ocrAssetPaths('/', 'https://example.test').workerPath, /tesseract-7\.0\.0-core-7\.0\.0-eng-1\.0\.0/)
  const assets = ocrAssetFiles()
  for (const name of ['LICENSE-tesseract.txt', 'LICENSE-core.txt', 'worker.min.js.LICENSE.txt', 'THIRD_PARTY.txt']) {
    assert.ok((await readFile(assets.get(name), 'utf8')).length > 100)
  }
})

const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
function harness(overrides = {}) {
  const engines = []
  let imports = 0
  const session = createOcrSession({
    encode: async () => new Uint8Array([1]),
    loadEngine: async () => {
      imports++
      return { createEngine({ onProgress }) {
        const engine = {
          onProgress, terminated: 0, initialize: async () => {},
          recognize: async () => ({ text: 'MAPLE', confidence: 95, words: [] }),
          terminate() { this.terminated++ }, ...overrides,
        }
        engines.push(engine)
        return engine
      } }
    },
  })
  return { session, engines, get imports() { return imports } }
}

test('sessions are lazy, sequential requests reuse one worker, and close is final/idempotent', async () => {
  const h = harness()
  assert.equal(h.imports, 0)
  assert.equal((await h.session.recognize({})).text, 'MAPLE')
  await h.session.recognize({})
  assert.equal(h.imports, 1)
  h.session.close()
  h.session.close()
  assert.equal(h.engines[0].terminated, 1)
  await assert.rejects(h.session.recognize({}), { name: 'AbortError' })
})

test('concurrent requests do not duplicate initialization or queue images', async () => {
  const gate = deferred()
  const h = harness({ initialize: () => gate.promise })
  const first = h.session.recognize({})
  await tick()
  await assert.rejects(h.session.recognize({}), /already running/)
  assert.equal(h.engines.length, 1)
  gate.resolve()
  await first
  h.session.close()
})

for (const stage of ['initialize', 'recognize']) {
  test(`cancellation during ${stage} rejects promptly, ignores stale results/progress, and permits retry`, async () => {
    const gate = deferred()
    const h = harness({ [stage]: () => gate.promise })
    const progress = []
    const pending = h.session.recognize({}, { onProgress: p => progress.push(p) })
    await tick()
    h.session.cancel()
    await assert.rejects(pending, { name: 'AbortError' })
    const count = progress.length
    const next = h.session.recognize({}, { onProgress: p => progress.push(p) })
    await tick()
    h.engines[0].onProgress({ status: 'stale', progress: 1 })
    assert.equal(progress.some(p => p.status === 'stale'), false)
    assert.ok(progress.length >= count)
    gate.resolve({ text: 'new', confidence: 90, words: [] })
    await next
    assert.equal(h.engines[0].terminated, 1)
    h.session.close()
  })
}

test('abort before/while dynamic import creates no worker, including a late module arrival', async () => {
  const gate = deferred()
  let created = 0
  const session = createOcrSession({ encode: async () => new Uint8Array(), loadEngine: () => gate.promise })
  const controller = new AbortController()
  const pending = session.recognize({}, { signal: controller.signal })
  await tick()
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  gate.resolve({ createEngine: () => { created++; throw new Error('must not run') } })
  await tick()
  assert.equal(created, 0)
  await assert.rejects(session.recognize({}, { signal: controller.signal }), { name: 'AbortError' })
  session.close()
})

test('timeout covers initialization and terminates a hung worker', async () => {
  const h = harness({ initialize: () => new Promise(() => {}) })
  await assert.rejects(h.session.recognize({}, { timeoutMs: 20 }), { name: 'TimeoutError' })
  assert.equal(h.engines[0].terminated, 1)
  h.session.close()
})

test('worker errors reset the session for explicit recovery; callback errors are isolated', async () => {
  const h = harness()
  await h.session.recognize({}, { onProgress: () => { throw new Error('UI error') } })
  h.engines[0].recognize = async () => { throw new Error('failed') }
  await assert.rejects(h.session.recognize({}), /failed/)
  assert.equal(h.engines[0].terminated, 1)
  await h.session.recognize({})
  assert.equal(h.engines.length, 2)
  h.session.close()
})

test('encoding timeout never loads OCR and validates timeout bounds', async () => {
  let loads = 0
  const session = createOcrSession({ loadEngine: () => { loads++ }, encode: () => new Promise(() => {}) })
  await assert.rejects(session.recognize({}, { timeoutMs: 10 }), { name: 'TimeoutError' })
  for (const timeoutMs of [0, 0.5, -1, Infinity, 300001]) {
    await assert.rejects(session.recognize({}, { timeoutMs }), RangeError)
  }
  assert.equal(loads, 0)
  session.close()
})

test('encoding and lazy import failures release the busy state for explicit retry', async () => {
  let calls = 0
  const session = createOcrSession({
    encode: async () => {
      if (++calls === 1) throw new Error('encoding failed')
      return new Uint8Array()
    },
    loadEngine: async () => {
      if (calls === 2) throw new Error('module failed')
      return { createEngine: () => ({ initialize: async () => {}, recognize: async () => ({ text: 'ok' }), terminate() {} }) }
    },
  })
  await assert.rejects(session.recognize({}), /encoding failed/)
  await assert.rejects(session.recognize({}), /module failed/)
  assert.equal((await session.recognize({})).text, 'ok')
  session.close()
})

test('canvas boundary rejects URLs and excessive pixels before encoding', async t => {
  class Canvas {
    width = 100
    height = 100
    async convertToBlob() { return new Blob(['png']) }
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas')
  globalThis.OffscreenCanvas = Canvas
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'OffscreenCanvas', descriptor)
    else delete globalThis.OffscreenCanvas
  })
  await assert.rejects(encodeCanvas('https://example.com/image.png'), /local canvas/)
  const canvas = new Canvas()
  assert.ok(await encodeCanvas(canvas) instanceof Uint8Array)
  canvas.width = 4096
  canvas.height = MAX_OCR_PIXELS / 4096 + 1
  await assert.rejects(encodeCanvas(canvas), RangeError)
})

test('asset paths honor nested Vite bases and use only local URLs', () => {
  const paths = ocrAssetPaths('/nested/', 'https://workshop.example/equipment')
  for (const key of ['workerPath', 'corePath', 'langPath']) {
    assert.ok(paths[key].startsWith('https://workshop.example/nested/ocr/'))
  }
})

test('worker protocol returns compact word bounds, transfers image bytes and deletes scratch input', async () => {
  const packets = []
  let native
  class Worker {
    constructor() { native = this }
    terminate() { this.stopped = true }
    postMessage(packet, transfer) {
      packets.push({ ...packet, transfer })
      const data = packet.action === 'recognize' ? {
        text: 'MAPLE', confidence: 96, blocks: [{ paragraphs: [{ lines: [{ words: [
          { text: 'MAPLE', confidence: 95, bbox: { x0: 1, y0: 2, x1: 50, y1: 20 }, symbols: ['omit'] },
        ] }] }] }],
      } : {}
      queueMicrotask(() => this.onmessage?.({ data: { jobId: packet.jobId, status: 'resolve', data } }))
    }
  }
  const engine = createEngine({ WorkerClass: Worker, paths: ocrAssetPaths('/', 'https://test/') })
  await engine.initialize()
  const bytes = new Uint8Array([1, 2])
  const result = await engine.recognize(bytes)
  assert.deepEqual(packets.map(p => p.action), ['load', 'loadLanguage', 'initialize', 'recognize', 'FS'])
  assert.equal(packets[1].payload.options.cacheMethod, 'write')
  assert.equal(packets[3].transfer[0], bytes.buffer)
  assert.equal(result.words[0].bbox.x0, 1)
  assert.equal(Object.hasOwn(result.words[0], 'symbols'), false)
  engine.terminate()
  assert.equal(native.stopped, true)
})

test('native worker failure/termination reject outstanding initialization without waiting for readiness', async () => {
  let native
  class Worker {
    constructor() { native = this }
    postMessage() {}
    terminate() { this.stopped = true }
  }
  const engine = createEngine({ WorkerClass: Worker, paths: ocrAssetPaths('/', 'https://test/') })
  const ready = engine.initialize()
  native.onerror({ preventDefault() {} })
  await assert.rejects(ready, /worker failed/)
  engine.terminate()
  assert.equal(native.stopped, true)
})

for (const trigger of ['hidden', 'removed', 'pagehide', 'popstate', 'close']) {
  test(`lifecycle cleanup handles ${trigger} and removes observers/listeners`, () => {
    let callback, disconnected = false, closes = 0
    const browser = new EventTarget()
    browser.MutationObserver = class {
      constructor(cb) { callback = cb }
      observe() {}
      disconnect() { disconnected = true }
    }
    const host = { isConnected: true, closest: () => null, ownerDocument: { documentElement: {} } }
    const dispose = bindOcrLifecycle({ close() { closes++ } }, host, browser)
    if (trigger === 'hidden') { host.closest = () => ({}); callback() }
    else if (trigger === 'removed') { host.isConnected = false; callback() }
    else if (trigger === 'close') dispose()
    else browser.dispatchEvent(new Event(trigger))
    assert.equal(closes, 1)
    assert.equal(disconnected, true)
    browser.dispatchEvent(new Event('pagehide'))
    assert.equal(closes, 1)
  })
}
