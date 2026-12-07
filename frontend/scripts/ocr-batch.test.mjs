// Explicit developer validation only: original files stay local; report is user-requested.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import assert from 'node:assert/strict'
import { importEquipment } from '../src/data/equipmentSave.js'


const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'tests/fixtures/ocr/screenshots')

const temporary = await mkdtemp(join(tmpdir(), 'maple-screenshot-ocr-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mapping = JSON.parse(await readFile(join(directory, '../mapping.json'), 'utf8'))
const equipmentProfile = importEquipment(await readFile(join(directory, '..', mapping.export), 'utf8'))
const label = 'batch'
if (!/^[a-z0-9-]+$/i.test(label)) throw new Error('Invalid report label')

let server, browser, socket
const commands = new Map()
try {
  server = await createServer({ root, configFile: join(root, 'vite.config.js'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } })
  await server.listen()
  const profile = join(temporary, 'profile')
  browser = spawn(process.env.CHROME_BINARY || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome'),
    ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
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
    if (!task) return
    commands.delete(message.id); clearTimeout(task.timer)
    if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result)
  }
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    commands.set(id, { resolve, reject, timer: setTimeout(() => { commands.delete(id); reject(new Error(`Timeout: ${method}`)) }, 100000) })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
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
    const expected = baseline.results.find(entry => entry.file === row.file).actual.fields
    for (const key of ['equipment','starForce','flames','potential']) {
      assert.equal(row.fields[key].status, expected[key].status, row.file + ':' + key)
      const canonical = value => key === 'flames' ? [...value].sort((a,b)=>a.option.localeCompare(b.option)) : value
      assert.deepEqual(canonical(row.fields[key].value), canonical(expected[key].value), row.file + ':' + key)
    }
  }
  const finished = await evaluate('window.finishBatch(' + JSON.stringify(profileText) + ')')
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
  const report = { fixtureType: 'development', images: 21, exactSupportedEquipment: 21,
    explicitDestinations: ambiguous.map(({file,slot})=>({file,slot})), elapsedMs: result.elapsedMs,
    resources: finished.stats, reviewBytes: result.rows.reduce((n,row)=>n+row.reviewBytes,0),
    duplicateDetected: true, unresolvedDestinationsBlocked: true, atomicImportAndSettingsPreserved: true }
  await writeFile(join(directory, '../benchmark-batch.json'), JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report,null,2))

} finally {
  for (const task of commands.values()) clearTimeout(task.timer)
  socket?.close()
  if (browser && browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
  server?.httpServer.closeAllConnections(); await server?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep), 'Unexpected temporary path.')
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

