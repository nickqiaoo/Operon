// Run with an Electron binary. Hidden window, synthetic keys, local data only.
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const profile = mkdtempSync(join(tmpdir(), 'operon-focus-'))
const manual = process.argv.includes('--manual')
const useBackend = process.argv.includes('--iab')
app.setPath('userData', profile)
if (!manual) app.setActivationPolicy?.('accessory')
app.on('render-process-gone', (_, wc, details) => {
  console.error('Renderer exited unexpectedly', wc.id, details.reason)
  app.exit(2)
})
app.once('quit', () => rmSync(profile, { recursive: true, force: true }))
const url = (html) => 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
const count = (s, c) => s.split(c).length - 1
const log = (record) => console.log(JSON.stringify(record))
const command = (wc) => (method, params) => wc.debugger.sendCommand(method, params)

// Use the repository's real request handlers, with a single local webview as the driver.
async function inAppCommand(win, guest) {
  const compiled = process.env.OPERON_PROBE_BACKEND || join(profile, 'backend.mjs')
  if (!process.env.OPERON_PROBE_BACKEND) {
    const { bundleBackend } = await import('./probe-backend.mjs')
    await bundleBackend(compiled)
  }
  const { IabBackend, createElectronCdpDriver, registerBrowserUseIpc } = await import(
    require('node:url').pathToFileURL(compiled).href
  )
  registerBrowserUseIpc(win)
  await win.webContents.executeJavaScript(`window.registerGuest(${guest.id})`)
  const driver = createElectronCdpDriver()
  const session = { session_id: 'probe', turn_id: 'test' }
  const backend = new IabBackend({
    driver: {
      createTab: async () => ({ id: guest.id, active: true, owner: session.session_id }),
      sendCommand: driver.sendCommand,
    },
  })
  const handlers = backend.handlers()
  await handlers.createTab(session)
  return (method, commandParams) =>
    handlers.executeCdp({
      ...session,
      target: { tabId: guest.id },
      method,
      commandParams,
    })
}

async function key(cdp, key, code, windowsVirtualKeyCode) {
  for (const type of ['rawKeyDown', 'char', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', {
      type,
      key,
      code,
      windowsVirtualKeyCode,
      ...(type === 'char' ? { text: key } : {}),
    })
  }
}

