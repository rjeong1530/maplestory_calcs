// Actual dist application, real local backend and real OCR; isolated browser storage.
// Build with VITE_API_BASE_URL=http://127.0.0.1:8001 and allow preview origin :4173.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'
import { importEquipment } from '../src/data/equipmentSave.js'
import { PAGE_PATHS } from '../src/data/routes.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const storedEquipment = text => importEquipment(JSON.stringify({ ...JSON.parse(text), format: 'maplestory-equipment', version: 1, score_weights: undefined })).equipment
const canonicalItem = item => ({ ...item,
  currentPotential: item.currentPotential.map(line => ({ ...line, value: Number(line.value) })),
  currentFlames: [...item.currentFlames].sort((a, b) => a.option.localeCompare(b.option)),
})
test('production pages and real single/batch OCR through draft, Save and JSON export', { timeout: 180000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'maple-production-audit-'))
  let browser, server, socket
  const tasks = new Map()
  t.after(async () => {
    for (const task of tasks.values()) clearTimeout(task.timer)
    socket?.close()
    if (browser && browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
    server?.httpServer.closeAllConnections(); await server?.close()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  server = await preview({ root, logLevel: 'warn', preview: { host: '127.0.0.1', port: 4173, strictPort: true, open: false } })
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
  assert.ok(port, 'Chrome started')
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let sequence = 0
  const errors = [], requests = [], failed = [], responses = []
  socket.onmessage = event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params)
    if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request)
    if (message.method === 'Network.loadingFailed' && !message.params.canceled) failed.push(message.params)
    if (message.method === 'Network.responseReceived') responses.push(message.params.response)
    const task = tasks.get(message.id)
    if (task) {
      tasks.delete(message.id); clearTimeout(task.timer)
      if (message.error) task.reject(message.error)
      else task.resolve(message.result)
    }
  }
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    tasks.set(id, { resolve, reject, timer: setTimeout(() => reject(new Error(`Timeout: ${method}`)), 90000) })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  const wait = async (expression, label) => {
    for (let i = 0; i < 600; i++) { if (await evaluate(expression)) return; await sleep(50) }
    throw new Error(`${label}: ${await evaluate('document.body.innerText.slice(-1800)')}`)
  }
  const click = async text => {
    await wait(`[...document.querySelectorAll('button')].some(b=>b.getClientRects().length && b.textContent.trim()===${JSON.stringify(text)} && !b.disabled)`, text)
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length && b.textContent.trim()===${JSON.stringify(text)}).click()`)
    await sleep(25)
  }
  const upload = async (selector, files) => {
    await wait(`!!document.querySelector(${JSON.stringify(selector)})`, 'file input mounted')
    const { root: document } = await command('DOM.getDocument')
    const { nodeId } = await command('DOM.querySelector', { nodeId: document.nodeId, selector })
    assert.ok(nodeId, selector)
    await command('DOM.setFileInputFiles', { nodeId, files })
  }
  await command('Runtime.enable'); await command('Network.enable')
  for (const path of Object.values(PAGE_PATHS)) {
    await command('Page.navigate', { url: `http://127.0.0.1:4173${path}` })
    await wait('document.readyState === "complete" && !!document.querySelector(".mw-page-transition")', path)
    await command('Page.reload')
    await wait('document.readyState === "complete" && !!document.querySelector(".mw-page-transition")', `${path} refresh`)
  }
  assert.equal(requests.some(request => /ScreenshotImport|\/ocr\/|\/engine-/.test(request.url)), false, 'no eager OCR assets')
  const directory = join(root, 'tests/fixtures/ocr')
  const mapping = JSON.parse(await readFile(join(directory, 'mapping.json'), 'utf8'))
  const originalText = await readFile(join(directory, mapping.export), 'utf8')
  const original = JSON.parse(originalText)
  await command('Page.navigate', { url: 'http://127.0.0.1:4173/equipment' })
  await click('Equipment setup')
  await upload('input[type=file]', [join(directory, mapping.export)])
  await click('Save equips')
  await wait(`JSON.parse(localStorage.getItem('maplestory-flame-equipment'))?.equipment_class === ${JSON.stringify(original.equipment_class)}`, 'legacy JSON saved')
  await click('Equipment setup')
  await command('Page.reload')
  await click('Equipment setup')
  const saved = await evaluate("localStorage.getItem('maplestory-flame-equipment')")
  assert.deepEqual(storedEquipment(saved), importEquipment(originalText).equipment, 'existing exported profile restores')
  // Blank enhancements via the existing JSON-import UI, preserving all other settings.
  const blank = structuredClone(original)
  for (const fixture of mapping.fixtures) {
    Object.assign(blank.equipment[fixture.slot], { current_star_force: 0, current_flames: [], current_potential: [] })
  }
  const importBlank = async () => {
    await evaluate(`(()=>{const dt=new DataTransfer();dt.items.add(new File([${JSON.stringify(JSON.stringify(blank))}],'audit.json',{type:'application/json'}));const input=document.querySelector('input[type=file]');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    await click('Save equips'); await click('Equipment setup')
  }
  await importBlank()
  const baseline = await evaluate("localStorage.getItem('maplestory-flame-equipment')")
  await click('Import Screenshot')
  await upload('[aria-label="Import screenshot"] input[type=file]', [join(directory, 'screenshots/eternalknightshoulder.png')])
  await click('Recognize screenshot'); await click('Review Changes')
  assert.equal(await evaluate('!!document.querySelector(".ocr-change-list details[open]")'), false)
  assert.equal(await evaluate('document.querySelector(".ocr-change-list").textContent.includes("Requires attention")'), false, 'unsupported shoulder flames do not need attention')
  await click('Apply Selected Changes')
  assert.equal(await evaluate("localStorage.getItem('maplestory-flame-equipment')"), baseline)
  await click('Save equips'); await click('Equipment setup')
  const single = storedEquipment(await evaluate("localStorage.getItem('maplestory-flame-equipment')"))
  assert.deepEqual(canonicalItem(single.shoulder), canonicalItem(importEquipment(originalText).equipment.shoulder))
  await importBlank()
  await click('Import Screenshot'); await click('Import multiple screenshots')
  await upload('[aria-label="Batch screenshot import"] input[type=file]', mapping.fixtures.map(fixture => join(directory, 'screenshots', fixture.file)))
  await wait('document.querySelectorAll(".ocr-queue-item").length === 21 && !document.querySelector(".ocr-batch-progress progress")', 'batch finished')
  for (const fixture of mapping.fixtures.filter(row => /^(ring|pendant)-/.test(row.slot))) {
    const reviewSelector = `button[aria-label="Review ${fixture.file}"]`
    await wait(`!!document.querySelector(${JSON.stringify(reviewSelector)}) && !document.querySelector(${JSON.stringify(reviewSelector)}).disabled`, 'batch review available')
    await evaluate(`document.querySelector(${JSON.stringify(reviewSelector)}).click()`)
    await wait('!!document.querySelector(".ocr-review-editor select")', 'destination editor')
    await evaluate(`(()=>{const control=document.querySelector('.ocr-review-editor select');control.value=${JSON.stringify(fixture.slot)};control.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    await click('Done editing')
  }
  await click('Review Changes')
  await wait('document.querySelectorAll(".ocr-change-list details").length === 21', 'summary prepared')
  assert.equal(await evaluate('document.querySelectorAll(".ocr-change-list details").length'), 21)
  const requestCount = requests.filter(request => request.url.includes('/api/item-options')).length
  for (const dark of [false, true]) {
    await evaluate(`document.documentElement.classList.toggle('dark',${dark})`)
    await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
    assert.equal(await evaluate('document.querySelector(".ocr-changes").scrollWidth <= document.querySelector(".ocr-changes").clientWidth + 1'), true)
    await click('Deselect all'); await click('Select all eligible changes')
  }
  await click('Back to Review'); await click('Review Changes')
  await wait('document.querySelectorAll(".ocr-change-list details").length === 21', 'summary restored')
  assert.equal(requests.filter(request => request.url.includes('/api/item-options')).length, requestCount)
  await click('Apply Selected Changes'); await click('Save equips'); await click('Equipment setup')
  // Capture the actual export Blob without downloading a personal profile to disk.
  await evaluate("window.auditExport=null;const original=URL.createObjectURL;URL.createObjectURL=blob=>{if(blob.type==='application/json')blob.text().then(text=>window.auditExport=text);return original(blob)}")
  await click('Export JSON'); await wait('!!window.auditExport', 'JSON export')
  const canonical = text => {
    const value = importEquipment(text)
    value.equipment = Object.fromEntries(Object.entries(value.equipment).map(([slot, item]) => [slot, canonicalItem(item)]))
    return value
  }
  assert.deepEqual(canonical(await evaluate('window.auditExport')), canonical(originalText), 'all 21 results and unrelated settings survive Save/export')
  const persisted = storedEquipment(await evaluate("localStorage.getItem('maplestory-flame-equipment')"))
  assert.deepEqual(Object.fromEntries(Object.entries(persisted).map(([slot, item]) => [slot, canonicalItem(item)])), canonical(originalText).equipment)
  assert.ok(requests.filter(request => request.url.includes('/api/item-options')).every(request => request.method === 'GET' && !request.postData))
  assert.deepEqual(errors, [])
  assert.deepEqual(failed, [])
  assert.deepEqual(responses.filter(response => response.status >= 400), [])
})
