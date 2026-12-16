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
  const scenario = evaluate(`(async () => {
    const wait = async (fn, label) => { await new Promise(r=>setTimeout(r,20)); for(let i=0;i<300;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error(label+': '+document.body.innerText.slice(-2200)); };
    const button = text => [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text || b.getAttribute('aria-label')===text);
    const click = text => { const b=button(text);if(!b||b.disabled)throw new Error('Unavailable: '+text);b.click(); };
    const batch = () => document.querySelector('[aria-label="Batch screenshot import"]');
    const baseGloves = JSON.stringify(window.reviewPlanner.equipment.gloves);
    const savedBefore = localStorage.getItem('maplestory-flame-equipment');
    const upload = async (two=false, drop=false, paste=false) => {
      click('Import Screenshot'); await wait(()=>button('Import multiple screenshots'),'single open');
      click('Import multiple screenshots');await wait(batch,'batch open');
      const canvas=document.createElement('canvas');canvas.width=800;canvas.height=700;
      const dt=new DataTransfer();
      for(let i=0;i<(two?2:1);i++){canvas.getContext('2d').fillStyle=i?'red':'white';canvas.getContext('2d').fillRect(0,0,800,700);
        const blob=await new Promise(r=>canvas.toBlob(r));dt.items.add(new File([blob],i?'second.png':'first.png',{type:'image/png'}));}
      canvas.width=canvas.height=0;
      const input=batch().querySelector('input[type=file]');
      if(paste) {
        const area=button('Batch screenshot paste area');area.focus();
        area.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
      }
      else if(drop)input.parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));
      else {input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));}
      await wait(()=>batch().querySelectorAll('.ocr-queue-item').length>0,'admitted');
    };
    const process = async () => { await wait(()=>button('Review first.png')&&!button('Review first.png').disabled,'processed');};
    const consent = async () => {
      for(const phrase of ['I confirm an incomplete','I explicitly accept']){
        const label=[...batch().querySelectorAll('label')].find(l=>l.textContent.includes(phrase));
        if(!label)throw new Error('Missing consent '+phrase); label.querySelector('input').click();await new Promise(r=>setTimeout(r,20));
      }
    };
    await upload(true,false,true);await process();
    if(!batch().querySelector('.ocr-flame-totals')?.textContent.includes('+44 STR'))throw new Error('Combined flame totals missing');
    if(!batch().querySelector('.ocr-flame-totals')?.textContent.includes('recognized lines only'))throw new Error('Partial totals must be labeled');

    click('Review first.png');await wait(()=>button('Done editing'),'review first');
    if([...batch().querySelectorAll('label')].some(label=>label.textContent==='Batch destination slot'))throw new Error('Unique equipment should not ask for a destination');
    if(batch().getBoundingClientRect().right>innerWidth+1)throw new Error('Batch overflows mobile viewport');
    if(!button('Review Changes').disabled)throw new Error('Incomplete/conflicting batch could continue');
    await consent();
    if(batch().textContent.includes('Recognized evidence')||button('Confirm all screenshots'))throw new Error('Technical review or redundant confirmation remains');
    const checkbox=batch().querySelector('.ocr-check input');if(checkbox.getBoundingClientRect().width>24)throw new Error('Checkbox stretched across panel');
    if(localStorage.getItem('maplestory-flame-equipment')!==savedBefore)throw new Error('Persisted before apply');
    click('Review second.png');await wait(()=>batch().textContent.includes('Review second.png'),'second review');await consent();
    if(!button('Review Changes').disabled)throw new Error('Duplicate slots could continue');
    click('Remove second.png');await wait(()=>!button('Review second.png'),'removed conflict');
    click('Review first.png');await wait(()=>button('Done editing'),'review again');
    const star=batch().querySelector('[aria-label="Current Star Force"] input')||batch().querySelector('input[aria-label="Current Star Force"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(star,'21');star.dispatchEvent(new Event('input',{bubbles:true}));
    await wait(()=>!button('Validate batch corrections').disabled,'edit');
    if(!button('Review Changes').disabled)throw new Error('Dirty correction could apply');
    click('Validate batch corrections');await wait(()=>!button('Done editing').disabled,'validated');await consent();
    await wait(()=>!button('Review Changes').disabled,'bulk confirmed');
    click('Review Changes');await wait(()=>button('Apply Selected Changes'),'summary');
    const panel=batch().querySelector('[aria-label="Review Changes"]');
    if(getComputedStyle(panel).backgroundColor==='rgba(0, 0, 0, 0)')throw new Error('Summary has no panel background');
    if(getComputedStyle(panel.querySelector('ol')).listStyleType!=='none')throw new Error('Duplicate workflow numbering');
    if(parseFloat(getComputedStyle(panel.querySelector('ol')).columnGap)<8)throw new Error('Workflow steps run together');
    if (${Boolean(process.env.OCR_UI_SCREENSHOT)}) { window.batchVisualReady=true; await new Promise(resolve=>window.batchVisualResume=resolve); }
if(window.reviewPlanner.setupDirty)throw new Error('Summary mutated draft');if(batch().getBoundingClientRect().right>innerWidth+1)throw new Error('Summary overflow');click('Apply Selected Changes');await wait(()=>!batch()&&window.reviewPlanner.setupDirty,'applied draft');
    if(window.reviewPlanner.equipment.hat.currentStarForce!==17||window.reviewPlanner.setupEquipment.hat.currentStarForce!==21)throw new Error('Atomic draft failed');
    click('Discard changes');await wait(()=>!window.reviewPlanner.setupDirty,'discard');
    await upload(false,true);await process();click('Review first.png');await wait(()=>button('Done editing'),'drop review');await consent();
    await wait(()=>!button('Review Changes').disabled,'confirmed drop');
    click('Review Changes');await wait(()=>button('Apply Selected Changes'),'summary');if(window.reviewPlanner.setupDirty)throw new Error('Summary mutated draft');if(batch().getBoundingClientRect().right>innerWidth+1)throw new Error('Summary overflow');click('Apply Selected Changes');await wait(()=>!batch(),'applied again');click('Save equips');await wait(()=>window.reviewPlanner.saveConfirmed,'saved');
    if(window.reviewPlanner.equipment.hat.currentStarForce!==25)throw new Error('Same-ID stats lost');
    if(JSON.stringify(window.reviewPlanner.equipment.gloves)!==baseGloves)throw new Error('Unrelated gear changed');
    const stable=localStorage.getItem('maplestory-flame-equipment');
    window.reviewLines=window.reviewLines.filter(line=>!line.includes('DEX +999')&&!line.includes('Unsupported'));
    await upload();await process();
    await wait(()=>!button('Review Changes').disabled,'clean batch ready without item approval');
    if(batch().querySelector('.ocr-review-editor'))throw new Error('Clean batch opened an editor');
    click('Review Changes');await wait(()=>button('Apply Selected Changes'),'clean summary');click('Cancel');await wait(()=>!batch(),'clean summary cancelled');
    window.reviewLines=['Arcane Umbra Staff','REQ JOB : Magician','REQ LEV : 200','Equipment Type: Staff','Star Force: 22 Stars'];
    await upload();await process();
    if(batch().querySelector('.ocr-stat-list'))throw new Error('Rejected batch item showed enhancement stats');
    click('Review first.png');await wait(()=>button('Show original screenshot'),'rejected editor');
    if(batch().querySelector('.ocr-field-choice')||batch().querySelector('input[type=checkbox]'))throw new Error('Rejected batch item showed import checkboxes');
    click('Cancel batch import');await wait(()=>!batch(),'rejected batch cancelled');
    window.reviewPending=true;await upload();await wait(()=>batch().querySelector('progress'),'active');
    click('Cancel processing');await wait(()=>button('Resume reading screenshots'),'cancelled');
    click('Cancel batch import');await wait(()=>!batch(),'closed');
    if(localStorage.getItem('maplestory-flame-equipment')!==stable||window.reviewPlanner.setupDirty)throw new Error('Cancel changed equipment');
    await upload();await wait(()=>batch().querySelector('progress'),'pending navigation');
    window.setReviewActive(false);await wait(()=>!batch(),'hidden cleanup');
    return {stars:window.reviewPlanner.equipment.hat.currentStarForce,requests:window.reviewRequests};
  })()`)
  if (process.env.OCR_UI_SCREENSHOT) {
    for (let i=0;i<100&&!await evaluate('window.batchVisualReady');i++) await sleep(50)
    for (const width of [390, 1200]) {
      await command('Emulation.setDeviceMetricsOverride', {width,height:1000,deviceScaleFactor:1,mobile:false})
      await evaluate('document.querySelector(".ocr-batch").scrollIntoView()')
      await sleep(100)
      const shot=await command('Page.captureScreenshot', {format:'png'})
      await writeFile(join(tmpdir(), 'ocr-summary-'+theme+'-'+width+'.png'), Buffer.from(shot.data,'base64'))
    }
    await command('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:false})
    await evaluate('window.batchVisualResume()')
  }
  const result = await scenario
  assert.equal(result.stars,25)
  assert.ok(result.requests.every(request=>request.method==='GET' && request.url.includes('/api/item-options?')))
  assert.deepEqual(errors,[])
})
