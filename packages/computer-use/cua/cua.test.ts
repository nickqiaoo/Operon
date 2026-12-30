import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerClient } from '../computer/index.ts'
import { normalizeUrl, type SdkBrowsers } from './browsers.ts'
import { CONFIRMATIONS_POLICY } from './confirmations.ts'
import { buildDocumentation } from './documentation.ts'
import { createCua } from './index.ts'

let written: string[]
let images: unknown[]

beforeEach(() => {
  written = []
  images = []
  ;(globalThis as { nodeRepl?: unknown }).nodeRepl = {
    write: (text: string) => written.push(text.trimEnd()),
    emitImage: async (image: unknown) => images.push(image),
  }
})
afterEach(() => {
  delete (globalThis as { nodeRepl?: unknown }).nodeRepl
})

const shot = new Uint8Array([1, 2, 3])

function fakeClient() {
  const client = {
    listApps: vi.fn(async () => [
      { id: 'com.apple.finder', displayName: 'Finder', isRunning: true },
      { id: 'com.example.closed', displayName: 'Closed', isRunning: false },
    ]),
    getAppState: vi.fn(async (input: { app?: string; includeTree?: boolean; includeScreenshot?: boolean }) => ({
      app: '/Applications/Finder.app',
      bundleIdentifier: input.app === 'Slack' ? 'com.tinyspeck.slackmacgap' : 'com.apple.finder',
      text: input.includeTree === false ? '' : '- [0] AXWindow',
      screenshot: input.includeTree === false || input.includeScreenshot ? shot : undefined,
    })),
    forgetTrees: vi.fn(async () => {}),
    click: vi.fn(async () => {}),
    performAction: vi.fn(async () => {}),
    pressKey: vi.fn(async () => {}),
    typeText: vi.fn(async () => {}),
    paste: vi.fn(async () => {}),
    scroll: vi.fn(async () => {}),
    setValue: vi.fn(async () => {}),
    drag: vi.fn(async () => {}),
    bringToFront: vi.fn(async () => {}),
    invokeMenu: vi.fn(async () => {}),
    setWindowFrame: vi.fn(async () => ({ x: 0, y: 0, width: 1, height: 1 })),
    kill: vi.fn(async () => {}),
    getScreenSize: vi.fn(async () => ({ width: 1, height: 1, scaleFactor: 2 })),
    getDesktopState: vi.fn(async () => shot),
    clipboardRead: vi.fn(async () => ({ types: [] })),
    clipboardWrite: vi.fn(async () => ({ types: [] })),
  }
  return client
}

function withApps() {
  const client = fakeClient()
  const cua = createCua({ computer: true, client: client as unknown as ComputerClient })
  return { client, cua }
}

