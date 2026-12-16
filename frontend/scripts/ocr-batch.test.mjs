// Explicit developer validation only: original files stay local; report is user-requested.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditServer } from './ocr-audit-server.mjs'
import assert from 'node:assert/strict'
import { importEquipment } from '../src/data/equipmentSave.js'
import { performanceMonitor, buildAssetInventory } from './ocr-performance.mjs'


const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'tests/fixtures/ocr/screenshots')

const temporary = await mkdtemp(join(tmpdir(), 'maple-screenshot-ocr-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mapping = JSON.parse(await readFile(join(directory, '../mapping.json'), 'utf8'))
const equipmentProfile = importEquipment(await readFile(join(directory, '..', mapping.export), 'utf8'))
const label = process.argv[2] ?? 'batch'
if (!/^[a-z0-9-]+$/i.test(label)) throw new Error('Invalid report label')

let server, browser, socket, monitor
const commands = new Map()
try {
  server = await auditServer(root, temporary, 'ocr-batch.html')
  const profile = join(temporary, 'profile')
  browser = spawn(process.env.CHROME_BINARY || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome'),
    ['--headless=new', '--enable-precise-memory-info', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
    { windowsHide: true, stdio: 'ignore' })
  let port, launchError
  browser.on('error', error => { launchError = error })
  for (let i = 0; i < 100 && !port; i++) {
    if (launchError) throw launchError
    port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(text => text.split('\n')[0]).catch(() => null)
    if (!port) await sleep(100)
  }
  if (!port) throw new Error('Chrome did not start.')
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let sequence = 0
  socket.onmessage = event => {
    const message = JSON.parse(event.data), task = commands.get(message.id)
    monitor?.dispatch(message)
    if (!task) return
    commands.delete(message.id); clearTimeout(task.timer)
    if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result)
  }
  const command = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence
    commands.set(id, { resolve, reject, timer: setTimeout(() => { commands.delete(id); reject(new Error(`Timeout: ${method}`)) }, 100000) })
    socket.send(JSON.stringify({ id, method, params, sessionId }))
  })
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  monitor = await performanceMonitor(command, port)
  await monitor.start()
  await command('Page.navigate', { url: `http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/ocr-batch.html` })
  for (let i = 0; i < 100 && !await evaluate('!!window.startBatch'); i++) await sleep(50)
  const { root: document } = await command('DOM.getDocument')
  const { nodeId } = await command('DOM.querySelector', { nodeId: document.nodeId, selector: '#screenshot' })
  await command('DOM.setFileInputFiles', { nodeId, files: mapping.fixtures.map(row => join(directory, row.file)) })
  const result = await evaluate('window.startBatch(' + JSON.stringify(equipmentProfile.equipmentClass) + ')')
  assert.equal(result.admission.added, 21)
  assert.equal(result.duplicate.added, 0)
  assert.equal(result.duplicate.duplicates.length, 1)
  assert.equal(result.stats.workers, 1)
  assert.equal(result.stats.peakWorkers, 1)
  assert.equal(result.stats.peakDecoded, 1)
  assert.equal(result.stats.decoded, 0)
  const ambiguous = mapping.fixtures.filter(row => /^(ring|pendant)-/.test(row.slot))
  assert.equal(result.rows.filter(row => row.status === 'needs-destination').length, ambiguous.length)
  const original = JSON.parse(await readFile(join(directory, '..', mapping.export), 'utf8'))
  // Clear current enhancements only; preserve unrelated settings and the unmatched badge.
  const initial = structuredClone(original)
  for (const fixture of mapping.fixtures) {
    const item = initial.equipment[fixture.slot]
    item.current_star_force = 0; item.current_flames = []; item.current_potential = []
  }
  const profileText = JSON.stringify(initial)
  assert.equal(await evaluate('window.tryUnassigned(' + JSON.stringify(profileText) + ')'), true)
  const assigned = await evaluate('window.assignBatch(' + JSON.stringify(ambiguous.map(({file,slot})=>({file,slot}))) + ')')
  const baseline = JSON.parse(await readFile(join(directory, '../benchmark-after.json'), 'utf8'))
  for (const row of assigned) {
    const baselineRow = baseline.results.find(entry => entry.file === row.file)
    const expected = baselineRow.actual.fields
    for (const key of ['equipment','starForce','flames','potential']) {
      if (!baselineRow.supported[key]) {
        assert.equal(row.fields[key].status, 'unsupported', row.file + ':' + key)
        assert.equal(row.fields[key].reason, 'enhancement-not-applicable', row.file + ':' + key)
      } else assert.equal(row.fields[key].status, expected[key].status, row.file + ':' + key)
      const canonical = value => key === 'flames' ? [...value].sort((a,b)=>a.option.localeCompare(b.option)) : value
      assert.deepEqual(canonical(row.fields[key].value), canonical(expected[key].value), row.file + ':' + key)
    }
  }
  const finished = await evaluate('window.finishBatch(' + JSON.stringify(profileText) + ')')
  assert.equal(finished.summaryCounts.recognized, 21)
  assert.equal(finished.summaryCounts.excluded, 0, 'Unsupported fields are inapplicable, not unresolved')
  assert.equal(assigned.reduce((count, row) => count + Object.values(row.fields).filter(field => field.reason === 'enhancement-not-applicable').length, 0), 10)
  assert.equal(finished.apiRequests, 0, 'Summary and application reuse canonical options')
  assert.deepEqual(finished.summaryUi, { cards: 21, themes: 2, applications: 1, savedExportMatches: true })
  const parsed = importEquipment(finished.text)
  const canonicalItem = item => ({ ...item, currentPotential: item.currentPotential.map(line => ({ ...line, value: Number(line.value) })),
    currentFlames: [...item.currentFlames].sort((a, b) => a.option.localeCompare(b.option)) })
  for (const fixture of mapping.fixtures) {
    assert.deepEqual(canonicalItem(parsed.equipment[fixture.slot]), canonicalItem(equipmentProfile.equipment[fixture.slot]), fixture.file)
  }
  assert.deepEqual(parsed.equipment.badge, equipmentProfile.equipment.badge)
  assert.deepEqual(parsed.scoreWeights, equipmentProfile.scoreWeights)
  assert.equal(finished.stats.activeWorkers, 0)
  assert.equal(finished.stats.decoded, 0)
  assert.equal(finished.remaining, 0)
  const lifecycle = await evaluate('window.repeatAndCancel(' + JSON.stringify(equipmentProfile.equipmentClass) + ')')
  assert.equal(lifecycle.activeWorkers, 0)
  assert.equal(lifecycle.cancellation.result, 'AbortError')
  assert.equal(lifecycle.cancellation.status, 'cancelled')
  assert.ok(lifecycle.repeats.every(row => row.status === 'review'))
  const repeatedBatches = []
  const rounds = Number(process.env.OCR_LIFECYCLE_ROUNDS ?? 0)
  assert.ok(Number.isInteger(rounds) && rounds >= 0 && rounds <= 5, 'Lifecycle rounds must be between zero and five.')
  for (let round = 0; round < rounds; round++) {
    const repeat = await evaluate('window.repeatFullBatch(' + JSON.stringify(equipmentProfile.equipmentClass) + ')')
    assert.deepEqual(repeat.rows.map(row => row.fields), result.rows.map(row => row.fields))
    assert.equal(repeat.stats.activeWorkers, 0); assert.equal(repeat.stats.decoded, 0)
    assert.equal(repeat.stats.peakWorkers, 1); assert.equal(repeat.stats.peakDecoded, 1)
    assert.equal(repeat.remaining, 0)
    repeatedBatches.push({ round: round + 1, stats: repeat.stats, rendererHeapBytes: repeat.rendererHeapBytes })
    console.log(`Repeated full batch ${round + 1}/${rounds}: fields unchanged; no live worker, decoded image or queue rows.`)
  }
  const performance = await evaluate('window.batchPerformance()')
  const browserPerformance = await monitor.finish(); monitor = null
  const report = { fixtureType: 'development', images: 21, exactSupportedEquipment: 21,
    explicitDestinations: ambiguous.map(({file,slot})=>({file,slot})), elapsedMs: result.elapsedMs,
    resources: finished.stats, reviewBytes: result.rows.reduce((n,row)=>n+row.reviewBytes,0),
    duplicateDetected: true, unresolvedDestinationsBlocked: true, atomicImportAndSettingsPreserved: true,
    performance, browserPerformance, lifecycle, repeatedBatches, rows: assigned,
    summaryCounts: finished.summaryCounts, summaryUi: finished.summaryUi,
    confirmationAndApplication: { elapsedMs: finished.elapsedMs, apiRequests: finished.apiRequests },
    buildAssets: await buildAssetInventory(root) }
  await writeFile(join(directory, '../benchmark-' + label + '.json'), JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify({ images: report.images, exactSupportedEquipment: report.exactSupportedEquipment, elapsedMs: report.elapsedMs,
    peakPrivateBytes: browserPerformance.peakPrivateBytes, rendererHeapPeakBytes: performance.rendererHeapPeakBytes, lifecycle }, null, 2))

} finally {
  await monitor?.finish()
  for (const task of commands.values()) clearTimeout(task.timer)
  socket?.close()
  if (browser && browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
  server?.httpServer.closeAllConnections(); await server?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep), 'Unexpected temporary path.')
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

