// Isolated Chrome profile; real packaged worker/WASM/data, no backend or image fixture uploads.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer, preview } from 'vite'
import { OCR_ASSET_DIRECTORY } from '../src/ocr/assets.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('development serves pinned OCR assets locally under the configured base', async t => {
  const server = await createServer({
    root, configFile: join(root, 'vite.config.js'), base: '/ocr-dev/', logLevel: 'warn',
    server: { host: '127.0.0.1', port: 0, open: false },
  })
  t.after(() => server.close())
  await server.listen()
  const prefix = `http://127.0.0.1:${server.httpServer.address().port}/ocr-dev/${OCR_ASSET_DIRECTORY}`
  for (const file of ['worker.min.js', 'core/tesseract-core-lstm.wasm', 'lang/eng.traineddata.gz']) {
    const response = await fetch(`${prefix}/${file}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /immutable/)
    assert.ok((await response.arrayBuffer()).byteLength > 1000)
  }
  assert.equal((await fetch(`${prefix}/missing.js`)).status, 404)
})

test('production OCR assets, real recognition, lazy StrictMode lifecycle and nested base', { timeout: 120_000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'maple-ocr-'))
  let browser, server, socket
  t.after(async () => {
    socket?.close()
    if (browser && browser.exitCode === null) {
      const stopped = new Promise(resolve => browser.once('exit', resolve))
      browser.kill()
      await stopped
    }
    server?.httpServer.closeAllConnections()
    await server?.close()
    // Only remove the exact test-owned mkdtemp directory under the OS temp root.
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')))
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  const dist = join(temporary, 'dist')
  await build({
    root, configFile: join(root, 'vite.config.js'), base: '/ocr-check/', logLevel: 'warn',
    // Exercise StrictMode effect replay in the bundled fixture (production React omits it).
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    build: { outDir: dist, emptyOutDir: true, rollupOptions: { input: join(root, 'scripts/fixtures/ocr-probe.html') } },
  })
  server = await preview({
    root, configFile: join(root, 'vite.config.js'), base: '/ocr-check/', logLevel: 'warn',
    build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0, open: false,
      headers: { 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'" } },
  })
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  const assets = `${origin}/ocr-check/${OCR_ASSET_DIRECTORY}`
  for (const file of ['worker.min.js.LICENSE.txt', 'THIRD_PARTY.txt', 'LICENSE-tesseract.txt', 'LICENSE-core.txt']) {
    const response = await fetch(`${assets}/${file}`)
    assert.equal(response.status, 200)
    assert.ok((await response.text()).length > 100)
  }
  for (const [file, mime] of [
    ['worker.min.js', /javascript/], ['core/tesseract-core-lstm.wasm', /application\/wasm/],
    ['lang/eng.traineddata.gz', /gzip|octet-stream/],
  ]) {
    const response = await fetch(`${assets}/${file}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), mime)
    assert.match(response.headers.get('cache-control'), /immutable/)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (file.endsWith('.wasm')) assert.deepEqual([...bytes.slice(0, 4)], [0, 97, 115, 109])
    if (file.endsWith('.gz')) {
      // Vite preview may mark .gz as Content-Encoding:gzip; fetch then decompresses it.
      assert.deepEqual([...bytes.slice(0, 2)], response.headers.get('content-encoding') === 'gzip' ? [24, 0] : [31, 139])
    }
  }
  const profile = join(temporary, 'profile')
  const executable = process.env.CHROME_BINARY || (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome')
  browser = spawn(executable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' })
  let launchError
  browser.on('error', error => { launchError = error })
  let port
  for (let i = 0; i < 100 && !port; i++) {
    if (launchError) throw launchError
    port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(text => text.split('\n')[0]).catch(() => null)
    if (!port) await sleep(100)
  }
  assert.ok(port, 'Chrome remote debugging started (set CHROME_BINARY if needed)')
  t.diagnostic('Production assets verified; Chrome started.')
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(10_000) })).json()
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let nextId = 0
  const commands = new Map()
  const requests = []
  const workerErrors = []
  socket.onmessage = event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request)
    if (message.method === 'Target.attachedToTarget') {
      const session = message.params.sessionId
      void (async () => {
        await command('Network.enable', {}, 10_000, session)
        await command('Runtime.runIfWaitingForDebugger', {}, 10_000, session)
      })().catch(error => workerErrors.push(error.message))
    }
    if (message.id) {
      const task = commands.get(message.id)
      if (!task) return
      commands.delete(message.id)
      clearTimeout(task.timer)
      if (message.error) task.reject(new Error(message.error.message))
      else task.resolve(message.result)
    }
  }
  const command = (method, params = {}, timeoutMs = 10_000, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId
    const timer = setTimeout(() => {
      commands.delete(id)
      reject(new Error(`Browser command timed out: ${method}`))
    }, timeoutMs)
    commands.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params, sessionId }))
  })
  const evaluate = async expression => {
    const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 75_000)
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails))
    return response.result.value
  }
  await command('Network.enable')
  await command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
  await command('Page.navigate', { url: `${origin}/ocr-check/scripts/fixtures/ocr-probe.html` })
  for (let i = 0; i < 100; i++) {
    if (await evaluate('Boolean(window.ocrProbe)')) break
    await sleep(50)
  }
  assert.equal(await evaluate('Boolean(window.ocrProbe)'), true)
  t.diagnostic('Production React fixture mounted.')
  await sleep(100) // Allow StrictMode replay before asserting no eager worker/import.
  assert.deepEqual(await evaluate('window.ocrCounts'), { created: 0, terminated: 0 })
  assert.equal(await evaluate('window.ocrEffectMounts'), 2, 'StrictMode replay has no OCR side effects')
  assert.equal(requests.some(request => /\/ocr\/|\/engine-/.test(request.url)), false)
  const imageInput = await evaluate(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 100; canvas.height = 60;
    const context = canvas.getContext('2d'); context.fillStyle = '#ff0000'; context.fillRect(0, 0, 100, 60);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    canvas.width = canvas.height = 0;
    const file = new File([blob], 'local.png', {type: 'image/png'});
    const wait = async () => {
      for (let i = 0; i < 100 && !window.screenshotSelection; i++) await new Promise(r => setTimeout(r, 10));
      if (!window.screenshotSelection) throw new Error('Screenshot input did not load');
    };
    const transfer = () => { const dt = new DataTransfer(); dt.items.add(file); return dt; };
    const input = document.querySelector('input[type=file]'); input.files = transfer().files;
    input.dispatchEvent(new Event('change', {bubbles: true})); await wait();
    const first = window.screenshotSelection.source;
    let pixels, shape;
    await first.process({ region: {x: 10, y: 5, width: 20, height: 10}, scale: 2, grayscale: true }, (processed, plan) => {
      pixels = [...processed.getContext('2d').getImageData(0, 0, 1, 1).data];
      shape = [processed.width, processed.height, plan.source.x];
    });
    const width = [...document.querySelectorAll('label')].find(label => label.textContent === 'Crop width');
    const field = document.getElementById(width.htmlFor);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '50');
    field.dispatchEvent(new Event('input', {bubbles: true}));
    await new Promise(r => setTimeout(r, 0));
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Apply crop').click();
    const cropWidth = window.screenshotSelection.region.width;
    const host = document.querySelector('[aria-label="Screenshot input"]');
    let pickerClicks = 0;
    input.addEventListener('click', () => pickerClicks++);
    const pasteArea = host.querySelector('[aria-label="Screenshot paste area"]');
    pasteArea.click();
    if (document.activeElement !== pasteArea || pickerClicks) throw new Error('Paste control must focus without opening the file picker');
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', {clipboardData: transfer(), bubbles: true, cancelable: true})); await wait();
    const second = window.screenshotSelection.source;
    const jpeg = await (async () => {
      const c = document.createElement('canvas'); c.width = 30; c.height = 20;
      const data = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg'));
      c.width = c.height = 0;
      const dt = new DataTransfer(); dt.items.add(new File([data], 'local.jpg', {type: 'image/jpeg'})); return dt;
    })();
    host.dispatchEvent(new DragEvent('drop', {dataTransfer: jpeg, bubbles: true, cancelable: true})); await wait();
    const jpegSource = window.screenshotSelection.source;
    if (jpegSource.dimensions.width !== 30) throw new Error('JPEG decoding failed');
    host.dispatchEvent(new DragEvent('drop', {dataTransfer: transfer(), bubbles: true, cancelable: true})); await wait();
    const third = window.screenshotSelection.source;
    document.getElementById('root').hidden = true; await new Promise(r => setTimeout(r, 10));
    const released = first.closed && second.closed && jpegSource.closed && third.closed && window.screenshotSelection === null;
    document.getElementById('root').hidden = false;
    host.dispatchEvent(new DragEvent('drop', {dataTransfer: transfer(), bubbles: true, cancelable: true})); await wait();
    const fourth = window.screenshotSelection.source;
    window.dispatchEvent(new PopStateEvent('popstate'));
    return {pixels, shape, cropWidth, released, reopenedReleased: fourth.closed,
      previewPixels: document.querySelector('canvas[aria-label="Original screenshot preview"]').width};
  })()`)
  assert.deepEqual(imageInput, {pixels: [54, 54, 54, 255], shape: [40, 20, 10], cropWidth: 50,
    released: true, reopenedReleased: true, previewPixels: 0})
  const result = await evaluate('window.ocrProbe.recognize()')
  t.diagnostic('Real English recognition completed.')
  assert.match(result.text, /MAPLE WORKSHOP 123/)
  assert.ok(result.confidence > 70)
  assert.ok(result.words.length >= 3)
  assert.ok(result.words.every(word => word.bbox.x1 > word.bbox.x0))
  assert.ok(result.progress.some(p => p.status === 'recognizing text'))
  await evaluate('window.ocrProbe.recognize()')
  assert.deepEqual(await evaluate('window.ocrCounts'), { created: 1, terminated: 0 })
  // Simulate the existing app retaining a hidden route rather than unmounting.
  await evaluate('document.getElementById("root").hidden = true')
  await sleep(50)
  assert.deepEqual(await evaluate('window.ocrCounts'), { created: 1, terminated: 1 })
  await evaluate('document.getElementById("root").hidden = false')
  await evaluate('window.ocrProbe.recognize()')
  assert.deepEqual(await evaluate('window.ocrCounts'), { created: 2, terminated: 1 })
  await evaluate('window.dispatchEvent(new PopStateEvent("popstate"))')
  assert.deepEqual(await evaluate('window.ocrCounts'), { created: 2, terminated: 2 })
  assert.deepEqual(await evaluate('window.ocrViolations'), [])
  assert.deepEqual(workerErrors, [])
  assert.ok(requests.every(request => request.url.startsWith(origin) && request.method === 'GET'))
  assert.ok(requests.some(request => request.url.endsWith('/lang/eng.traineddata.gz')), 'worker network is observed')
  assert.equal(requests.filter(request => request.url.endsWith('/lang/eng.traineddata.gz')).length, 1, 'second session reuses language cache')
  const cacheKeys = await evaluate(`new Promise((resolve, reject) => {
    const request = indexedDB.open('keyval-store');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const keys = db.transaction('keyval').objectStore('keyval').getAllKeys();
      keys.onsuccess = () => { resolve(keys.result); db.close(); };
      keys.onerror = () => { reject(keys.error); db.close(); };
    };
  })`)
  assert.deepEqual(cacheKeys, [`${OCR_ASSET_DIRECTORY}/eng.traineddata`], 'only language assets are cached')
})