async function run() {
  log({ electron: process.versions.electron, chromium: process.versions.chrome, arch: process.arch })
  const preload = join(profile, 'probe-preload.cjs')
  if (useBackend)
    writeFileSync(
      preload,
      `
    const { contextBridge, ipcRenderer } = require('electron')
    contextBridge.exposeInMainWorld('registerGuest', id =>
      ipcRenderer.invoke('browser:register-tab', 'probe', id, 'probe'))
  `,
    )
  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 500,
    webPreferences: { webviewTag: true, backgroundThrottling: false, ...(useBackend ? { preload } : {}) },
  })
  const host = win.webContents
  const attached = new Promise((resolve) =>
    host.once('did-attach-webview', (_, wc) => wc.once('dom-ready', () => resolve(wc))),
  )
  await host.loadURL(
    url(`<style>
    body { margin:24px; font:16px system-ui; color:#20344a }
    textarea { display:block; width:680px; margin:12px 0; height:72px; font:18px system-ui }
    output { color:#456488 }
  </style>
    <strong>Chat draft</strong> · Type U or practice with an IME. Use test text only.
    <textarea id="chat"></textarea>
    <output id="statusLine">Local test · Starting…</output>
    <webview style="width:700px;height:320px" src="about:blank"></webview>
    <script>window.blurs=0; chat.onblur=()=>blurs++</script>`),
  )
  const guest = await attached
  const H = (script) => host.executeJavaScript(script)
  const G = (script) => guest.executeJavaScript(script)
  await G(`document.body.innerHTML = '<input id="field" style="position:fixed;left:10px;top:10px;width:500px;height:32px">'
    window.clicks=0; field.onclick=e=>{if(e.isTrusted) clicks++}; void 0`)
  for (const wc of [host, guest]) wc.debugger.attach('1.3')
  const user = command(host)
  const raw = command(guest)
  const agent = useBackend ? await inAppCommand(win, guest) : raw
  const emulate = (enabled) => agent('Emulation.setFocusEmulationEnabled', { enabled })
  const tab = async (sender, reverse = false) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await sender('Input.dispatchKeyEvent', {
        type,
        key: 'Tab',
        code: 'Tab',
        windowsVirtualKeyCode: 9,
        modifiers: reverse ? 8 : 0,
      })
    }
    await wait(100)
  }
  const click = async (y = 25, send = agent) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        x: 30,
        y,
        type,
        button: 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: 1,
      })
    }
  }
  const reset = async () => {
    await G('field.blur(); field.value=""; clicks=0')
    await H('chat.focus(); chat.value=""; blurs=0')
    await wait(60)
    if (!(await H('document.activeElement===chat')) || (await G('document.activeElement===field')))
      throw Error('Invalid starting focus')
  }
  let success = true
  const check = (test, data, pass) => {
    log({ test, ...data, pass })
    if (!pass) success = false
  }
  await emulate(true)
  await wait(250)
  if (manual) {
    // No user text is read back or printed in interactive mode.
    await G('field.placeholder="Agent field"; field.autocomplete="off"')
    win.show()
    await H('chat.focus(); blurs=0')
    await wait(2000)
    for (let i = 0; i < 120; i++) {
      if (win.isDestroyed()) return 0
      await click()
      await agent('Input.insertText', { text: 'A' })
      await H(`statusLine.textContent="Agent · ${i + 1} / 120 clicks   ·   Chat focus losses · "+blurs`)
      await wait(200)
    }
    await emulate(false)
    await H('statusLine.textContent="Done   ·   Chat focus losses · "+blurs+"   ·   Close this window to exit."')
    await new Promise((resolve) => win.once('closed', resolve))
    return 0
  }
  for (const pointer of [true, false]) {
    await reset()
    const rounds = 50
    const typing = (async () => {
      for (let i = 0; i < 150; ++i) {
        await key(user, 'u', 'KeyU', 85)
        await wait(3)
      }
    })()
    for (let i = 0; i < rounds; ++i) {
      if (pointer) await click()
      else await G('field.focus()')
      await agent('Input.insertText', { text: 'a' })
      await key(agent, 'k', 'KeyK', 75)
      await wait(6)
    }
    await typing
    await wait(80)
    const [chat, blurs] = await H('[chat.value,blurs]')
    const [page, clicks] = await G('[field.value,clicks]')
    check(
      pointer ? 'click' : 'scriptFocus',
      {
        userSent: 150,
        userInChat: count(chat, 'u'),
        userInPage: count(page, 'u'),
        agentSent: rounds * 2,
        insertsInPage: count(page, 'a'),
        keysInPage: count(page, 'k'),
        agentInChat: count(chat, 'a') + count(chat, 'k'),
        blurs,
        clicks,
      },
      chat === 'u'.repeat(150) && page === 'ak'.repeat(rounds) && blurs === 0 && clicks === (pointer ? rounds : 0),
    )
  }
  await reset()
  const compose = (cdp, text) =>
    cdp('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  await compose(user, 'zhong')
  await click()
  const during = await H('chat.value')
  await compose(user, 'zhongw')
  await user('Input.insertText', { text: '中文' })
  await wait(50)
  const [chat, blurs] = await H('[chat.value, blurs]')
  const page = await G('field.value')
  check(
    'hostComposition',
    { during, chat, page, blurs },
    during === 'zhong' && chat === '中文' && page === '' && blurs === 0,
  )

  await reset()
  await G('field.focus()')
  // Test native IME handling separately. The IAB only permits committed text.
  await compose(raw, 'wang')
  const pending = await G('field.value')
  await agent('Input.insertText', { text: '网页' })
  await wait(50)
  const draft = await H('chat.value')
  const committed = await G('field.value')
  check('guestComposition', { pending, draft, committed }, pending === 'wang' && draft === '' && committed === '网页')

  if (process.argv.includes('--edges')) {
    await reset()
    await click()
    await tab(agent)
    const [active, lost] = await H('[document.activeElement===chat,blurs]')
    const wrapped = await G('document.activeElement===field')
    check('tabAtEnd', { active, lost, wrapped }, active && lost === 0 && wrapped)

    await reset()
    await G(`field.insertAdjacentHTML('afterend','<input disabled><input id="last">')`)
    await click()
    await compose(user, 'zhong')
    const order = []
    for (const reverse of [false, false, true, true]) {
      await tab(agent, reverse)
      order.push(await G('document.activeElement.id'))
    }
    await agent('Input.insertText', { text: 'a' })
    await user('Input.insertText', { text: '中文' })
    await wait(60)
    const [draft, blurred] = await H('[chat.value,blurs]')
    const fields = await G('[field.value,last.value]')
    check(
      'tabOrderAndComposition',
      { order, draft, blurred, fields },
      order.join() === 'last,field,last,field' && blurred === 0 && draft === '中文' && fields.join() === 'a,',
    )
    await G('last.remove(); field.nextElementSibling.remove()')

    await reset()
    await G(`new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.id = 'sub'
      frame.style = 'position:fixed;left:0;top:100px;border:0'
      frame.onload = () => resolve(true)
      frame.srcdoc = '<input style="width:220px;height:40px">'
      document.body.append(frame)
    })`)
    await click(125)
    await agent('Input.insertText', { text: 'a' })
    await key(user, 'u', 'KeyU', 85)
    await wait(60)
    const inner = await G('sub.contentDocument.querySelector("input").value')
    const [outer, losses] = await H('[chat.value,blurs]')
    check('sameOriginFrame', { outer, inner, losses }, outer === 'u' && inner === 'a' && losses === 0)
    await G('sub.remove()')
  }

  if (useBackend) {
    await reset()
    let rejected = false
    try {
      await agent('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 30, y: 25 }] })
    } catch (error) {
      if (!error.message.includes('Unsupported in-app browser input method')) throw error
      rejected = true
    }
    await key(user, 'u', 'KeyU', 85)
    await wait(60)
    const [chat, blurs] = await H('[chat.value,blurs]')
    const page = await G('field.value')
    check('iabTouch', { rejected, chat, page, blurs }, rejected && chat === 'u' && page === '' && blurs === 0)
  }

  // Diagnostic only. Direct CDP bypasses Operon's IAB input allowlist.
  if (process.argv.includes('--raw-touch')) {
    await reset()
    await raw('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 30, y: 25 }] })
    await raw('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await wait(200)
    await key(user, 'u', 'KeyU', 85)
    await wait(60)
    const [chat, blurs] = await H('[chat.value,blurs]')
    const page = await G('field.value')
    check('touch', { chat, page, blurs }, chat === 'u' && page === '' && blurs === 0)
  }

  for (const viaDebugger of [false, true]) {
    await reset()
    if (viaDebugger) {
      await emulate(false)
      await click(25, raw)
    } else {
      for (const type of ['mouseDown', 'mouseUp'])
        guest.sendInputEvent({ type, x: 30, y: 25, button: 'left', clickCount: 1 })
    }
    await wait(80)
    await key(user, 'u', 'KeyU', 85)
    await wait(50)
    const [chat, blurs] = await H('[chat.value,blurs]')
    const page = await G('field.value')
    check(
      viaDebugger ? 'emulationOff' : 'nonDebuggerClick',
      { chat, page, blurs },
      chat === '' && page === 'u' && blurs === 1,
    )
    if (!viaDebugger && process.argv.includes('--edges')) {
      await tab(user, true)
      const returned = await H('document.activeElement===chat')
      check('userShiftTabAfterTakeover', { returned }, returned)
    }
  }
  if (useBackend && process.argv.includes('--edges')) {
    for (const reconnect of [false, true]) {
      await H('chat.focus(); chat.value=""; blurs=0')
      if (reconnect) guest.debugger.detach()
      await guest.loadURL(url('<input id="field" style="position:fixed;left:10px;top:10px;width:500px;height:32px">'))
      // Do not set emulation here. The driver must restore it on the first input.
      await click()
      await agent('Input.insertText', { text: 'a' })
      await key(user, 'u', 'KeyU', 85)
      await wait(60)
      const [chat, blurs] = await H('[chat.value,blurs]')
      const page = await G('field.value')
      check(reconnect ? 'reattach' : 'navigation', { chat, page, blurs }, chat === 'u' && page === 'a' && blurs === 0)
    }
  }
  guest.debugger.detach()
  host.debugger.detach()
  await H('document.querySelector("webview").remove()')
  await wait(150)
  win.destroy()
  return success ? 0 : 1
}

if (!manual) setTimeout(() => app.exit(2), 60000).unref()
app
  .whenReady()
  .then(run)
  .then(
    (code) => app.exit(code),
    (error) => {
      console.error(error)
      app.exit(2)
    },
  )
