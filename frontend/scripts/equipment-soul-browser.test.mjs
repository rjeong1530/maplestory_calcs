// Isolated local browser: real equipment persistence and real backend planner.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { liveBrowser } from './ocr-live-browser.mjs'
import { equipmentChoices } from '../src/data/flameEquipment.js'

test('equipment Soul setup, saved edits, scaling, backend recommendations and themes', { timeout: 120000 }, async t => {
  const root = fileURLToPath(new URL('../', import.meta.url)), repo = resolve(root, '..')
  const temporary = await mkdtemp(join(tmpdir(), 'maple-equipment-soul-'))
  const cleanups = [], requests = []
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 },
    plugins: [{ name: 'equipment-soul-local-api', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next()
        let body = ''
        for await (const chunk of req) body += chunk
        let result = { potential: { available: false, values_by_line: [[], [], []] }, flame_values: [], flame_stages: [], flame_tier_ranges: {} }
        if (req.url === '/api/equipment-upgrade-plan') {
          requests.push(JSON.parse(body))
          result = JSON.parse(execFileSync(join(repo, '.venv/Scripts/python.exe'), ['-c',
            'import json,sys; from backend.api.main import EquipmentUpgradePlanRequest; from backend.calc.equipment_upgrade import equipment_upgrade_plan; print(json.dumps(equipment_upgrade_plan(EquipmentUpgradePlanRequest(**json.load(sys.stdin)).model_dump())))'],
          { cwd: repo, input: body, encoding: 'utf8', windowsHide: true }))
        }
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result))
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
  const url = `http://127.0.0.1:${server.httpServer.address().port}/equipment`
  const wait = async expression => {
    for (let n = 0; n < 150; n++) {
      if (await evaluate(expression)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Timeout: ${expression}`)
  }
  const click = async text => {
    const selector = `[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)} && !e.disabled && e.getClientRects().length)`
    await wait(`!!(${selector})`); await evaluate(`(${selector}).click()`)
  }
  const field = label => `[...document.querySelectorAll('label')].find(e=>(e.querySelector('.sr-only')?.textContent.trim() ?? [...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join('').trim())===${JSON.stringify(label)} && e.getClientRects().length)?.querySelector('select,input')`
  const set = async (label, value) => {
    await wait(`!!(${field(label)})`)
    await evaluate(`(()=>{const e=${field(label)};Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`)
  }
  const saved = `JSON.parse(localStorage.getItem('maplestory-flame-equipment')).equipment.weapon`
  const item = equipmentChoices('weapon', 'Hero').find(item => item.name.startsWith('Destiny '))
  await browser.navigate(url)
  await wait(`!!document.querySelector('#root')`)
  await evaluate(`localStorage.setItem('maplestory-flame-equipment',${JSON.stringify(JSON.stringify({
    equipment_class: 'Hero', equipment: { weapon: { id: item.id, current_star_force: 22,
      current_potential: [{ effect: 'ATT_PCT', value: 13 }] } }, upgrade_settings: { categories: ['soul'] },
  }))})`)
  await browser.navigate(url + '?restored=1')
  await wait(`!!document.querySelector('button[aria-label^="Weapon: Destiny"]')`)
  await evaluate(`document.querySelector('button[aria-label^="Weapon: Destiny"]').click()`)
  await wait(`!!document.querySelector('[aria-label="Equipment Soul configuration"]')`)
  assert.equal(await evaluate(`${saved}.soul ?? null`), null)
  await evaluate(`document.querySelector('[aria-label="Equipment Soul configuration"] input[type=checkbox]').click()`)
  await set('Amplification level', 1)
  await evaluate(`document.querySelector('[aria-label="Equipment Soul configuration"] summary').click()`)
  await set('Original Soul bonus', 'ATT_PCT')
  // Real keyboard deletion must leave a blank draft, not immediately restore 0.
  for (const label of ['Failed amplification attempts', 'Tier-up pity count',
    ...[1, 2, 3, 4].map(level => `Level ${level} Ether price (mesos)`), 'Original bonus value']) {
    await evaluate(`(${field(label)}).focus()`)
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    assert.equal(await evaluate(`(${field(label)}).value`), '', `${label} can be cleared`)
    await command('Input.insertText', { text: '7' })
    assert.equal(await evaluate(`(${field(label)}).value`), '7')
    await set(label, '')
    await evaluate(`(${field(label)}).blur()`)
    assert.equal(await evaluate(`(${field(label)}).value`), '0', `${label} defaults to zero on blur`)
  }
  await set('Original bonus value', '0.5')
  await evaluate(`(${field('Original bonus value')}).focus(); (${field('Original bonus value')}).blur()`)
  assert.equal(await evaluate(`(${field('Original bonus value')}).value`), '0.5')
  await set('Soul Potential rank', 'legendary')
  await set('Soul line 1', 'legendary:ATT_PCT')
  assert.equal(await evaluate(`${saved}.soul ?? null`), null)
  await set('Soul line 2', 'unique:ATT_PCT')
  await set('Soul line 3', 'unique:ALL_STATS_PCT')
  const firstText = await evaluate(`(${field('Soul line 1')}).selectedOptions[0].textContent`)
  await set('Amplification level', 3)
  assert.notEqual(await evaluate(`(${field('Soul line 1')}).selectedOptions[0].textContent`), firstText)
  await set('Destiny Transcendence', 2)
  await click('Save equips')
  await wait(`${saved}.soul?.amplification === 3 && ${saved}.destiny_transcendence === 2`)
  assert.equal(await evaluate(`${saved}.current_potential[0].value`), 13)
  assert.equal(await evaluate(`${saved}.soul.lines[1].source_rank`), 'unique')
  await browser.navigate(url + '?restored=2')
  await wait(`!!document.querySelector('button[aria-label^="Weapon: Destiny"]')`)
  await evaluate(`document.querySelector('button[aria-label^="Weapon: Destiny"]').click()`)
  await wait(`(${field('Amplification level')})?.value === '3'`)
  await click('Stats & upgrades')
  await wait(`!!document.querySelector('#equipment-stats-view [aria-label="Equipment Soul configuration"]')`)
  await click('Calculate upgrade order')
  await wait(`!!document.querySelector('.upgrade-table tbody tr')`)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].equipment[0].soul.lines[0].option_id, 'legendary:ATT_PCT')
  await click('Soul (KMS)')
  await wait(`document.querySelector('.upgrade-table caption')?.textContent.includes('Soul')`)
  await click('Overall')
  await wait(`!!document.querySelector('.overall-upgrade-table')`)
  assert.equal(await evaluate(`document.querySelector('.overall-upgrade-table').textContent.includes('NaN')`), false)
  for (const theme of ['light', 'dark']) {
    await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
    for (const width of [1280, 390]) {
      await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 })
      await new Promise(resolve => setTimeout(resolve, 100))
      assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), true)
    }
  }
})
