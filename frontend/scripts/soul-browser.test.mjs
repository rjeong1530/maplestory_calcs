// Isolated local browser regression. Mock reporting never writes to MongoDB.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { liveBrowser } from './ocr-live-browser.mjs'

test('Soul calculator and opt-in history retries, chart, mobile and themes', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const repo = resolve(root, '..')
  const fixture = JSON.parse(execFileSync(join(repo, '.venv/Scripts/python.exe'), ['-c', `
import json
from backend.api.soul_community import amplification_rules, summarize_statistics
from backend.calc.soul_amplification import SoulAmplificationEngine
rules = amplification_rules()
print(json.dumps({'rules':rules, 'estimate':SoulAmplificationEngine(0,1,region='KMS',failed_attempts=25).estimate(budget=10000000000,include_budget_distribution=True), 'stats':summarize_statistics({},rules)}))
`], { cwd: repo, encoding: 'utf8', windowsHide: true }))
  const temporary = await mkdtemp(join(tmpdir(), 'maple-soul-browser-'))
  const cleanups = [], reports = [], calculations = [], ids = new Set()
  let lostResponse = true, socket
  const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false },
    plugins: [{ name: 'soul-local-api', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next()
        let text = ''
        for await (const chunk of req) text += chunk
        const body = text ? JSON.parse(text) : null
        res.setHeader('Content-Type', 'application/json')
        let result
        if (req.url === '/api/soul-amplification-rules') result = fixture.rules
        else if (req.url === '/api/soul-amplification-estimate') { calculations.push(body); result = fixture.estimate }
        else if (req.url === '/api/soul-amplification-community') result = fixture.stats
        else if (req.url === '/api/soul-amplification-attempts') {
          reports.push(body); ids.add(body.request_id)
          if (lostResponse) { lostResponse = false; res.statusCode = 503; result = { detail: 'Simulated lost response after save' } }
          else result = { status: 'saved', request_id: body.request_id, completed: body.success }
        } else { res.statusCode = 404; result = { detail: 'Unexpected endpoint' } }
        res.end(JSON.stringify(result))
      })
    } }],
  })
  t.after(async () => {
    socket?.close()
    for (const cleanup of cleanups.reverse()) await cleanup()
    server.httpServer?.closeAllConnections(); await server.close()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  await server.listen()
  const browser = await liveBrowser('chrome', temporary, cleanup => cleanups.push(cleanup))
  const { evaluate } = browser
  const wait = async expression => {
    for (let i = 0; i < 200; i++) {
      if (await evaluate(expression)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Timeout: ${expression}`)
  }
  const click = async text => {
    const selector = `[...document.querySelectorAll('button')].find(e => e.textContent.trim()===${JSON.stringify(text)} && !e.disabled)`
    await wait(`!!(${selector})`)
    await evaluate(`(${selector}).click()`)
  }
  const set = async (label, value) => {
    await evaluate(`(()=>{const label=[...document.querySelectorAll('label')].find(e=>e.textContent===${JSON.stringify(label)});const e=document.getElementById(label.htmlFor);Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`)
  }
  const url = `http://127.0.0.1:${server.httpServer.address().port}/calculators/soul-amplification`
  await browser.navigate(url)
  await wait(`!!document.querySelector('.soul-calculator form')`)
  assert.equal(await evaluate(`localStorage.getItem('maple-workshop-soul-contributor-v1')`), null)
  assert.equal(reports.length, 0)
  await set('Current failed attempt count', 25)
  await wait(`document.querySelector('.soul-pity').textContent.includes('Guaranteed by pity')`)
  await click('Calculate amplification')
  await wait(`!!document.querySelector('[aria-label="Soul amplification results"]')`)
  assert.equal(calculations[0].failed_attempts, 25)
  assert.equal(reports.length, 0)
  await evaluate(`document.querySelector('.sf-chart-hit-area').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))`)
  await wait(`document.querySelector('.sf-chart-hit-area').getAttribute('aria-valuetext').includes('100.000%')`)
  await evaluate(`document.querySelector('.soul-community input[type=checkbox]').click()`)
  await set('Failures before this actual attempt', 25)
  assert.equal(await evaluate(`document.querySelector('.soul-community option[value=failure]').disabled`), true)
  await set('Failures before this actual attempt', 0)
  await set('Actual outcome', 'failure')
  await click('Record actual attempt')
  await wait(`!!document.querySelector('.soul-community [role=alert]')`)
  assert.equal(ids.size, 1)
  const original = reports[0]
  await browser.navigate(url)
  await wait(`!!document.querySelector('.soul-calculator form')`)
  await evaluate(`document.querySelector('.soul-community input[type=checkbox]').click()`)
  await click('Retry same report')
  await wait(`document.querySelector('.soul-community [role=status]')?.textContent.includes('Failure recorded')`)
  assert.deepEqual(reports[1], original)
  assert.equal(ids.size, 1)
  await set('Actual outcome', 'success')
  await click('Record actual attempt')
  await wait(`document.querySelector('.soul-community [role=status]')?.textContent.includes('Success recorded')`)
  assert.equal(reports[2].run_id, original.run_id)
  assert.equal(reports[2].failed_attempts, 1)
  assert.equal(ids.size, 2)
  await click('View community statistics')
  await wait(`document.querySelector('.soul-community').textContent.includes('unique anonymous browser contributors')`)
  await set('Current failed attempt count', 25)
  await click('Calculate amplification')
  await wait(`!!document.querySelector('[aria-label="Soul amplification results"]')`)

  // Independent CDP transport for viewport/theme checks and review screenshots.
  const port = (await readFile(join(temporary, 'profile/DevToolsActivePort'), 'utf8')).split('\n')[0]
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl)
  await new Promise(resolve => { socket.onopen = resolve })
  let sequence = 0
  const pending = new Map()
  socket.onmessage = event => { const value = JSON.parse(event.data); const task = pending.get(value.id); if (task) { pending.delete(value.id); if (value.error) task.reject(value.error); else task.resolve(value.result) } }
  const command = (method, params) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })) })
  for (const theme of ['light', 'dark']) {
    await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
    await wait(`document.documentElement.classList.contains('dark') === ${theme === 'dark'}`)
    for (const width of [1280, 390]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 })
      await new Promise(resolve => setTimeout(resolve, 100))
      assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), true)
    }
    await command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false })
    const image = await command('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(tmpdir(), `maple-soul-${theme}.png`), Buffer.from(image.data, 'base64'))
    await evaluate(`document.querySelector('.sf-chart').scrollIntoView({block:'center'})`)
    assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('.sf-chart text')).fill`), 'rgb(0, 0, 0)')
    const chart = await command('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(tmpdir(), `maple-soul-chart-${theme}.png`), Buffer.from(chart.data, 'base64'))
    await evaluate('window.scrollTo(0,0)')
  }
  assert.equal(reports.length, 3)
})
