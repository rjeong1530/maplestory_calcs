// Real-image OCR regression in an isolated Firefox profile; requires the local API.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditServer } from './ocr-audit-server.mjs'
import { importEquipment } from '../src/data/equipmentSave.js'
import { compareRecognition, summarizeRecognition } from '../tests/fixtures/ocr/comparison.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const batch = process.env.OCR_BATCH === '1'
const fixturePage = batch ? 'ocr-batch.html' : 'ocr-benchmark.html'
test(`Firefox recognizes original screenshots in ${batch ? 'batch' : 'single-image'} mode`, { timeout: 240000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'maple-firefox-ocr-'))
  const portServer = createServer()
  await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve))
  const driverPort = portServer.address().port
  await new Promise(resolve => portServer.close(resolve))
  let server, driver, session, launchError, driverLog = ''
  async function command(path, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(`http://127.0.0.1:${driverPort}${path}`, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(130000),
    })
    const result = await response.json()
    if (result.value?.error) throw new Error(`${result.value.message}\n${driverLog.slice(-3000)}`)
    return result.value
  }
  t.after(async () => {
    if (session) await command(`/session/${session}`, undefined, 'DELETE').catch(() => {})
    driver?.kill()
    server?.httpServer.closeAllConnections(); await server?.close()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  server = await auditServer(root, temporary, fixturePage)
  driver = spawn(process.env.GECKODRIVER_PATH || 'geckodriver', ['--port', String(driverPort)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  driver.stdout.on('data', data => { driverLog += data })
  driver.stderr.on('data', data => { driverLog += data })
  driver.on('error', error => { launchError = error })
  for (let i = 0; i < 100; i++) {
    if (launchError) throw launchError
    if (await command('/status').catch(() => false)) break
    await delay(100)
  }
  const created = await command('/session', { capabilities: { alwaysMatch: {
    browserName: 'firefox', 'moz:firefoxOptions': {
      ...(process.env.FIREFOX_BINARY ? { binary: process.env.FIREFOX_BINARY } : {}), args: ['-headless', '-no-remote'],
    },
  } } })
  session = created.sessionId
  await command(`/session/${session}/timeouts`, { script: 120000 })
  const execute = (script, ...args) => command(`/session/${session}/execute/sync`, { script, args })
  await command(`/session/${session}/url`, { url: `http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/${fixturePage}` })
  for (let i = 0; i < 100 && !await execute(`return !!window.${batch ? 'startBatch' : 'recognizeFile'}`); i++) await delay(100)
  const directory = join(root, 'tests/fixtures/ocr')
  const mapping = JSON.parse(await readFile(join(directory, 'mapping.json'), 'utf8'))
  const profile = importEquipment(await readFile(join(directory, mapping.export), 'utf8'))
  const element = await command(`/session/${session}/element`, { using: 'css selector', value: '#screenshot' })
  const elementId = element['element-6066-11e4-a52e-4f735466cecf']
  const settings = JSON.parse(process.env.OCR_SETTINGS ?? 'null')
  const results = []
  if (batch) {
    const files = (process.env.OCR_FILES ?? 'cursedspellbook.png,destinyaxe.png').split(',')
    const fixtures = mapping.fixtures.filter(row => files.includes(row.file))
    assert.ok(fixtures.length)
    await command(`/session/${session}/element/${elementId}/value`, { text: fixtures.map(row => join(directory, 'screenshots', row.file)).join('\n') })
    const result = await command(`/session/${session}/execute/async`, {
      script: 'const done=arguments[arguments.length-1];window.repeatFullBatch(arguments[0]).then(done,error=>done({error:error.message}));',
      args: [profile.equipmentClass],
    })
    assert.ok(!result.error, result.error)
    assert.equal(result.rows.length, fixtures.length)
    for (const row of result.rows) {
      const fixture = fixtures.find(fixture => fixture.file === row.file)
      const comparison = compareRecognition(row, profile.equipment[fixture.slot], fixture)
      // Rings/pendants need explicit destination selection in a full batch.
      // The reported Axe and Spellbook both have unique destinations.
      for (const [field, supported] of Object.entries(comparison.supported)) {
        if (supported) assert.equal(comparison.comparison[field], 'exact', `${row.file}: ${field}`)
      }
    }
    assert.equal(result.stats.activeWorkers, 0)
    assert.equal(result.stats.decoded, 0)
    assert.equal(result.remaining, 0)
    return
  }
  for (const fixture of mapping.fixtures) {
    if (process.env.OCR_FILES && !process.env.OCR_FILES.split(',').includes(fixture.file)) continue
    await command(`/session/${session}/element/${elementId}/value`, { text: join(directory, 'screenshots', fixture.file) })
    const actual = await command(`/session/${session}/execute/async`, {
      script: 'const done=arguments[arguments.length-1];window.recognizeFile(arguments[0],arguments[1]).then(done,error=>done({error:error.message}));',
      args: [{ equipmentClass: profile.equipmentClass, slot: fixture.slot }, settings],
    })
    assert.ok(!actual.error, actual.error)
    const comparison = compareRecognition(actual, profile.equipment[fixture.slot], fixture)
    results.push({ file: fixture.file, ...comparison, actual })
    console.log(fixture.file, JSON.stringify(comparison.comparison))
  }
  const report = { browser: created.capabilities.browserVersion, settings, summary: summarizeRecognition(results), results }
  await writeFile(join(directory, 'benchmark-firefox-current.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report.summary))
  assert.ok(results.length, 'No screenshot fixtures selected')
  for (const row of results) for (const [field, supported] of Object.entries(row.supported)) {
    if (supported) assert.equal(row.comparison[field], 'exact', `${row.file}: ${field}`)
  }
})
