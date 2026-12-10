import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

for (const theme of ['light', 'dark']) test(`batch review uploads, drops, confirms, saves, discards and cancels in ${theme} theme`, { timeout: 120_000 }, async t => {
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
  await evaluate(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`)
  assert.equal(requests.some(url => /ScreenshotImport|recognitionPipeline|\/ocr\//.test(url)), false, 'no eager OCR assets')
  const result = await evaluate(`(async () => {
    const wait = async (fn, label) => { await new Promise(r=>setTimeout(r,20)); for(let i=0;i<300;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error(label+': '+document.body.innerText.slice(-2200)); };
    const button = text => [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
    const click = text => { const b=button(text);if(!b||b.disabled)throw new Error('Unavailable: '+text);b.click(); };
    const batch = () => document.querySelector('[aria-label="Batch screenshot import"]');
    const baseGloves = JSON.stringify(window.reviewPlanner.equipment.gloves);
    const savedBefore = localStorage.getItem('maplestory-flame-equipment');
    const upload = async (two=false, drop=false) => {
      click('Import Screenshot'); await wait(()=>button('Import multiple screenshots'),'single open');
      click('Import multiple screenshots');await wait(batch,'batch open');
      const canvas=document.createElement('canvas');canvas.width=800;canvas.height=700;
      const dt=new DataTransfer();
      for(let i=0;i<(two?2:1);i++){canvas.getContext('2d').fillStyle=i?'red':'white';canvas.getContext('2d').fillRect(0,0,800,700);
        const blob=await new Promise(r=>canvas.toBlob(r));dt.items.add(new File([blob],i?'second.png':'first.png',{type:'image/png'}));}
      canvas.width=canvas.height=0;
      const input=batch().querySelector('input[type=file]');
      if(drop)input.parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));
      else {input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));}
      await wait(()=>button('Process queued screenshots')&&!button('Process queued screenshots').disabled,'admitted');
    };
    const process = async () => {click('Process queued screenshots'); await wait(()=>button('Review first.png')&&!button('Review first.png').disabled,'processed');};
    const consent = async () => {
      for(const phrase of ['I confirm an incomplete','I explicitly accept']){
        const label=[...batch().querySelectorAll('label')].find(l=>l.textContent.includes(phrase));
        if(!label)throw new Error('Missing consent '+phrase); label.querySelector('input').click();await new Promise(r=>setTimeout(r,20));
      }
    };
    await upload(true);await process();click('Review first.png');await wait(()=>button('Confirm this screenshot'),'review first');
    if([...batch().querySelectorAll('label')].some(label=>label.textContent==='Batch destination slot'))throw new Error('Unique equipment should not ask for a destination');
    if(batch().getBoundingClientRect().right>innerWidth+1)throw new Error('Batch overflows mobile viewport');
    click('Confirm this screenshot');await wait(()=>batch().textContent.includes('explicitly confirm incomplete'),'consent enforced');
    await consent();click('Confirm this screenshot');await wait(()=>batch().textContent.includes('Confirmed'),'individual confirmation');
    if(localStorage.getItem('maplestory-flame-equipment')!==savedBefore)throw new Error('Persisted before apply');
    click('Review second.png');await wait(()=>batch().textContent.includes('Review second.png'),'second review');await consent();
    click('Confirm all screenshots');await wait(()=>batch().textContent.includes('Multiple screenshots target'),'slot conflict');
    click('Remove second.png');await wait(()=>!button('Review second.png'),'removed conflict');
    click('Review first.png');await wait(()=>button('Confirm this screenshot'),'review again');
    const star=batch().querySelector('[aria-label="Current Star Force"] input')||batch().querySelector('input[aria-label="Current Star Force"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(star,'21');star.dispatchEvent(new Event('input',{bubbles:true}));
    await wait(()=>!button('Validate batch corrections').disabled,'edit');
    if(!button('Review Changes').disabled)throw new Error('Dirty correction could apply');
    click('Validate batch corrections');await wait(()=>!button('Confirm this screenshot').disabled,'validated');await consent();
    click('Confirm all screenshots');await wait(()=>!button('Review Changes').disabled,'bulk confirmed');
    click('Review Changes');await wait(()=>button('Apply Selected Changes'),'summary');if(window.reviewPlanner.setupDirty)throw new Error('Summary mutated draft');if(batch().getBoundingClientRect().right>innerWidth+1)throw new Error('Summary overflow');click('Apply Selected Changes');await wait(()=>!batch()&&window.reviewPlanner.setupDirty,'applied draft');
    if(window.reviewPlanner.equipment.hat.currentStarForce!==17||window.reviewPlanner.setupEquipment.hat.currentStarForce!==21)throw new Error('Atomic draft failed');
    click('Discard changes');await wait(()=>!window.reviewPlanner.setupDirty,'discard');
    await upload(false,true);await process();click('Review first.png');await wait(()=>button('Confirm this screenshot'),'drop review');await consent();
    click('Confirm all screenshots');await wait(()=>!button('Review Changes').disabled,'confirmed drop');
    click('Review Changes');await wait(()=>button('Apply Selected Changes'),'summary');if(window.reviewPlanner.setupDirty)throw new Error('Summary mutated draft');if(batch().getBoundingClientRect().right>innerWidth+1)throw new Error('Summary overflow');click('Apply Selected Changes');await wait(()=>!batch(),'applied again');click('Save equips');await wait(()=>window.reviewPlanner.saveConfirmed,'saved');
    if(window.reviewPlanner.equipment.hat.currentStarForce!==25)throw new Error('Same-ID stats lost');
    if(JSON.stringify(window.reviewPlanner.equipment.gloves)!==baseGloves)throw new Error('Unrelated gear changed');
    const stable=localStorage.getItem('maplestory-flame-equipment');
    await upload();window.reviewPending=true;click('Process queued screenshots');await wait(()=>batch().querySelector('progress'),'active');
    click('Cancel processing');await wait(()=>!button('Process queued screenshots').disabled,'cancelled');
    click('Cancel batch import');await wait(()=>!batch(),'closed');
    if(localStorage.getItem('maplestory-flame-equipment')!==stable||window.reviewPlanner.setupDirty)throw new Error('Cancel changed equipment');
    await upload();click('Process queued screenshots');await wait(()=>batch().querySelector('progress'),'pending navigation');
    window.setReviewActive(false);await wait(()=>!batch(),'hidden cleanup');
    return {stars:window.reviewPlanner.equipment.hat.currentStarForce,requests:window.reviewRequests};
  })()`)
  assert.equal(result.stars,25)
  assert.ok(result.requests.every(request=>request.method==='GET' && request.url.includes('/api/item-options?')))
  assert.deepEqual(errors,[])
})
