// Local UI/API regression. Start the backend on :8000 before running.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { liveBrowser } from './ocr-live-browser.mjs'
import { DESTINY_SECOND_MODES } from '../src/data/starforce.js'

test('Destiny calculator and equipment state persist with caps in both themes', { timeout: 180000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'maple-destiny-'))
  const cleanups = []
  let server
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    server?.httpServer.closeAllConnections(); await server?.close()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  const root = fileURLToPath(new URL('../', import.meta.url))
  server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } })
  await server.listen()
  const browser = await liveBrowser('chrome', temporary, cleanup => cleanups.push(cleanup))
  const { evaluate } = browser
  const base = `http://127.0.0.1:${server.httpServer.address().port}`
  const wait = async expression => {
    for (let i = 0; i < 900; i++) {
      if (await evaluate(expression)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error(`Timeout: ${expression}`)
  }
  const click = async text => {
    const expression = `[...document.querySelectorAll('button')].find(b=>b.getClientRects().length && !b.disabled && b.textContent.trim()===${JSON.stringify(text)})`
    await wait(`!!(${expression})`)
    await evaluate(`(${expression}).click()`)
  }
  const set = async (selector, value) => {
    await wait(`!!document.querySelector(${JSON.stringify(selector)})`)
    await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`)
  }
  await browser.navigate(`${base}/calculators/starforce`)
  await set('select[name=destiny_transcendence]', '1')
  assert.equal(await evaluate('document.querySelector(".starforce-form button[type=submit]").disabled'), true)
  await click('Compare strategies')
  assert.equal(await evaluate('document.querySelector(".strategy-view input[name=start_star]").readOnly'), true)
  assert.equal(await evaluate('document.querySelector(".strategy-submit").disabled'), true)
  await click('Custom estimate')
  await set('select[name=destiny_transcendence]', '2')
  for (const [star, mode] of Object.entries(DESTINY_SECOND_MODES)) {
    assert.equal(await evaluate(`document.querySelector('.starforce-form [aria-label="Enhancement mode from ${star} stars"] [aria-pressed="true"]').textContent`), `Mode ${mode}`)
  }
  await evaluate(`document.querySelector('.starforce-form [aria-label="Enhancement mode from 15 stars"] button').click()`)
  await set('select[name=destiny_transcendence]', '1')
  await set('select[name=destiny_transcendence]', '2')
  assert.equal(await evaluate(`document.querySelector('.starforce-form [aria-label="Enhancement mode from 15 stars"] [aria-pressed="true"]').textContent`), 'Mode 1')
  assert.equal(await evaluate('document.querySelector("input[name=item_level]").value'), '250')
  assert.equal(await evaluate('document.querySelector("input[name=replacement_cost_mesos]").value'), '10000000000')
  assert.equal(await evaluate('document.querySelector("input[name=target_star]").max'), '25')
  await set('.starforce-form input[name=start_star]', '12')
  await click('Calculate expected cost')
  await wait('document.querySelector(".starforce-metrics")?.textContent.includes("Expected total cost") && !document.querySelector(".starforce-result [role=status]") && document.querySelector(".starforce-metrics")?.textContent.includes("Expected booms")')
  await click('Compare strategies')
  await wait('!!document.querySelector(".strategy-submit")')
  await evaluate('document.querySelector(".strategy-submit").click()')
  await wait('!!document.querySelector(".strategy-chart")')
  assert.equal(await evaluate('!!document.querySelector("[role=alert]")'), false)

  await browser.navigate(`${base}/equipment`)
  await click('Equipment setup')
  await wait(`!!document.querySelector('button[aria-label^="Weapon:"]')`)
  await evaluate(`document.querySelector('button[aria-label^="Weapon:"]').click()`)
  await wait('[...document.querySelectorAll(".equipment-catalog-item")].some(e=>e.textContent.includes("Destiny"))')
  await evaluate('[...document.querySelectorAll(".equipment-catalog-item")].find(e=>e.textContent.includes("Destiny")).click()')
  await set('select[aria-label="Destiny Transcendence"]', '2')
  await click('Save equips')
  const saved = () => evaluate("JSON.parse(localStorage.getItem('maplestory-flame-equipment')).equipment.weapon")
  let item = await saved()
  assert.equal(item.destiny_transcendence, 2)
  assert.equal(item.current_star_force, 22)
  assert.equal(item.replacement_cost_mesos, 10e9)
  assert.deepEqual(item.mode_by_star, DESTINY_SECOND_MODES)
  for (const dark of [true, false]) {
    await evaluate(`document.documentElement.classList.toggle('dark',${dark})`)
    await click('Equipment setup')
    await set('select[aria-label="Destiny Transcendence"]', '1')
    await click('Save equips')
    assert.equal((await saved()).current_star_force, 22)
    await click('Equipment setup')
    await set('select[aria-label="Destiny Transcendence"]', '2')
    await click('Save equips')
  }
  await browser.navigate(`${base}/equipment`)
  await click('Stats & upgrades')
  await wait(`!!document.querySelector('button[aria-label^="Weapon:"]')`)
  await evaluate(`document.querySelector('button[aria-label^="Weapon:"]').click()`)
  await set('input[aria-label="Current Star Force"]', '12')
  await wait("JSON.parse(localStorage.getItem('maplestory-flame-equipment')).equipment.weapon.current_star_force===12")
  assert.equal(await evaluate(`document.querySelector('input[aria-label="Maximum Star Force for upgrades"]').max`), '25')
  item = await saved()
  assert.equal(item.destiny_transcendence, 2)
})
