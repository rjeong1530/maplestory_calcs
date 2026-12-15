// Optional instrumentation shared by the existing local browser harnesses.
import { cpus, totalmem, platform, release } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
const execute = promisify(execFile)

// Condense existing reports for review/versioning; no new OCR execution path.
export async function writePerformanceSummary(root) {
  const directory = join(root, 'tests/fixtures/ocr')
  const read = async name => JSON.parse(await readFile(join(directory, `benchmark-${name}.json`), 'utf8'))
  const distribution = values => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2)
    return { count: sorted.length, meanMs: values.reduce((a, b) => a + b, 0) / values.length,
      medianMs: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
      worstMs: sorted.at(-1) }
  }
  const summarize = report => {
    const p = report.performance, b = report.browserPerformance
    const images = report.results?.map(row => ({ file: row.file, elapsedMs: row.actual.elapsedMs, dimensions: row.actual.dimensions })) ?? p.images
    return {
      latency: distribution(images.map(row => row.elapsedMs)), firstImageMs: images[0].elapsedMs,
      warmWorkerLatency: p.images ? distribution(images.slice(1).map(row => row.elapsedMs)) : null,
      totalBatchMs: report.elapsedMs, firstWorkerInitializationMs: p.workers[0].initializationMs,
      cachedWorkerInitialization: distribution(p.workers.slice(1).map(row => row.initializationMs).filter(Number.isFinite)),
      retries: report.summary?.retries ?? report.rows.reduce((n, row) => n + row.retries, 0),
      completedWorkerPassesIncludingLifecycleChecks: p.actions.filter(row => row.action === 'recognize').length,
      apiRequestsIncludingLifecycleChecks: p.api.length,
      snapshotCalls: p.snapshotCosts?.length, snapshotTotalMs: p.snapshotCosts?.reduce((a, b) => a + b, 0),
      longTasks: p.longTasks, maxTimerDelayMs: p.maxTimerDelayMs,
      rendererHeapPeakBytes: p.rendererHeapPeakBytes, rendererHeapFinalBytes: p.rendererHeapSamples.at(-1)?.bytes,
      browserPrivatePeakBytes: b.peakPrivateBytes, browserPrivateInitialBytes: b.processMemory[0]?.privateBytes,
      browserPrivateFinalBytes: b.processMemory.at(-1)?.privateBytes, skippedProcessSamples: b.failures.length,
      images: images.map(row => ({ file: row.file, elapsedMs: row.elapsedMs, dimensions: row.dimensions })),
      confirmationAndApplication: report.confirmationAndApplication, lifecycle: report.lifecycle,
      assets: b.requests.filter(row => /traineddata|wasm|worker\.min/.test(row.url)).map(({ url, ...row }) => ({ path: new URL(url).pathname, ...row })),
    }
  }
  const before = await read('performance-before'), after = await read('performance-after')
  const batchBefore = await read('batch-performance-before'), batchAfter = await read('batch')
  const summary = {
    fixtureType: 'development', unseenFixtures: 0, conditions: batchAfter.browserPerformance.conditions,
    accuracyBefore: before.summary, accuracyAfter: after.summary,
    batchExactSupportedEquipmentBefore: batchBefore.exactSupportedEquipment, batchExactSupportedEquipmentAfter: batchAfter.exactSupportedEquipment,
    unsupportedFieldsExcluded: Object.fromEntries(['starForce', 'flames', 'potential'].map(key => [key, after.summary.fields[key].unsupported])),
    singleBefore: summarize(before), singleAfter: summarize(after), batchBefore: summarize(batchBefore), batchAfter: summarize(batchAfter),
    buildAssets: batchAfter.buildAssets,
    limitations: [
      'No unseen or real unsupported/malformed-tooltip image set; no generalization or whole-image rejection accuracy claim.',
      'Single harness starts a new worker per file; batch uses one warm worker. Single timing excludes decode; batch image timing includes decode and review capture.',
      'Renderer heap sampled at 50ms excludes workers/WASM/GPU; Windows private committed bytes sampled about once per second include isolated browser processes, not physical memory. Samples can miss peaks; no forced GC.',
      'Transient process lookup failures were skipped and counted. Instrumentation and CDP worker auto-attachment add overhead; these are local desktop development runs, not production/mobile latency.',
      'Queue harness models UI snapshot subscription but does not measure React render/paint costs. Timer delays and long tasks are separate metrics.',
      'Worker script network completion bytes unavailable in CDP capture; use local build size, not an invented transfer count. Deployed network compression/cache headers not measured.',
      'Single before/after variation is noise, not an optimization claim. Cached batch confirmation yields per row to keep input/cancellation responsive.',
    ],
  }
  await writeFile(join(directory, 'benchmark-performance-summary.json'), JSON.stringify(summary, null, 2) + '\n')
  return summary
}

