// Test-only instrumentation. Never records image bytes or recognized text.
export function installPerformanceProbe() {
  const actions = [], workers = [], api = [], samples = [], longTasks = []
  const NativeWorker = window.Worker, nativeFetch = window.fetch.bind(window)
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args)
      this.measurement = { started: performance.now(), terminated: null }
      workers.push(this.measurement)
      this.jobs = new Map()
      this.addEventListener('message', ({ data }) => {
        const job = this.jobs.get(data.jobId)
        if (job && ['resolve', 'reject'].includes(data.status)) {
          actions.push({ action: job.action, start: job.start, elapsedMs: performance.now() - job.start, status: data.status })
          if (job.action === 'initialize') this.measurement.initializationMs = performance.now() - this.measurement.started
          this.jobs.delete(data.jobId)
        }
      })
    }
    postMessage(data, ...args) {
      this.jobs.set(data.jobId, { action: data.action, start: performance.now() })
      return super.postMessage(data, ...args)
    }
    terminate() { this.measurement.terminated ??= performance.now(); return super.terminate() }
  }
  window.fetch = async (...args) => {
    const url = String(args[0])
    if (url.includes('/api/item-options')) api.push({ url, start: performance.now() })
    return nativeFetch(...args)
  }
  const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration }))))
  observer.observe({ type: 'longtask', buffered: true })
  let previous = performance.now(), maxTimerDelayMs = 0
  const sample = () => {
    const now = performance.now()
    maxTimerDelayMs = Math.max(maxTimerDelayMs, now - previous - 50); previous = now
    if (performance.memory) samples.push({ at: now, bytes: performance.memory.usedJSHeapSize })
  }
  const timer = setInterval(sample, 50)
  return {
    mark: () => ({ at: performance.now(), api: api.length, actions: actions.length }),
    read() {
      sample()
      return { actions, workers, api, rendererHeapSamples: samples, rendererHeapPeakBytes: Math.max(0, ...samples.map(s => s.bytes)),
        maxTimerDelayMs, longTasks, memoryScope: '50ms sampled renderer JS heap; excludes worker/WASM/GPU; no forced GC',
        userAgentMemoryAvailable: typeof performance.measureUserAgentSpecificMemory === 'function' }
    },
    stop() { clearInterval(timer); observer.disconnect() },
  }
}
