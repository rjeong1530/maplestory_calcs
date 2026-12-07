// Explicit developer validation only: original files stay local; report is user-requested.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'tests/fixtures/ocr/screenshots')
const files = (await readdir(directory)).filter(name => /\.(png|jpe?g)$/i.test(name)).sort()
if (!files.length) throw new Error('No local screenshot fixtures found.')
const temporary = await mkdtemp(join(tmpdir(), 'maple-screenshot-ocr-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const reportPath = join(directory, 'OCR_RESULTS.txt')
const report = [
  'MAPLE WORKSHOP — LOCAL SCREENSHOT OCR REPORT',
  `Run: ${new Date().toISOString()}`,
  `Input files: ${files.length}`,
  'Engine: existing browser Tesseract.js 7 English worker, self-hosted assets.',
  'Preprocessing: full image, scale 1, original color; no crops, filters or targeted retries.',
  'One worker reused sequentially; each decoded bitmap/canvas released after use.',
  'Confidence is an OCR indicator, NOT a correctness probability.',
  'Text below is actual engine output, not manually corrected. Compare against the original PNGs.',
  'Layout/identity/stars are diagnostic proposals; flame/potential API validation and profile import are NOT performed.',
  'Class/slot context is supplied from fixture filenames for diagnostics; it is not an OCR result.',
  'No backend, cloud OCR, telemetry or screenshot upload. This report is explicitly saved at the user’s request.',
  '',
]
const slots = { astraforceshield: 'secondary', berserked: 'face', commandingforceearring: 'earring', cursedspellbook: 'pocket',
  destinyaxe: 'weapon', dreamybelt: 'belt', endlessterror: 'ring-1', eternalknighpants: 'bottom', eternalknightarmor: 'top',
  eternalknightcape: 'cape', eternalknightgloves: 'gloves', eternalknighthelm: 'hat', eternalknightshoes: 'shoes',
  eternalknightshoulder: 'shoulder', magiceyepatch: 'eye', mitrasragewarrior: 'emblem', oathofdeath: 'pendant-1',
  sourceofsuffering: 'pendant-1', superiorgolluxring: 'ring-1', totalcontrol: 'heart', whisperofthesource: 'ring-1' }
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
  await command('Page.navigate', { url: `http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/ocr-screenshots.html` })
  for (let i = 0; i < 100 && !await evaluate('!!window.recognizeFile'); i++) await sleep(50)
  const { root: document } = await command('DOM.getDocument')
  const { nodeId } = await command('DOM.querySelector', { nodeId: document.nodeId, selector: '#screenshot' })
  let successes = 0
  for (const name of files) {
    const key = name.replace(/\.[^.]+$/, '').toLowerCase()
    const context = { equipmentClass: key === 'astraforceshield' ? 'Demon Slayer' : 'Hero', slot: slots[key] }
    report.push('='.repeat(80), `FILE: ${name}`, `Diagnostic context: ${JSON.stringify(context)}`)
    try {
      await command('DOM.setFileInputFiles', { nodeId, files: [join(directory, name)] })
      const result = await evaluate(`window.recognizeFile(${JSON.stringify(context)})`)
      report.push(`Dimensions: ${result.dimensions.width} x ${result.dimensions.height}`, `OCR confidence: ${result.confidence}; words: ${result.words}`,
        '--- RAW OCR TEXT ---', result.text.trimEnd(), '--- LAYOUT / IDENTITY / STAR FORCE DIAGNOSTICS ---',
        JSON.stringify({ sections: result.sections, extraction: result.extraction }, null, 2), '')
      successes++
      console.log(`${successes}/${files.length}: ${name} (confidence ${result.confidence})`)
    } catch (error) { report.push(`ERROR: ${error.message}`, ''); console.log(`Failed: ${name}`) }
    await writeFile(reportPath, report.join('\n'), 'utf8')
  }
  await evaluate('window.closeOcr()')
  report.push(`Completed: ${successes}/${files.length} images recognized. Recognition completion is not an accuracy claim.`)
  await writeFile(reportPath, report.join('\n'), 'utf8')
  console.log(`Report: ${reportPath}`)
} finally {
  for (const task of commands.values()) clearTimeout(task.timer)
  socket?.close()
  if (browser && browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
  server?.httpServer.closeAllConnections(); await server?.close()
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep), 'Unexpected temporary path.')
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