export async function buildAssetInventory(root) {
  const directory = join(root, 'dist')
  const entries = []
  async function walk(path) {
    for (const file of await readdir(join(directory, path), { withFileTypes: true })) {
      const relative = path + '/' + file.name
      if (file.isDirectory()) await walk(relative)
      else {
        const data = await readFile(join(directory, relative))
        entries.push({ path: relative, bytes: data.length, gzipBytes: gzipSync(data).length })
      }
    }
  }
  try {
    await walk('assets'); await walk('ocr')
    const html = await readFile(join(directory, 'index.html'), 'utf8')
    const initial = new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^" ]+\.js)"/g)].map(m => m[1]))
    for (const path of initial) {
      const code = await readFile(join(directory, path), 'utf8')
      for (const match of code.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) initial.add('assets/' + match[1])
    }
    return { entries, initialJavaScript: entries.filter(row => initial.has(row.path)),
      initialJavaScriptBytes: entries.filter(row => initial.has(row.path)).reduce((n, row) => n + row.bytes, 0),
      note: 'Local production files and computed gzip sizes, not deployed transfer sizes; initial static JS import graph excludes route prefetches and CSS/images.' }
  } catch (error) { return { unavailable: error.message, instruction: 'Run npm run build before the benchmark.' } }
}

export async function performanceMonitor(command, port) {
  const requests = new Map(), pending = new Set(), processMemory = []
  const failures = []
  const browserVersion = await command('Browser.getVersion')
  const dispatch = message => {
    const { method, params = {}, sessionId = '' } = message
    if (method === 'Target.attachedToTarget') {
      const work = (async () => {
        try { await command('Network.enable', {}, params.sessionId) }
        catch (error) { failures.push(error.message) }
        finally { await command('Runtime.runIfWaitingForDebugger', {}, params.sessionId).catch(() => {}) }
      })()
      pending.add(work); work.finally(() => pending.delete(work))
    }
    const key = sessionId + ':' + params.requestId
    if (method === 'Network.requestWillBeSent') requests.set(key, { url: params.request.url, method: params.request.method })
    const row = requests.get(key)
    if (!row) return
    if (method === 'Network.responseReceived') Object.assign(row, { status: params.response.status,
      fromDiskCache: Boolean(params.response.fromDiskCache), fromServiceWorker: Boolean(params.response.fromServiceWorker) })
    if (method === 'Network.requestServedFromCache') row.fromMemoryCache = true
    if (method === 'Network.loadingFinished') row.encodedDataLength = params.encodedDataLength
  }
  // Browser-scoped process IDs include this isolated browser's renderers/workers/GPU.
  // Sum private bytes rather than working sets (which double-count shared pages).
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let sequence = 0, busy = false, stopped = false
  const jobs = new Map()
  ws.onmessage = event => {
    const message = JSON.parse(event.data), job = jobs.get(message.id)
    if (job) {
      jobs.delete(message.id)
      if (message.error) job.reject(new Error(message.error.message))
      else job.resolve(message.result)
    }
  }
  const browserCommand = method => new Promise((resolve, reject) => {
    const id = ++sequence; jobs.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method }))
  })
  const sample = async () => {
    if (busy || stopped || platform() !== 'win32') return
    busy = true
    try {
      const { processInfo } = await browserCommand('SystemInfo.getProcessInfo')
      const ids = processInfo.map(p => Number(p.id)).filter(Number.isSafeInteger)
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-Command',
        `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64,WorkingSet64 | ConvertTo-Json -Compress`],
      { windowsHide: true, timeout: 5000 })
      const value = JSON.parse(stdout), rows = Array.isArray(value) ? value : [value]
      processMemory.push({ atMs: performance.now(), processes: rows.length,
        privateBytes: rows.reduce((n, r) => n + r.PrivateMemorySize64, 0), workingSetSumBytes: rows.reduce((n, r) => n + r.WorkingSet64, 0) })
    } catch (error) { failures.push(error.message) }
    finally { busy = false }
  }
  await sample()
  const timer = setInterval(sample, 1000)
  return {
    dispatch,
    async start() {
      await command('Network.enable')
      await command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    },
    async finish() {
      clearInterval(timer)
      while (busy) await new Promise(resolve => setTimeout(resolve, 25))
      await sample(); stopped = true; await Promise.allSettled([...pending]); ws.close()
      return { conditions: { browser: browserVersion, cpu: cpus()[0]?.model, logicalProcessors: cpus().length,
        hostRamBytes: totalmem(), os: `${platform()} ${release()}`, serving: `${process.env.OCR_PRODUCTION === '1' ? 'Vite production preview' : 'Vite development'}, localhost API, isolated fresh Chrome profile, no CPU/network throttling` },
      requests: [...requests.values()].filter(row => /ocr|tesseract|traineddata|wasm|item-options/.test(row.url)),
      processMemory, peakPrivateBytes: Math.max(0, ...processMemory.map(row => row.privateBytes)),
      memoryScope: 'approximately 1s sampled Windows private committed bytes summed across isolated Chrome processes; not physical RAM; working sets include shared pages; sampling can miss peaks', failures }
    },
  }
}
