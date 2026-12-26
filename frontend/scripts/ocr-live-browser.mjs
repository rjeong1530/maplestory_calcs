// Isolated browser transport for opt-in deployed OCR checks.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
export async function liveBrowser(kind, temporary, cleanup) {
  if (kind === 'firefox') {
    const server = createServer()
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    await new Promise(resolve => server.close(resolve))
    const driver = spawn(process.env.GECKODRIVER_PATH || 'geckodriver', ['--port', String(port)], { windowsHide: true, stdio: 'ignore' })
    let session, launchError
    driver.on('error', error => { launchError = error })
    const command = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method,
        headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(130000) })
      const result = await response.json()
      if (result.value?.error) throw new Error(result.value.message)
      return result.value
    }
    cleanup(async () => {
      if (session) await command(`/session/${session}`, undefined, 'DELETE').catch(() => {})
      driver.kill()
    })
    for (let i = 0; i < 100; i++) {
      if (launchError) throw launchError
      if (await command('/status').catch(() => false)) break
      await delay(100)
    }
    const result = await command('/session', { capabilities: { alwaysMatch: { browserName: 'firefox',
      'moz:firefoxOptions': { args: ['-headless', '-no-remote'], ...(process.env.FIREFOX_BINARY ? { binary: process.env.FIREFOX_BINARY } : {}) } } } })
    session = result.sessionId
    await command(`/session/${session}/timeouts`, { script: 120000 })
    return {
      version: result.capabilities.browserVersion,
      navigate: url => command(`/session/${session}/url`, { url }),
      evaluate: async expression => {
        const result = await command(`/session/${session}/execute/async`, {
          script: 'const done=arguments[arguments.length-1];Promise.resolve().then(()=>eval(arguments[0])).then(value=>done({value}),error=>done({error:String(error)}));', args: [expression] })
        if (result.error) throw new Error(result.error)
        return result.value
      },
      upload: async (selector, files) => {
        const element = await command(`/session/${session}/element`, { using: 'css selector', value: selector })
        await command(`/session/${session}/element/${element['element-6066-11e4-a52e-4f735466cecf']}/value`, { text: files.join('\n') })
      },
    }
  }
  const executable = kind === 'edge'
    ? process.env.EDGE_BINARY || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    : process.env.CHROME_BINARY || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const profile = join(temporary, 'profile')
  const browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check',
    ...(kind === 'edge' ? ['--inprivate', '--disable-features=msImplicitSignin'] : []),
    '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' })
  let socket, launchError, sequence = 0
  const tasks = new Map()
  browser.on('error', error => { launchError = error })
  cleanup(async () => {
    for (const task of tasks.values()) clearTimeout(task.timer)
    socket?.close()
    if (browser.exitCode === null) { const stopped = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await stopped }
  })
  let port
  for (let i = 0; i < 100 && !port; i++) {
    if (launchError) throw launchError
    port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(text => text.split('\n')[0]).catch(() => null)
    if (!port) await delay(100)
  }
  if (!port) throw new Error(`${kind} did not start`)
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  socket.onmessage = event => {
    const message = JSON.parse(event.data), task = tasks.get(message.id)
    if (!task) return
    tasks.delete(message.id); clearTimeout(task.timer)
    if (message.error) task.reject(new Error(message.error.message))
    else task.resolve(message.result)
  }
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    tasks.set(id, { resolve, reject, timer: setTimeout(() => { tasks.delete(id); reject(new Error(`Timeout: ${method}`)) }, 130000) })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const version = (await command('Browser.getVersion')).product
  return {
    version,
    command,
    navigate: url => command('Page.navigate', { url }),
    evaluate: async expression => {
      const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result.result.value
    },
    upload: async (selector, files) => {
      const { root } = await command('DOM.getDocument')
      const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector })
      await command('DOM.setFileInputFiles', { nodeId, files })
    },
  }
}
