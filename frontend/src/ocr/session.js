import { encodeCanvas } from './canvas.js'

const abortError = () => new DOMException('OCR cancelled.', 'AbortError')

// Construction has no worker, network, storage, or DOM side effects.
export function createOcrSession({
  loadEngine = () => import('./engine.js'), encode = encodeCanvas,
} = {}) {
  let engine = null
  let operation = null
  let closed = false
  function terminate() { engine?.terminate(); engine = null }
  function cancel() {
    const current = operation
    operation = null
    terminate()
    current?.reject(abortError())
  }
  return {
    get closed() { return closed },
    cancel,
    close() { closed = true; cancel() },
    async recognize(canvas, { signal, onProgress, timeoutMs = 90_000 } = {}) {
      if (closed || signal?.aborted) throw abortError()
      if (operation) throw new Error('Recognition is already running in this import session.')
      if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
        throw new RangeError('OCR timeout must be between 1 and 300000 milliseconds.')
      }
      const current = {}
      operation = current
      const interrupted = new Promise((_, reject) => { current.reject = reject })
      const isCurrent = () => operation === current && !closed
      const check = () => { if (!isCurrent()) throw abortError() }
      const report = value => {
        if (isCurrent()) {
          // UI callbacks must not break worker message handling or leak payloads.
          try { onProgress?.(value) } catch { /* Caller owns presentation errors. */ }
        }
      }
      const abort = () => { if (isCurrent()) cancel() }
      signal?.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(() => {
        if (!isCurrent()) return
        operation = null
        terminate()
        current.reject(new DOMException('OCR timed out. Please retry with a smaller crop.', 'TimeoutError'))
      }, timeoutMs)
      const work = async () => {
        report({ status: 'preparing image', progress: 0 })
        const bytes = await encode(canvas)
        check()
        if (!engine) {
          const module = await loadEngine()
          check()
          const initializing = module.createEngine({ onProgress: value => {
            if (engine === initializing) operation?.report(value)
          } })
          engine = initializing
          await initializing.initialize()
          check()
        }
        const result = await engine.recognize(bytes)
        check()
        report({ status: 'complete', progress: 1 })
        return result
      }
      current.report = report
      try { return await Promise.race([work(), interrupted]) }
      catch (error) {
        if (isCurrent()) terminate()
        throw error
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        if (operation === current) operation = null
      }
    },
  }
}
