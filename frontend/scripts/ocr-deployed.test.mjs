// Opt-in live test. Only fixture profiles in isolated browser storage are changed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importEquipment } from '../src/data/equipmentSave.js'
import { liveBrowser } from './ocr-live-browser.mjs'

const site = process.env.SMOKE_SITE_URL || 'https://maplestory-calculator.onrender.com'
const kind = process.env.OCR_BROWSER || 'firefox'
assert.ok(['firefox', 'chrome', 'edge'].includes(kind))
const directory = fileURLToPath(new URL('../tests/fixtures/ocr/', import.meta.url))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const canonical = item => ({ ...item,
  currentPotential: item.currentPotential.map(line => ({ ...line, value: Number(line.value) })),
  currentFlames: [...item.currentFlames].sort((a, b) => a.option.localeCompare(b.option)),
})
const stored = text => importEquipment(JSON.stringify({ ...JSON.parse(text), format: 'maplestory-equipment', version: 1, score_weights: undefined })).equipment

test(`deployed OCR in ${kind}: reported single images and all 21 batch images`, { timeout: 360000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), `maple-live-${kind}-`))
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  const browser = await liveBrowser(kind, temporary, cleanup => cleanups.push(cleanup))
  const { evaluate } = browser
  t.diagnostic(`${site} — ${kind} ${browser.version}`)
  const wait = async (expression, label) => {
    const deadline = Date.now() + 120000
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return
      await delay(100)
    }
    throw new Error(`${label}: ${await evaluate('document.body.innerText.slice(-2200)')}`)
  }
  const click = async text => {
    const selector = `[...document.querySelectorAll('button')].find(b=>b.getClientRects().length && b.textContent.trim()===${JSON.stringify(text)} && !b.disabled)`
    await wait(`!!(${selector})`, text)
    await evaluate(`(${selector}).click()`)
    await delay(50)
  }
  const upload = async (selector, files) => {
    await wait(`!!document.querySelector(${JSON.stringify(selector)})`, 'file input mounted')
    await browser.upload(selector, files)
  }
  const mapping = JSON.parse(await readFile(join(directory, 'mapping.json'), 'utf8'))
  const originalText = await readFile(join(directory, mapping.export), 'utf8')
  const expected = importEquipment(originalText).equipment
  const blank = JSON.parse(originalText)
  for (const fixture of mapping.fixtures) Object.assign(blank.equipment[fixture.slot], { current_star_force: 0, current_flames: [], current_potential: [] })
  const blankFile = join(temporary, 'blank-fixture.json')
  await writeFile(blankFile, JSON.stringify(blank))
  await browser.navigate(`${site}/equipment`)
  await wait('document.readyState === "complete" && !!document.querySelector(".mw-page-transition")', 'equipment page')
  await evaluate(`(()=>{
    window.auditErrors=[];window.auditRequests=[];
    addEventListener('error',e=>window.auditErrors.push(e.message));
    addEventListener('unhandledrejection',e=>window.auditErrors.push(String(e.reason)));
    const original=fetch.bind(window);
    window.fetch=async (...args)=>{
      const row={url:String(args[0]),method:args[1]?.method||'GET',body:!!args[1]?.body};window.auditRequests.push(row);
      try{const result=await original(...args);row.status=result.status;return result}catch(error){row.error=String(error);throw error}
    };
  })()`)
  await click('Equipment setup')
  const reset = async () => {
    await upload('input[type=file]', [blankFile])
    await click('Save equips'); await click('Equipment setup')
  }
  for (const file of ['cursedspellbook.png', 'destinyaxe.png']) {
    await reset()
    await click('Import Screenshot')
    await upload('[aria-label="Import screenshot"] input[type=file]', [join(directory, 'screenshots', file)])
    await click('Recognize screenshot'); await click('Review Changes')
    assert.equal(await evaluate('document.querySelector(".ocr-change-list").textContent.includes("Requires attention")'), false, file)
    await click('Apply Selected Changes'); await click('Save equips'); await click('Equipment setup')
    const saved = stored(await evaluate("localStorage.getItem('maplestory-flame-equipment')"))
    const { slot } = mapping.fixtures.find(row => row.file === file)
    assert.deepEqual(canonical(saved[slot]), canonical(expected[slot]), `${file}: saved single-image result`)
    t.diagnostic(`${file}: all supported fields exact after Save`)
  }
  await reset()
  await click('Import Screenshot'); await click('Import multiple screenshots')
  await upload('[aria-label="Batch screenshot import"] input[type=file]', mapping.fixtures.map(row => join(directory, 'screenshots', row.file)))
  await wait('document.querySelectorAll(".ocr-queue-item").length === 21 && !document.querySelector(".ocr-batch-progress progress")', 'batch finished')
  for (const fixture of mapping.fixtures.filter(row => /^(ring|pendant)-/.test(row.slot))) {
    const selector = `button[aria-label="Review ${fixture.file}"]`
    await wait(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`, 'destination review')
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
    await wait('!!document.querySelector(".ocr-review-editor select")', 'destination editor')
    await evaluate(`(()=>{const control=document.querySelector('.ocr-review-editor select');control.value=${JSON.stringify(fixture.slot)};control.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    await click('Done editing')
  }
  await click('Review Changes')
  await wait('document.querySelectorAll(".ocr-change-list details").length === 21', 'batch comparison')
  assert.equal(await evaluate('document.querySelector(".ocr-change-list").textContent.includes("Requires attention")'), false, 'no unreadable supported fields')
  await click('Apply Selected Changes'); await click('Save equips'); await click('Equipment setup')
  const saved = stored(await evaluate("localStorage.getItem('maplestory-flame-equipment')"))
  for (const fixture of mapping.fixtures) assert.deepEqual(canonical(saved[fixture.slot]), canonical(expected[fixture.slot]), fixture.file)
  assert.deepEqual(await evaluate('window.auditErrors'), [], 'no runtime errors')
  const requests = await evaluate('window.auditRequests')
  assert.deepEqual(requests.filter(row => row.error || row.status >= 400), [], 'successful OCR and API fetches')
  assert.ok(requests.filter(row => row.url.includes('/api/item-options')).every(row => row.method === 'GET' && !row.body))
  t.diagnostic('21/21 batch items exact after Save; no runtime or fetch errors')
  t.diagnostic(`Loaded OCR assets: ${JSON.stringify(await evaluate("performance.getEntriesByType('resource').map(row=>row.name).filter(url=>/ScreenshotImport|\\/ocr\\//.test(url))"))}`)
})
