// Local Chrome regression with real backend service outputs; no production requests.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { liveBrowser } from './ocr-live-browser.mjs'

test('Soul Potential modes, dynamic identities, backend previews, retries and themes', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const repo = resolve(root, '..')
  const python = (code, input = '') => JSON.parse(execFileSync(join(repo, '.venv/Scripts/python.exe'), ['-c', code],
    { cwd: repo, input, encoding: 'utf8', windowsHide: true }))
  const catalog = python('import json; from backend.api.main import soul_potential_catalog; print(json.dumps(soul_potential_catalog()))')
  const temporary = await mkdtemp(join(tmpdir(), 'maple-soul-potential-'))
  const cleanups = [], tierRequests = [], rollRequests = []
  let optionsFail = true, tierFailures = 1, delayNextRoll = false
  const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false },
    plugins: [{ name: 'local-soul-potential-api', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next()
        let text = ''
        for await (const chunk of req) text += chunk
        const body = text ? JSON.parse(text) : null
        res.setHeader('Content-Type', 'application/json')
        let result
        if (req.url.startsWith('/api/soul-potential-options')) {
          if (optionsFail) { res.statusCode = 503; result = { detail: 'Temporary options failure' } }
          else result = catalog
        } else if (req.url === '/api/soul-potential-tier-up') {
          tierRequests.push(body)
          if (tierFailures-- > 0) { res.statusCode = 503; result = { detail: 'Temporary calculation failure' } }
          else result = python('import json,sys; from backend.calc.soul_potential import estimate_soul_tier_up; print(json.dumps(estimate_soul_tier_up(**json.load(sys.stdin))))', text)
        } else if (req.url === '/api/soul-potential-roll') {
          rollRequests.push(body)
          result = python('import json,sys; from backend.calc.soul_potential import estimate_soul_potential; print(json.dumps(estimate_soul_potential(**json.load(sys.stdin))))', text)
          if (delayNextRoll) { delayNextRoll = false; await new Promise(resolve => setTimeout(resolve, 600)) }
        } else { res.statusCode = 404; result = { detail: 'Unexpected endpoint' } }
        res.end(JSON.stringify(result))
      })
    } }],
  })
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    server.httpServer?.closeAllConnections(); await server.close()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  await server.listen()
  const browser = await liveBrowser('chrome', temporary, cleanup => cleanups.push(cleanup))
  const { evaluate, command } = browser
  const wait = async expression => {
    for (let i = 0; i < 300; i++) {
      if (await evaluate(expression)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Timeout: ${expression}`)
  }
  const click = async text => {
    const expression = `[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)} && !e.disabled && e.getClientRects().length)`
    await wait(`!!(${expression})`)
    await evaluate(`(${expression}).click()`)
  }
  const set = async (label, value, selector = false) => {
    await evaluate(`(()=>{const e=${selector ? `document.querySelector(${JSON.stringify(label)})` : `document.getElementById([...document.querySelectorAll('label')].find(e=>e.textContent===${JSON.stringify(label)}).htmlFor)`};Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`)
  }
  await browser.navigate(`http://127.0.0.1:${server.httpServer.address().port}/calculators/soul-potential`)
  await wait(`document.body?.textContent.includes('Retry connection')`)
  optionsFail = false
  await click('Retry connection')
  await wait(`!!document.querySelector('.soul-potential-workspace')`)
  await set('Target potential rank', 'epic')
  await set('Current tier-up pity count', '100')
  await evaluate(`document.querySelector('input[role=switch]').click()`)
  await click('Calculate tier-up')
  await click('Retry calculation')
  await wait(`!!document.querySelector('[aria-label="Soul potential results"]')`)
  assert.deepEqual(tierRequests[0], tierRequests[1])
  assert.equal(tierRequests[1].miracle_time, true)
  assert.equal(tierRequests[1].pity_count, 100)
  assert.match(await evaluate(`document.querySelector('[aria-label="Soul potential results"]').textContent`), /Guaranteed maximum cost.*20,000,000/)
  await click('Potential rolling')
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="Soul potential results"]')`), false)
  await set('Exact line 1', 'legendary:ATT_PCT')
  assert.match(await evaluate(`document.querySelector('.soul-potential-preview').textContent`), /Attack \+2%/)
  await set('Amplification level', '4')
  assert.match(await evaluate(`document.getElementById([...document.querySelectorAll('label')].find(e=>e.textContent==='Exact line 1').htmlFor).selectedOptions[0].textContent`), /Attack \+8%.*Prime/)
  await set('Exact line 2', 'unique:BOSS_DAMAGE_PCT')
  await set('.target-row input', '8', true)
  await click('Add stat requirement')
  await set('.target-row:nth-child(2) select', 'BOSS_DAMAGE_PCT', true)
  await set('.target-row:nth-child(2) input', '8', true)
  await click('Calculate Soul Potential')
  await wait(`document.querySelector('.soul-potential-preview h3').textContent==='Example matching result'`)
  assert.deepEqual(rollRequests[0].target.minimum_totals, { ATT_PCT: 8, BOSS_DAMAGE_PCT: 8 })
  assert.equal(rollRequests[0].target.lines[0].option_id, 'legendary:ATT_PCT')
  assert.match(await evaluate(`document.querySelector('[aria-label="Soul potential results"]').textContent`), /Next reroll success probability/)
  assert.match(await evaluate(`document.querySelector('.soul-potential-preview').textContent`), /Non-prime/)
  await set('Line target order', 'unordered')
  await click('Calculate Soul Potential')
  await wait(`!!document.querySelector('[aria-label="Soul potential results"]')`)
  assert.equal(rollRequests[1].target.order, 'unordered')

  // Input edits discard slow, stale responses and preserve the option identity.
  delayNextRoll = true
  await set('Available meso budget', '9000000000')
  await click('Calculate Soul Potential')
  await wait(`!!document.querySelector('.soul-potential-workspace [role=status]')`)
  await set('Amplification level', '3')
  await new Promise(resolve => setTimeout(resolve, 900))
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="Soul potential results"]')`), false)
  assert.match(await evaluate(`document.querySelector('.soul-potential-preview [aria-current=true]').textContent`), /Amplification 3/)
  await set('Amplification level', '4')
  await click('Calculate Soul Potential')
  await wait(`!!document.querySelector('[aria-label="Soul potential results"]')`)
  for (const theme of ['light', 'dark']) {
    await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
    await wait(`document.documentElement.classList.contains('dark') === ${theme === 'dark'}`)
    for (const width of [1280, 390]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 })
      await new Promise(resolve => setTimeout(resolve, 100))
      assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), true)
      const image = await command('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(tmpdir(), `maple-soul-potential-${theme}-${width}.png`), Buffer.from(image.data, 'base64'))
    }
  }
  await set('Rolling potential rank', 'rare')
  assert.equal(await evaluate(`document.getElementById([...document.querySelectorAll('label')].find(e=>e.textContent==='Exact line 1').htmlFor).value`), '')
  // Required current-line fields must not block tier-up while their panel is hidden.
  await evaluate(`[...document.querySelectorAll('input[role=switch]')].at(-1).click()`)
  await click('Tier-up')
  await click('Calculate tier-up')
  await wait(`!!document.querySelector('[aria-label="Soul potential results"]')`)
  assert.equal(tierRequests.length, 3)
})
