// Explicit developer validation only: original files stay local; report is user-requested.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import assert from 'node:assert/strict'
import { importEquipment } from '../src/data/equipmentSave.js'
import { compareRecognition, summarizeRecognition } from '../tests/fixtures/ocr/comparison.js'
import { performanceMonitor } from './ocr-performance.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'tests/fixtures/ocr/screenshots')
const files = (await readdir(directory)).filter(name => /\.(png|jpe?g)$/i.test(name)).sort()
if (!files.length) throw new Error('No local screenshot fixtures found.')
const temporary = await mkdtemp(join(tmpdir(), 'maple-screenshot-ocr-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mapping = JSON.parse(await readFile(join(directory, '../mapping.json'), 'utf8'))
const equipmentProfile = importEquipment(await readFile(join(directory, '..', mapping.export), 'utf8'))
const label = process.argv[2] ?? 'current'
if (!/^[a-z0-9-]+$/i.test(label)) throw new Error('Invalid report label')
const settings = JSON.parse(process.env.OCR_SETTINGS ?? 'null')
const results = []
let server, browser, socket, monitor
const commands = new Map()
try {
  server = await createServer({ root, configFile: join(root, 'vite.config.js'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } })
  await server.listen()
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
  await command('Page.navigate', { url: `http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/ocr-benchmark.html` })
  for (let i = 0; i < 100 && !await evaluate('!!window.recognizeFile'); i++) await sleep(50)
  const { root: document } = await command('DOM.getDocument')
  const { nodeId } = await command('DOM.querySelector', { nodeId: document.nodeId, selector: '#screenshot' })
  for (const fixture of mapping.fixtures) {
    if (process.env.OCR_FILES && !process.env.OCR_FILES.split(',').includes(fixture.file)) continue
    assert.ok(files.includes(fixture.file))
    const expected = equipmentProfile.equipment[fixture.slot]
    assert.equal(expected.id, fixture.id)
    await command('DOM.setFileInputFiles', { nodeId, files: [join(directory, fixture.file)] })
    const context = { equipmentClass: equipmentProfile.equipmentClass, slot: fixture.slot }
    const actual = await evaluate('window.recognizeFile(' + JSON.stringify(context) + ',' + JSON.stringify(settings) + ')')
    results.push({ file: fixture.file, ...compareRecognition(actual, expected, fixture), actual })
    console.log(fixture.file + ': ' + JSON.stringify(results.at(-1).comparison))
  }
  const performance = await evaluate('window.ocrPerformance()')
  const browserPerformance = await monitor.finish(); monitor = null
  const report = { label, settings, fixtureType: 'development', summary: summarizeRecognition(results), results, performance, browserPerformance }
  await writeFile(join(directory, '../benchmark-' + label + '.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report.summary))
  if (!process.env.OCR_FILES && settings === null) {
    for (const row of results) {
      assert.equal(row.actual.imported?.id, equipmentProfile.equipment[mapping.fixtures.find(f => f.file === row.file).slot].id, row.file)
      assert.ok(row.actual.retries.length <= 2, 'Retry bound')
      for (const [key, supported] of Object.entries(row.supported)) if (supported) {
        assert.ok(row.comparison[key] === 'exact' || row.sourceDiscrepancies.includes(key), `${row.file}: ${key} regressed`)
      }
    }
  }

} finally {
  await monitor?.finish()
  for (const task of commands.values()) clearTimeout(task.timer)
  socket?.close()
  if (browser && browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
  server?.httpServer.closeAllConnections(); await server?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep), 'Unexpected temporary path.')
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