describe('an app', () => {
  it('shows the documentation and the whole first state, then only the state', async () => {
    const { client, cua } = withApps()
    const app = await cua.getApp!('Finder')
    expect(client.getAppState).toHaveBeenCalledWith({ app: 'Finder', disableDiff: true })
    expect(written[0]).toMatch(/^# cua/)
    expect(written[0]).toContain('Computer Use Confirmations Policy')
    expect(written.slice(1)).toEqual(['- [0] AXWindow'])
    await app.getAXState()
    expect(written).toHaveLength(3)
  })

  it('is bound to what the policy approved, not to the name it was asked for by', async () => {
    const { client, cua } = withApps()
    const app = await cua.getApp!('Finder')
    await app.click(42)
    expect(client.click).toHaveBeenCalledWith({ app: '/Applications/Finder.app', elementIndex: 42 })
  })

  it('takes an element index or a point', async () => {
    const { client, cua } = withApps()
    const app = await cua.getApp!('Finder')
    await app.click([3, 4], { mouseButton: 'right', clickCount: 2 })
    await app.scroll(5, 'down', 2)
    await app.drag([1, 2], [3, 4])
    expect(client.click).toHaveBeenCalledWith({
      app: expect.any(String),
      x: 3,
      y: 4,
      mouseButton: 'right',
      clickCount: 2,
    })
    expect(client.scroll).toHaveBeenCalledWith({
      app: expect.any(String),
      elementIndex: 5,
      direction: 'down',
      pages: 2,
    })
    expect(client.drag).toHaveBeenCalledWith({ app: expect.any(String), fromX: 1, fromY: 2, toX: 3, toY: 4 })
    await expect(app.click('42' as never)).rejects.toThrow(/element index/)
    await expect(app.click([1] as never)).rejects.toThrow(/point/)
  })

  it('emit: false returns the result without showing it', async () => {
    const { cua } = withApps()
    const app = await cua.getApp!('Finder')
    written.length = 0
    expect(await app.getAXState({ emit: false })).toBe('- [0] AXWindow')
    expect(await app.getScreenshot({ emit: false })).toBe(shot)
    expect([written, images]).toEqual([[], []])
  })

  it('takes a screenshot without a tree, and both together when asked', async () => {
    const { client, cua } = withApps()
    const app = await cua.getApp!('Finder')
    await app.getScreenshot()
    expect(client.getAppState).toHaveBeenLastCalledWith({ app: expect.any(String), includeTree: false })
    await app.getScreenshot({ fullResolution: true, emit: false })
    expect(client.getAppState).toHaveBeenLastCalledWith({
      app: expect.any(String),
      includeTree: false,
      fullResolution: true,
    })
    expect(await app.getAXStateAndScreenshot()).toEqual({ state: '- [0] AXWindow', screenshot: shot })
    expect(images).toEqual([shot, shot])
  })

  it('says what to do instead of what it does not have', async () => {
    const { client, cua } = withApps()
    const app = await cua.getApp!('Finder')
    await expect(app.selectText()).rejects.toThrow(/setValue/)
    await expect(app.zoom()).rejects.toThrow(/fullResolution/)
    await expect(app.verifyState()).rejects.toThrow(/getAXState/)
    await expect(app.paste('<b>x</b>', { format: 'html' })).rejects.toThrow(/plain text/)
    await expect(app.click(1, { durationMs: 500 } as never)).rejects.toThrow(/durationMs/)
    await expect(app.pressKey('a', { durationMs: 500 })).rejects.toThrow(/durationMs/)
    expect(client.paste).not.toHaveBeenCalled()
    expect(client.click).not.toHaveBeenCalled()
  })

  it('takes a held key, a field to type into, and text to paste', async () => {
    const { client, cua } = withApps()
    const app = await cua.getApp!('Finder')
    await app.click(1, { key: 'shift' })
    await app.typeText('x', 3)
    await app.paste('a\nb')
    expect(client.click).toHaveBeenCalledWith({ app: expect.any(String), elementIndex: 1, key: 'shift' })
    expect(client.typeText).toHaveBeenCalledWith({ app: expect.any(String), text: 'x', elementIndex: 3 })
    expect(client.paste).toHaveBeenCalledWith({ app: expect.any(String), text: 'a\nb' })
  })

  it('the documentation lists what works and none of what does not', async () => {
    const { cua } = withApps()
    const app = await cua.getApp!('Finder')
    const docs = written[0]!
    for (const name of Object.keys(app)) {
      if (['selectText', 'zoom', 'verifyState'].includes(name)) expect(docs).not.toContain(`${name}(`)
      else expect(docs, name).toContain(`${name}(`)
    }
    for (const name of Object.keys(cua)) expect(docs, name).toContain(name)
  })
})

describe('the documentation', () => {
  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])('carries the confirmation policy (apps: %s, browsers: %s)', (computer, browsers) => {
    expect(buildDocumentation({ computer, browsers }).core).toContain(CONFIRMATIONS_POLICY)
  })

  it('names the keys and habits of the platform it runs on', () => {
    const on = (platform: NodeJS.Platform) => buildDocumentation({ computer: true, browsers: true, platform }).core
    expect(on('darwin')).toContain('press "super+q" first')
    expect(on('darwin')).toContain('If they pressed Escape there')
    for (const platform of ['win32', 'linux'] as const) {
      const docs = on(platform)
      expect(docs).toContain('press "alt+F4" first')
      expect(docs).toContain('`"ctrl+c"`')
      // Shortcuts, habits and protections that only a Mac has.
      expect(docs).not.toMatch(/"super\+|another Space|Escape there|undefined/)
    }
  })

  it('leaves out what the session cannot do', () => {
    const browsers = buildDocumentation({ computer: false, browsers: true }).core
    expect(browsers).not.toContain('getApp')
    expect(buildDocumentation({ computer: true, browsers: false }).core).not.toContain('createBrowserTab(')
  })
})

