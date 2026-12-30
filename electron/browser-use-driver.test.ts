import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElectronCdpDriver, openPageLinksInTabs, registerBrowserUseIpc } from './browser-use-driver'

const mock = vi.hoisted(() => {
  const sendCommand = vi.fn<(...args: unknown[]) => Promise<unknown>>()
  const guest = {
    isDestroyed: () => false,
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    id: 42,
    getURL: vi.fn<() => string>(),
    session: undefined as unknown as EventEmitter,
    debugger: { on: vi.fn(), attach: vi.fn(), isAttached: vi.fn(), sendCommand },
  }
  const handlers = new Map<string, (...args: unknown[]) => void>()
  /** Other tabs, by webContents.id. */
  const others = new Map<number, unknown>()
  return { handlers, guest, others, sendCommand }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere' },
  webContents: { fromId: (id: number) => mock.others.get(id) ?? mock.guest },
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => void) => mock.handlers.set(name, fn),
    on: (name: string, fn: (...args: unknown[]) => void) => mock.handlers.set(name, fn),
  },
}))

describe('Browser Use Electron driver', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    registerBrowserUseIpc({} as BrowserWindow)
    mock.handlers.get('browser:register-tab')!(null, 'tab', 42)
    mock.guest.debugger.isAttached.mockReturnValue(true)
    mock.sendCommand.mockResolvedValue({})
  })

  it.each([
    [undefined, 'reload'],
    [{}, 'reload'],
    [{ ignoreCache: false }, 'reload'],
    [{ ignoreCache: true }, 'reloadIgnoringCache'],
  ] as const)('reloads only the guest for Page.reload with %j', async (params, method) => {
    const driver = createElectronCdpDriver()
    await expect(driver.sendCommand(42, 'Page.reload', params)).resolves.toEqual({})
    expect(mock.guest[method]).toHaveBeenCalledOnce()
    expect(mock.guest[method === 'reload' ? 'reloadIgnoringCache' : 'reload']).not.toHaveBeenCalled()
    expect(mock.sendCommand).not.toHaveBeenCalled()
  })

  it('does not bypass a reload condition or fall back to host reload', async () => {
    const driver = createElectronCdpDriver()
    await expect(driver.sendCommand(42, 'Page.reload', { loaderId: 'old' })).rejects.toThrow(/loaderId/)
    expect(mock.guest.reload).not.toHaveBeenCalled()
    expect(mock.guest.reloadIgnoringCache).not.toHaveBeenCalled()
    expect(mock.sendCommand).not.toHaveBeenCalled()
  })

  it('keeps a child target reload scoped to its debugger session', async () => {
    await createElectronCdpDriver().sendCommand(42, 'Page.reload', {}, 'child')
    expect(mock.sendCommand).toHaveBeenCalledWith('Page.reload', {}, 'child')
    expect(mock.guest.reload).not.toHaveBeenCalled()
  })

  it('restores focus emulation on a cold input and preserves the child session', async () => {
    const driver = createElectronCdpDriver()
    mock.guest.debugger.isAttached.mockReturnValueOnce(false)
    await driver.sendCommand(42, 'Input.insertText', { text: 'a' }, 'child')
    expect(mock.guest.debugger.attach).toHaveBeenCalledWith('1.3')
    expect(mock.sendCommand.mock.calls).toEqual([
      ['Emulation.setFocusEmulationEnabled', { enabled: true }, 'child'],
      ['Input.insertText', { text: 'a' }, 'child'],
    ])
  })

  it('never submits a key after the renderer has unregistered the tab', async () => {
    const driver = createElectronCdpDriver()
    mock.sendCommand.mockImplementationOnce(async () => {
      mock.handlers.get('browser:unregister-tab')!(null, 'tab')
    })
    await expect(driver.sendCommand(42, 'Input.dispatchKeyEvent')).rejects.toThrow(/Unknown tabId/)
    expect(mock.sendCommand).toHaveBeenCalledOnce()
  })

  it('does not click if enabling focus emulation fails', async () => {
    const driver = createElectronCdpDriver()
    mock.sendCommand.mockRejectedValueOnce(new Error('detached'))
    await expect(driver.sendCommand(42, 'Input.dispatchMouseEvent')).rejects.toThrow('detached')
    expect(mock.sendCommand).toHaveBeenCalledOnce()
  })

  describe('downloads', () => {
    const page = 'https://shop.example/orders?page=2'
    /** The page starts a download; returns where it is to be saved, if anywhere. */
    const download = (from = mock.guest as unknown) => {
      const item = Object.assign(new EventEmitter(), {
        getURL: () => 'https://cdn.example/report.csv',
        getURLChain: () => ['https://cdn.example/report.csv'],
        getFilename: () => 'report.csv',
        setSavePath: vi.fn<(path: string) => void>(),
      })
      mock.guest.session.emit('will-download', {}, item, from)
      return { item, savedTo: item.setSavePath.mock.calls[0]?.[0] }
    }

    beforeEach(() => {
      mock.guest.session = new EventEmitter()
      mock.guest.getURL.mockReturnValue(page)
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it.each([page, 'https://shop.example'])('saves what a page granted as %s starts, once', async (url) => {
      const driver = createElectronCdpDriver()
      const changes: unknown[] = []
      const off = driver.onDownloadChange!((change) => changes.push(change))
      await driver.allowDownload!(42, url, 'session', { fromPage: true })
      const { item, savedTo } = download()
      expect(savedTo).toBe('/nowhere/report.csv')
      item.emit('done', {}, 'completed')
      expect(changes).toMatchObject([
        { status: 'started' },
        { status: 'complete', filename: '/nowhere/report.csv', session_id: 'session' },
      ])
      expect(download().savedTo).toBeUndefined()
      off()
    })

    it('leaves a download to the user once the page is another site, or the wait is over', async () => {
      vi.useFakeTimers()
      const driver = createElectronCdpDriver()
      const grant = () =>
        driver.allowDownload!(42, 'https://shop.example', 'session', { fromPage: true, timeoutMs: 60_000 })
      await grant()
      vi.advanceTimersByTime(59_000)
      expect(download().savedTo).toBe('/nowhere/report.csv')
      await grant()
      vi.advanceTimersByTime(61_000)
      expect(download().savedTo).toBeUndefined()
      await grant()
      mock.guest.getURL.mockReturnValue('https://shop.example.evil.test/')
      expect(download().savedTo).toBeUndefined()
      await expect(grant()).rejects.toThrow('Download page changed')
    })
  })

  describe('links that open a new tab', () => {
    const page = 'https://shop.example/orders'
    const mainFrame = { origin: 'https://shop.example' }
    type Open = (details: object) => { action: string }

    /** A page in tab 42, and a renderer that opens tab 43 when asked. */
    function openPage() {
      const requests: Array<{ action: string; payload: Record<string, unknown> }> = []
      const child = { id: 43, isDestroyed: () => false, getURL: () => '', loadURL: vi.fn(async () => {}) }
      mock.others.set(43, child)
      registerBrowserUseIpc({
        isDestroyed: () => false,
        webContents: {
          send: (_channel: string, request: { id: number; action: string; payload: Record<string, unknown> }) => {
            requests.push(request)
            if (request.action === 'createTab') mock.handlers.get('browser:register-tab')!(null, 'new', 43, '7')
            mock.handlers.get('browser-use:response')!(null, { id: request.id, ok: true, result: 'new' })
          },
        },
      } as unknown as BrowserWindow)
      mock.handlers.get('browser:register-tab')!(null, 'tab', 42, '7')
      let handler: Open = () => {
        throw new Error('no handler')
      }
      const guest = Object.assign(new EventEmitter(), {
        id: 42,
        session: mock.guest.session,
        getURL: () => page,
        mainFrame,
        focusedFrame: mainFrame as { origin: string },
        setWindowOpenHandler: (fn: Open) => {
          handler = fn
        },
      })
      openPageLinksInTabs(guest as unknown as WebContents)
      const open = (url: string, more: object = {}) =>
        handler({ url, disposition: 'foreground-tab', referrer: { url: page, policy: 'default' }, ...more })
      const click = () => guest.emit('input-event', {}, { type: 'mouseUp' })
      return { guest, open, click, child, requests, created: () => requests.filter((r) => r.action === 'createTab') }
    }

    beforeEach(() => {
      mock.guest.session = new EventEmitter()
      mock.guest.getURL.mockReturnValue(page)
    })
    afterEach(() => {
      mock.handlers.get('browser:unregister-tab')!(null, 'new')
      mock.others.clear()
    })

    it('opens one in the same conversation, with the referrer and the form data', async () => {
      const { open, click, child, created } = openPage()
      const opened = vi.fn()
      const off = createElectronCdpDriver().onTabOpened!(opened)
      click()
      const data = [{ type: 'rawData', bytes: Buffer.from('k=v') }]
      expect(
        open('https://pay.example/', { postBody: { data, contentType: 'multipart/form-data', boundary: 'xyz' } }),
      ).toEqual({ action: 'deny' })
      await vi.waitFor(() => expect(child.loadURL).toHaveBeenCalledOnce())
      expect(created()[0].payload).toEqual({
        url: 'https://pay.example/',
        chatId: '7',
        opener: { instanceId: 'tab', background: false },
      })
      expect(child.loadURL).toHaveBeenCalledWith('https://pay.example/', {
        httpReferrer: { url: page, policy: 'default' },
        postData: data,
        extraHeaders: 'content-type: multipart/form-data; boundary=xyz',
      })
      expect(opened).toHaveBeenCalledWith({ tabId: 43, openerTabId: 42 })
      off()
    })

    it('takes a click for one tab, and none from a page nobody clicked in', () => {
      const { open, click, created } = openPage()
      open('https://ads.example/')
      expect(created()).toHaveLength(0)
      click()
      open('https://a.example/')
      open('https://b.example/')
      expect(created()).toHaveLength(1)
    })

    it('accepts a click in a frame of another site, whose input is not reported', () => {
      const { guest, open, created } = openPage()
      guest.focusedFrame = { origin: 'https://frame.example' }
      open('https://a.example/')
      expect(created()).toHaveLength(0)
      const fromFrame = { referrer: { url: 'https://frame.example/x', policy: 'default' } }
      open('https://a.example/', fromFrame)
      open('https://b.example/', fromFrame)
      expect(created()).toHaveLength(1)
    })

    it('opens web pages only', () => {
      const { open, click, created } = openPage()
      click()
      for (const url of ['file:///etc/passwd', 'about:blank', 'javascript:alert(1)', 'mailto:a@b.c', '']) open(url)
      expect(created()).toHaveLength(0)
    })

    it('counts a file the new tab turns out to be as the download of the page, and closes the tab', async () => {
      const { open, click, child, requests } = openPage()
      const driver = createElectronCdpDriver()
      await driver.allowDownload!(42, 'https://shop.example', 'session', { fromPage: true })
      click()
      open('https://shop.example/report.csv')
      await vi.waitFor(() => expect(child.loadURL).toHaveBeenCalled())
      const item = Object.assign(new EventEmitter(), {
        getURL: () => 'https://shop.example/report.csv',
        getURLChain: () => [],
        getFilename: () => 'orders.csv',
        setSavePath: vi.fn(),
      })
      mock.guest.session.emit('will-download', {}, item, child)
      expect(item.setSavePath).toHaveBeenCalledWith('/nowhere/orders.csv')
      expect(requests.some((r) => r.action === 'closeTab')).toBe(false)
      item.emit('done', {}, 'completed')
      expect(requests.at(-1)).toMatchObject({ action: 'closeTab', payload: { instanceId: 'new', returnTo: 'tab' } })
    })
  })

  it('leaves ordinary non-input requests alone', async () => {
    await createElectronCdpDriver().sendCommand(42, 'Page.enable')
    expect(mock.sendCommand.mock.calls).toEqual([['Page.enable', {}, undefined]])
  })
})
