import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('screenshot review corrects, confirms, discards and saves same-ID stats without changing unrelated gear', { timeout: 120_000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'maple-review-'))
  let browser, server, socket
  t.after(async () => {
    socket?.close()
    if (browser && browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
    server?.httpServer.closeAllConnections(); await server?.close()
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  const dist = join(temporary, 'dist')
  await build({ root, configFile: join(root, 'vite.config.js'), logLevel: 'warn',
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    plugins: [{ name: 'synthetic-review-ocr', transform(_code, id) {
      if (id.replaceAll('\\', '/').endsWith('/src/ocr/session.js')) return `export {createOcrSession} from ${JSON.stringify(join(root, 'scripts/fixtures/review-ocr.js'))}`
    } }],
    build: { outDir: dist, emptyOutDir: true, rollupOptions: { input: join(root, 'scripts/fixtures/ocr-review.html') } },
  })
  server = await preview({ root, configFile: join(root, 'vite.config.js'), logLevel: 'warn', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0, open: false } })
  const profile = join(temporary, 'profile')
  browser = spawn(process.env.CHROME_BINARY || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome'),
    ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
    { windowsHide: true, stdio: 'ignore' })
  let launchError, port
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
  let id = 0
  const pending = new Map(), errors = [], requests = []
  socket.onmessage = event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails)
    if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url)
    const task = pending.get(message.id)
    if (task) { pending.delete(message.id); clearTimeout(task.timer); if (message.error) task.reject(message.error); else task.resolve(message.result) }
  }
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id
    pending.set(key, { resolve, reject, timer: setTimeout(() => reject(new Error(`Timed out: ${method}`)), 45_000) })
    socket.send(JSON.stringify({ id: key, method, params }))
  })
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  await command('Runtime.enable'); await command('Network.enable')
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
  await command('Page.navigate', { url: `http://127.0.0.1:${server.httpServer.address().port}/scripts/fixtures/ocr-review.html` })
  for (let i = 0; i < 100 && !await evaluate('!!window.reviewPlanner'); i++) await sleep(50)
  assert.equal(requests.some(url => /ScreenshotImport|recognitionPipeline|\/ocr\//.test(url)), false, 'no eager OCR assets')
  const scenario = evaluate(`(async () => {
    const wait = async (fn, label) => { await new Promise(r=>setTimeout(r,20)); for (let i=0;i<300;i++) { if(fn()) return; await new Promise(r=>setTimeout(r,10)); } throw new Error(label + ': ' + document.body.innerText.slice(-2500)); };
    const button = text => [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
    const click = text => { const b=button(text); if(!b || b.disabled) throw new Error('Unavailable: '+text); b.click(); };
    const review = () => document.querySelector('[aria-label="Import screenshot"]');
    const baseline = JSON.stringify(window.reviewPlanner.equipment.gloves);
    const originalPotential = JSON.stringify(window.reviewPlanner.equipment.hat.currentPotential);
    const load = async (pending=false) => {
      click('Import Screenshot'); await wait(review,'review open');
      const canvas=document.createElement('canvas'); canvas.width=800; canvas.height=700;
      const blob=await new Promise(r=>canvas.toBlob(r)); canvas.width=canvas.height=0;
      const dt=new DataTransfer(); dt.items.add(new File([blob],'synthetic.png',{type:'image/png'}));
      const input=review().querySelector('input[type=file]'); input.files=dt.files; input.dispatchEvent(new Event('change',{bubbles:true}));
      await wait(()=>button('Recognize screenshot') && !button('Recognize screenshot').disabled,'image loaded');
      window.reviewPending=pending; click('Recognize screenshot');
      if(pending) { await wait(()=>review().querySelector('progress'),'pending recognition'); return; }
      await wait(()=>button('Review Changes'),'recognized');
      if(review().textContent.includes('OCR indicator'))throw new Error('Internal confidence score exposed');
      if(!review().querySelector('[aria-current=step]')?.textContent.includes('Review recognition'))throw new Error('Missing active review step');
    };
    const consent = async () => { const label=[...review().querySelectorAll('label')].find(l=>l.textContent.includes('explicitly accept')); label.querySelector('input').click(); await new Promise(r=>setTimeout(r,0)); };
    const applyReviewed = async () => {
      const before=window.reviewPlanner.exportEquipmentJson();
      const calls=window.reviewRecognitions, requests=window.reviewRequests.length;
      click('Review Changes'); await wait(()=>button('Apply Selected Changes'),'summary');
      const changes = review().querySelector('[aria-label="Review Changes"]');
      if(changes.querySelector('details[open]'))throw new Error('Change details opened automatically');
      changes.querySelector('summary').click();
      await wait(()=>changes.querySelector('details[open]'),'details expanded');
      const totalsRow=[...changes.querySelectorAll('tr')].find(row=>row.textContent.includes('Combined flame stats'));
      if(!totalsRow || !totalsRow.lastElementChild.textContent.includes('STR'))throw new Error('Combined flame stats missing');
      if(document.activeElement.textContent!=='Review Changes')throw new Error('Summary heading lacks focus: '+document.activeElement.outerHTML.slice(0,350));
      if(review().getBoundingClientRect().right>innerWidth+1)throw new Error('Summary overflow');
      if(window.reviewPlanner.exportEquipmentJson()!==before)throw new Error('Summary mutated draft');
      click('Deselect all'); await wait(()=>button('Apply Selected Changes').disabled,'deselected');
      click('Select all eligible changes'); await wait(()=>!button('Apply Selected Changes').disabled,'selected');
      click('Back to Review'); await wait(()=>!button('Apply Selected Changes'),'back');
      if(document.activeElement.textContent!=='Import screenshot')throw new Error('Back failed to restore focus');
      click('Review Changes'); await wait(()=>button('Apply Selected Changes'),'summary again');
      if(window.reviewRecognitions!==calls||window.reviewRequests.length!==requests)throw new Error('Summary repeated OCR or API requests');
      const changed=JSON.parse(before); changed.equipment.gloves.current_star_force=1;
      window.reviewPlanner.importEquipmentJson(JSON.stringify(changed));
      await wait(()=>button('Refresh changes'),'stale summary');
      if(!button('Apply Selected Changes').disabled)throw new Error('Stale summary could apply');
      click('Refresh changes'); await wait(()=>!button('Refresh changes'),'refreshed');
      window.reviewPlanner.importEquipmentJson(before);
      await wait(()=>button('Refresh changes'),'restored draft stale');
      click('Refresh changes'); await wait(()=>!button('Refresh changes'),'restored comparison');
      const apply=button('Apply Selected Changes'), applications=window.reviewApplications??0;
      apply.click();apply.click();
      await wait(()=>!review(),'applied once');
      if(window.reviewApplications!==applications+1)throw new Error('Repeated click applied twice');
    };
    await load();
    if([...review().querySelectorAll('label')].some(label=>label.textContent==='Destination slot')) throw new Error('Unique equipment should not ask for a destination');
    if(review().getBoundingClientRect().right>innerWidth+1) throw new Error('Review overflows mobile viewport');
    const light=getComputedStyle(review().querySelector('button')).color;
    document.documentElement.classList.add('dark');
    await new Promise(r=>setTimeout(r,200));
    if(getComputedStyle(review().querySelector('button')).color===light) throw new Error('Theme tokens did not change');
    if(review().textContent.includes('Recognized evidence'))throw new Error('Raw OCR diagnostics exposed');
    if(review().querySelector('.ocr-recognized-stat input').getBoundingClientRect().width>24)throw new Error('Import checkbox stretched');
    if (${Boolean(process.env.OCR_SINGLE_SCREENSHOT)}) { window.singleVisual='supported';await new Promise(resolve=>window.singleResume=resolve); }
    if(!button('Review Changes').disabled) throw new Error('Partial flames need consent');
    if(review().querySelectorAll('.current-stat-row').length!==3) throw new Error('Potential positions lost');
    const star=review().querySelector('[aria-label="Current Star Force"] input') || review().querySelector('input[aria-label="Current Star Force"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(star,'21'); star.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,0)); click('Validate corrections');
    await wait(()=>!button('Validate corrections').disabled,'corrected'); await consent(); await applyReviewed();
    await wait(()=>!review() && window.reviewPlanner.setupDirty && window.reviewPlanner.setupEquipment.hat.currentStarForce===21,'confirmed');
    if(window.reviewPlanner.equipment.hat.currentStarForce!==17 || window.reviewPlanner.setupEquipment.hat.currentStarForce!==21) throw new Error('Saved during review: '+window.reviewPlanner.equipment.hat.currentStarForce+'/'+window.reviewPlanner.setupEquipment.hat.currentStarForce);
    if(JSON.stringify(window.reviewPlanner.setupEquipment.hat.currentPotential)!==originalPotential) throw new Error('Invalid potential changed');
    click('Discard changes'); await wait(()=>!window.reviewPlanner.setupDirty,'discarded');
    if(window.reviewPlanner.equipment.hat.currentStarForce!==17) throw new Error('Discard changed saved stats');
    await load(); await consent(); await applyReviewed(); await wait(()=>!review(),'confirmed again');
    click('Save equips'); await wait(()=>window.reviewPlanner.saveConfirmed,'saved');
    const saved=JSON.parse(localStorage.getItem('maplestory-flame-equipment'));
    if(saved.equipment.hat.current_star_force!==25) throw new Error('Same-ID stats lost on save');
    if(saved.equipment.hat.max_star_force!==22 || saved.equipment.hat.mode_by_star['17']!==2) throw new Error('Settings overwritten');
    if(JSON.stringify(window.reviewPlanner.equipment.gloves)!==baseline) throw new Error('Unrelated equipment changed');
    await load(); await consent(); click('Review Changes'); await wait(()=>button('Apply Selected Changes'),'cancel summary'); click('Cancel'); await wait(()=>!review(),'cancelled');
    if(window.reviewPlanner.setupDirty) throw new Error('Cancel created a draft');
    await load();
    const choose = async (label,value) => { const input=review().querySelector('select').parentNode; const control=[...review().querySelectorAll('select')].find(s=>s.parentNode.textContent.includes(label));
      if(!control) throw new Error('Missing control '+label); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(control,value); control.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r=>setTimeout(r,20)); };
    await choose('Potential effect for line 2','STR_PCT'); await choose('Potential value for line 2','13');
    click('Validate corrections'); await wait(()=>!button('Validate corrections').disabled,'potential correction'); await consent(); await applyReviewed();
    await wait(()=>!review() && window.reviewPlanner.setupDirty,'potential confirmed'); click('Save equips'); await wait(()=>window.reviewPlanner.saveConfirmed,'potential saved');
    const lines=window.reviewPlanner.equipment.hat.currentPotential;
    if(lines.length!==3 || lines[0].effect!==lines[1].effect || lines[2].value!==-2) throw new Error('Corrected duplicate/sign/position lost');
    await load();
    const ringOption = [...review().querySelectorAll('option')].find(option=>option.textContent==='Superior Gollux Ring');
    if(!ringOption)throw new Error('Manual identity choices must include other equipment types');
    await choose('Matched equipment (manual selection)',ringOption.value);
    await wait(()=>[...review().querySelectorAll('label')].some(label=>label.textContent==='Destination slot'),'ambiguous ring destination');
    const destination = [...review().querySelectorAll('select')].find(select=>select.parentNode.textContent.includes('Destination slot'));
    if(JSON.stringify([...destination.options].map(option=>option.value))!==JSON.stringify(['','ring-1','ring-2','ring-3']))throw new Error('Ring must offer only eligible ring positions');
    if(!button('Review Changes').disabled)throw new Error('Ring needs explicit position');
    await choose('Destination slot','ring-2');
    await wait(()=>!destination.disabled,'ring revalidation');
    if(destination.value!=='ring-2')throw new Error('Ring destination was not retained');
      if(button('Review Changes').disabled)throw new Error('Unsupported ring flames retained partial-flame consent');
      if([...review().querySelectorAll('label')].some(label=>label.textContent.includes('explicitly accept')))throw new Error('Unsupported ring flames still require consent');
    click('Cancel screenshot import');await wait(()=>!review(),'ring cancelled');
    const originalLines=window.reviewLines;
    window.reviewLines=['Arcane Umbra Staff','(Legendary Item)','REQ JOB : Magician','REQ LEV : 200','Equipment Type: Staff','Star Force: 22 Stars','Bonus Stats','INT +44 (Tier 4)','Potential: Legendary','INT +13%'];
    const requestsBefore=window.reviewRequests.length;
    await load();
    if(!review().textContent.includes('Equipment not supported'))throw new Error('Missing equipment rejection');
    if(review().querySelector('.ocr-recognized-stats')||review().querySelector('.current-stat-row')||review().querySelector('input[type=checkbox]'))throw new Error('Unsupported equipment displayed enhancement controls');
    if(window.reviewRequests.length!==requestsBefore)throw new Error('Unsupported equipment requested options');
    if (${Boolean(process.env.OCR_SINGLE_SCREENSHOT)}) { window.singleVisual='unsupported';await new Promise(resolve=>window.singleResume=resolve); }
    click('Cancel screenshot import');await wait(()=>!review(),'unsupported cancelled');window.reviewLines=originalLines;
    await load(true); window.setReviewActive(false); await wait(()=>!review(),'hidden cleanup during recognition'); window.setReviewActive(true);
    return {stars:saved.equipment.hat.current_star_force, requests:window.reviewRequests, recognitions:window.reviewRecognitions};
  })()`)
  if (process.env.OCR_SINGLE_SCREENSHOT) {
    for (const state of ['supported','unsupported']) {
      for(let i=0;i<100&&await evaluate('window.singleVisual')!==state;i++)await sleep(50)
      for (const width of [390,1200]) {
        await command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
        await evaluate('document.querySelector(".ocr-equipment-result").scrollIntoView()')
        await sleep(100)
        const shot=await command('Page.captureScreenshot',{format:'png'})
        await writeFile(join(tmpdir(),'ocr-single-'+state+'-'+width+'.png'),Buffer.from(shot.data,'base64'))
      }
      await command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false})
      await evaluate('window.singleResume()')
    }
  }
  const result = await scenario
  assert.equal(result.stars, 25)
  assert.equal(result.recognitions, 7)
  assert.ok(result.requests.every(request => request.method === 'GET' && request.url.includes('/api/item-options?')))
  assert.equal(result.requests.length, 6, 'options reused within each review; changing hat to ring loads its own canonical options')
  assert.deepEqual(errors, [])
})