describe('cua', () => {
  it('lists the running apps, and all of them on request', async () => {
    const { cua } = withApps()
    expect((await cua.getState()).apps.map((app) => app.id)).toEqual(['com.apple.finder'])
    expect(await cua.listApps!()).toHaveLength(2)
  })

  it('keeps the rest of the inventory when one part fails', async () => {
    const { client, cua } = withApps()
    client.listApps.mockRejectedValueOnce(new Error('engine is off'))
    expect(await cua.getState()).toEqual({ apps: [], browsers: [], errors: ['Apps: engine is off'] })
  })

  it('repeats the documentation and goes back to whole trees on request', async () => {
    const { client, cua } = withApps()
    await cua.getApp!('Finder')
    written.length = 0
    await cua.rewriteDocumentation()
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/^# cua/)
    expect(client.forgetTrees).toHaveBeenCalled()
  })

  it('shows what to know about an app once, before its state', async () => {
    const { cua } = withApps()
    await cua.getApp!('Finder')
    expect(written).toHaveLength(2)
    written.length = 0
    await cua.getApp!('Slack')
    expect(written).toEqual([expect.stringMatching(/^## Slack/), '- [0] AXWindow'])
    written.length = 0
    await cua.getApp!('Slack')
    expect(written).toEqual(['- [0] AXWindow'])
    written.length = 0
    await cua.rewriteDocumentation()
    expect(written).toEqual([expect.stringMatching(/^# cua/), expect.stringMatching(/^## Slack/)])
  })

  it('has no app control when it is switched off', () => {
    const cua = createCua({ computer: false })
    expect(Object.keys(cua)).toEqual(['getState', 'rewriteDocumentation'])
  })
})

function fakeBrowsers() {
  const makeTab = (id: string) => ({
    id,
    playwright: { domSnapshot: async () => `snapshot of ${id}` },
    screenshot: async () => shot,
    goto: vi.fn(async (_url: string) => {}),
    close: vi.fn(async () => {}),
  })
  const tabs = new Map([['1', makeTab('1')]])
  const created: Array<ReturnType<typeof makeTab>> = []
  const visibility = { set: vi.fn(async (_visible: boolean) => {}) }
  const browser = {
    browserId: 'extension-1',
    documentation: vi.fn(async () => '# Chrome documentation'),
    tabs: {
      list: async () => [{ id: '1', title: 'One', url: 'https://one.example/' }],
      get: async (id: string) => tabs.get(id)!,
      new: async () => {
        const tab = makeTab(`new-${created.length}`)
        created.push(tab)
        return tab
      },
    },
    user: {
      openTabs: async () => [
        { id: '1', title: 'One', url: 'https://one.example/' },
        { id: '2', title: 'Two', url: 'https://two.example/' },
        { id: '3', title: 'Two again', url: 'https://two.example/' },
      ],
      claimTab: vi.fn(async (tab: { id: string }) => makeTab(`claimed-${tab.id}`)),
    },
    capabilities: {
      list: async () => [{ id: 'visibility' }],
      get: async () => visibility,
    },
    nameSession: vi.fn(async (_name: string) => {}),
  }
  const browsers = {
    list: async () => [{ id: 'extension-1', name: 'Chrome', type: 'extension', capabilities: {} }],
    get: vi.fn(async (id: string) => {
      if (id !== 'extension' && id !== 'extension-1') throw new Error(`No browser matching "${id}"`)
      return browser
    }),
    getForUrl: vi.fn(async () => browser),
    getDefault: vi.fn(async () => browser),
  }
  return { browser, browsers, created, visibility }
}

function withBrowsers() {
  const fake = fakeBrowsers()
  const cua = createCua({
    computer: false,
    browsers: fake.browsers as unknown as SdkBrowsers,
    browserTypes: ['extension'],
  })
  return { ...fake, cua }
}

describe('a browser tab', () => {
  it('opens with the settings applied first, and shows each documentation once', async () => {
    const { browser, created, cua, visibility } = withBrowsers()
    await cua.createBrowserTab!('extension', 'example.com', { visible: true, sessionName: '🔎 Task' })
    expect(browser.nameSession).toHaveBeenCalledWith('🔎 Task')
    expect(visibility.set).toHaveBeenCalledWith(true)
    expect(created[0]!.goto).toHaveBeenCalledWith('https://example.com')
    expect(written).toEqual([expect.stringMatching(/^# cua/), '# Chrome documentation', 'snapshot of new-0'])
    await cua.createBrowserTab!('extension')
    expect(written).toHaveLength(4)
  })

  it('opens nothing when a setting does not apply', async () => {
    const { browser, created, cua } = withBrowsers()
    browser.capabilities.list = async () => []
    await expect(cua.createBrowserTab!('extension', 'example.com', { visible: true })).rejects.toThrow(/visible/)
    expect(created).toHaveLength(0)
  })

  it('keeps everything the tab already had', async () => {
    const { created, cua } = withBrowsers()
    const tab = (await cua.createBrowserTab!('extension')) as unknown as Record<string, unknown> & {
      close(): Promise<void>
    }
    expect(tab.id).toBe('new-0')
    expect(await (tab.playwright as { domSnapshot(): Promise<string> }).domSnapshot()).toBe('snapshot of new-0')
    await tab.close()
    expect(created[0]!.close).toHaveBeenCalled()
    // finalize() is handed the tab and copies its own properties.
    expect(Object.entries(tab).find(([key]) => key === 'id')).toEqual(['id', 'new-0'])
  })

  it('says to use locators where it has no element indexes', async () => {
    const { cua } = withBrowsers()
    const tab = await cua.createBrowserTab!('extension')
    await expect(tab.click(1)).rejects.toThrow(/Playwright locators/)
    await expect(tab.typeText(null, 'x')).rejects.toThrow(/tab\.typeText is not available/)
  })

  it('is read and operated by element index where the browser can', async () => {
    const { browser, cua } = withBrowsers()
    const ax = {
      get: vi.fn(async (content: string) =>
        content === 'state'
          ? '0 web area'
          : content === 'screenshot'
            ? shot
            : { state: '0 web area', screenshot: shot },
      ),
      ...Object.fromEntries(
        [
          'move',
          'click',
          'drag',
          'scroll',
          'setValue',
          'selectText',
          'performSecondaryAction',
          'paste',
          'pressKey',
          'typeText',
        ].map((name) => [name, vi.fn(async () => {})]),
      ),
    } as Record<string, ReturnType<typeof vi.fn>>
    const inner = await browser.tabs.get('1')
    browser.tabs.get = async () => ({ ...inner, ax }) as never

    const tab = await cua.getTab!('1', { browser: 'extension' })
    // Whole on the first reading, whatever was read of the page before.
    expect(ax.get).toHaveBeenLastCalledWith('state', { disableDiffing: true })
    expect(written.at(-1)).toBe('0 web area')
    await tab.getAXState()
    expect(ax.get).toHaveBeenLastCalledWith('state', { disableDiffing: undefined })
    expect(await tab.getAXStateAndScreenshot({ emit: false })).toEqual({ state: '0 web area', screenshot: shot })

    await tab.click(12, { key: 'shift' })
    await tab.typeText(null, 'x')
    await tab.paste(3, '# x', { format: 'md' })
    expect(ax.click).toHaveBeenCalledWith(12, { key: 'shift' })
    expect(ax.typeText).toHaveBeenCalledWith(null, 'x')
    expect(ax.paste).toHaveBeenCalledWith(3, '# x', { format: 'md' })
  })

  it('repeats the whole page after the documentation is shown again', async () => {
    const { browser, cua } = withBrowsers()
    const get = vi.fn(async () => '0 web area')
    const inner = await browser.tabs.get('1')
    browser.tabs.get = async () => ({ ...inner, ax: { get } }) as never
    const tab = await cua.getTab!('1', { browser: 'extension' })
    await cua.rewriteDocumentation()
    await tab.getAXState()
    expect(get).toHaveBeenLastCalledWith('state', { disableDiffing: true })
    await tab.getAXState()
    expect(get).toHaveBeenLastCalledWith('state', { disableDiffing: undefined })
  })

  it('is found by id or URL, and taken over when the user opened it', async () => {
    const { browser, cua } = withBrowsers()
    expect((await cua.getTab!('1', { browser: 'extension' })).id).toBe('1')
    expect(browser.user.claimTab).not.toHaveBeenCalled()
    expect((await cua.getTab!('2', { browser: 'extension' })).id).toBe('claimed-2')
    expect((await cua.getTab!({ url: 'https://one.example' }, { browser: 'extension' })).id).toBe('1')
    await expect(cua.getTab!({ url: 'https://two.example/' }, { browser: 'extension' })).rejects.toThrow(/Several tabs/)
    await expect(cua.getTab!({ url: 'https://none.example/' }, { browser: 'extension' })).rejects.toThrow(/No such tab/)
    await expect(cua.getTab!({ url: 'https://one.example' })).rejects.toThrow(/needs the browser/)
  })

  it('connects to a browser once, whichever name it goes by', async () => {
    const { browsers, cua } = withBrowsers()
    await cua.getBrowser!({ id: 'extension' })
    await cua.createBrowserTab!('extension-1')
    await cua.listTabs!({ browser: 'extension' })
    expect(browsers.get).toHaveBeenCalledTimes(1)
  })

  it('lists a tab once when both the session and the user have it', async () => {
    const { cua } = withBrowsers()
    const tabs = await cua.listTabs!()
    expect(tabs.map((tab) => tab.id)).toEqual(['1', '2', '3'])
    expect(tabs[0]).toMatchObject({ browserId: 'extension-1' })
  })
})

describe('the browsers a session was not given', () => {
  function onlyInApp() {
    const fake = fakeBrowsers()
    const cua = createCua({ computer: false, browsers: fake.browsers as unknown as SdkBrowsers, browserTypes: ['iab'] })
    return { ...fake, cua }
  }

  it('are not listed, and neither are their tabs', async () => {
    const { browsers, cua } = onlyInApp()
    expect(await cua.getState()).toMatchObject({ browsers: [] })
    expect(await cua.listBrowsers!()).toEqual([])
    expect(await cua.listTabs!()).toEqual([])
    expect(browsers.get).not.toHaveBeenCalled()
  })

  it('cannot be selected by any of their names, or as the one for a URL', async () => {
    const { browsers, cua } = onlyInApp()
    for (const id of ['extension', 'chrome', 'extension-1']) {
      await expect(cua.createBrowserTab!(id, 'example.com')).rejects.toThrow(/Chrome control is disabled/)
      await expect(cua.getTab!('1', { browser: id })).rejects.toThrow(/Chrome control is disabled/)
      await expect(cua.listTabs!({ browser: id })).rejects.toThrow(/Chrome control is disabled/)
    }
    await expect(cua.getBrowser!({ url: 'https://one.example' })).rejects.toThrow(/No browser is available/)
    expect(browsers.get).not.toHaveBeenCalled()
  })
})

describe('reading a page', () => {
  it('waits for it to stop changing, and reads past a navigation', async () => {
    const { created, cua } = withBrowsers()
    const tab = await cua.createBrowserTab!('extension')
    const reads: Array<string | Error> = [
      new Error('Browser Use Playwright injected helper is missing'),
      'loading',
      'done',
      'done',
    ]
    created[0]!.playwright.domSnapshot = async () => {
      const next = reads.shift() ?? 'done'
      if (next instanceof Error) throw next
      return next
    }
    expect(await tab.getAXState()).toBe('done')
  })

  it('does not retry a failure that is not about navigating', async () => {
    const { created, cua } = withBrowsers()
    const tab = await cua.createBrowserTab!('extension')
    created[0]!.playwright.domSnapshot = async () => {
      throw new Error('navigation to this site was not approved')
    }
    await expect(tab.getAXState()).rejects.toThrow(/not approved/)
  })
})

describe('normalizeUrl', () => {
  it.each([
    ['example.com', 'https://example.com'],
    ['localhost:3000/a', 'http://localhost:3000/a'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
    ['http://example.com', 'http://example.com'],
    ['about:blank', 'about:blank'],
    ['localhost.example.com', 'https://localhost.example.com'],
  ])('%s', (input, url) => expect(normalizeUrl(input)).toBe(url))
})
