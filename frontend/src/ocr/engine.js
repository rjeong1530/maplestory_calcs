import { ocrAssetPaths } from './assets.js'

// Small adapter for the pinned Tesseract 7 worker protocol. Owning the native
// Worker from creation permits termination even while core/language loading hangs.
// Do not upgrade independently of the real-browser protocol smoke test.
export function createEngine({ onProgress, WorkerClass = globalThis.Worker, paths = ocrAssetPaths() } = {}) {
  const worker = new WorkerClass(paths.workerPath)
  let pending = null
  let sequence = 0
  let stopped = false
  let failure = null
  function fail() {
    failure = new Error('OCR worker failed. Please retry.')
    pending?.reject(failure)
    pending = null
    stopped = true
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
  }
  worker.onerror = event => { event.preventDefault?.(); fail() }
  worker.onmessageerror = fail
  worker.onmessage = ({ data }) => {
    if (stopped || !pending || data.jobId !== pending.id) return
    if (data.status === 'progress') {
      onProgress?.({ status: String(data.data.status), progress: Math.max(0, Math.min(1, Number(data.data.progress) || 0)) })
    } else if (data.status === 'resolve') {
      pending.resolve(data.data)
      pending = null
    } else if (data.status === 'reject') fail() // Never expose worker payloads in logs/errors.
  }
  function request(action, payload, transfer = []) {
    if (stopped) return Promise.reject(failure ?? new DOMException('OCR stopped.', 'AbortError'))
    if (pending) return Promise.reject(new Error('OCR worker is busy.'))
    return new Promise((resolve, reject) => {
      const id = `ocr-${++sequence}`
      pending = { id, resolve, reject }
      try { worker.postMessage({ workerId: 'ocr', jobId: id, action, payload }, transfer) }
      catch { fail() }
    })
  }
  return {
    async initialize() {
      await request('load', { options: { lstmOnly: true, corePath: paths.corePath, logging: false } })
      await request('loadLanguage', { langs: 'eng', options: {
        langPath: paths.langPath, cachePath: paths.cachePath,
        cacheMethod: 'write', gzip: true, lstmOnly: true,
      } })
      await request('initialize', { langs: 'eng', oem: 1, config: {} })
    },
    async recognize(bytes) {
      const data = await request('recognize', {
        image: bytes, options: {}, output: { text: true, blocks: true },
      }, [bytes.buffer])
      // Remove encoded input from the worker filesystem between regions.
      await request('FS', { method: 'unlink', args: ['/input'] })
      const words = []
      for (const block of data.blocks ?? []) for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) for (const word of line.words ?? []) {
          words.push({ text: word.text, confidence: word.confidence, bbox: { ...word.bbox } })
        }
      }
      return { text: data.text ?? '', confidence: data.confidence ?? 0, words }
    },
    terminate() {
      if (stopped) return
      stopped = true
      pending?.reject(new DOMException('OCR stopped.', 'AbortError'))
      pending = null
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
    },
  }
}
