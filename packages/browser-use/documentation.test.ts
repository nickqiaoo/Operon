// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  BROWSER_DOCUMENTATION,
  Browser,
  CuaApi,
  DomCuaApi,
  FrameLocator,
  Locator,
  PlaywrightApi,
  Tab,
  Tabs,
  setupBrowserRuntime,
} from './sdk/index.ts'
import { buildBrowserDocumentation } from './sdk/documentation.ts'

const prototypeMethods = (value: { prototype: object }): string[] =>
  Object.getOwnPropertyNames(value.prototype).filter((name) => name !== 'constructor')

describe('Browser documentation and public API stay aligned', () => {
  it('documents the current return shapes, and no confirmation policy of its own', async () => {
    const browser = new Browser({
      conn: {
        sendSessionRequest: async () => ({}),
        onCdpEvent: () => () => {},
        onDownloadChange: () => () => {},
        close: () => {},
      },
      socketPath: '/tmp/browser.sock',
      info: {
        id: 'iab',
        name: 'Operon',
        type: 'iab',
        capabilities: {},
        apiSupportOverrides: {
          'BrowserUser.claimTab': true,
          'Tabs.content': true,
          'Tab.markDeliverable': true,
          'Tab.markHandoff': true,
          'Tabs.finalize': true,
        },
      },
    } as never)
    const documentation = await browser.documentation()
    expect(documentation).toContain('id: string')
    expect(documentation).toContain('Uint8Array')
    expect(documentation).toContain('read-only page scope')
    // When to ask the user is said once, by the `cua` documentation.
    expect(documentation).not.toMatch(/Browser Safety|Confirmations Policy|`confirmations`/)
    // One way to read and act on a page, and one way to keep a tab.
    expect(documentation).toContain('# Reading and Operating a Page')
    expect(documentation).toContain('- `playwright` — ')
    expect(documentation).not.toContain('## Snapshot Discipline')
    expect(documentation).toContain('tab.markDeliverable()')
    expect(documentation).not.toContain('finalize')
    expect(documentation).not.toContain('data URL')
    expect(documentation).not.toContain('tabId')
    expect(documentation).not.toContain('ariaSnapshot')
    expect(documentation).not.toContain('getByAltText')
    expect(documentation).not.toContain('getByTitle')
  })

  it('describes a tab that has no element numbers by its locators', async () => {
    const documentation = await buildBrowserDocumentation({
      browserId: 'mcpapps',
      browserName: 'Operon',
      browserType: 'mcpapps',
    })
    expect(documentation).toContain('## Snapshot Discipline')
    expect(documentation).not.toContain('# Reading and Operating a Page')
    expect(documentation).not.toContain('## AXAPI')
    expect(documentation).not.toContain('markDeliverable')
  })

  it('contains every vendor-compatible top-level method', () => {
    const expected = new Map<{ prototype: object; name: string }, string[]>([
      [Browser, ['documentation', 'nameSession']],
      [Tabs, ['content', 'finalize', 'get', 'list', 'new', 'selected']],
      [Tab, ['back', 'close', 'forward', 'getJsDialog', 'goto', 'reload', 'screenshot', 'title', 'url']],
      [
        PlaywrightApi,
        [
          'domSnapshot',
          'evaluate',
          'expectNavigation',
          'frameLocator',
          'getByLabel',
          'getByPlaceholder',
          'getByRole',
          'getByTestId',
          'getByText',
          'locator',
          'waitForEvent',
          'waitForLoadState',
          'waitForTimeout',
          'waitForURL',
        ],
      ],
      [
        FrameLocator,
        ['frameLocator', 'getByLabel', 'getByPlaceholder', 'getByRole', 'getByTestId', 'getByText', 'locator'],
      ],
      [CuaApi, ['click', 'double_click', 'drag', 'keypress', 'move', 'scroll', 'type']],
      [DomCuaApi, ['click', 'double_click', 'get_visible_dom', 'keypress', 'scroll', 'type']],
      [
        Locator,
        [
          'all',
          'allTextContents',
          'and',
          'check',
          'click',
          'count',
          'dblclick',
          'downloadMedia',
          'evaluate',
          'fill',
          'filter',
          'first',
          'getAttribute',
          'getByLabel',
          'getByPlaceholder',
          'getByRole',
          'getByTestId',
          'getByText',
          'innerText',
          'isEnabled',
          'isVisible',
          'last',
          'locator',
          'nth',
          'or',
          'press',
          'selectOption',
          'setChecked',
          'textContent',
          'type',
          'uncheck',
          'waitFor',
        ],
      ],
    ])
    for (const [surface, methods] of expected) {
      const actual = prototypeMethods(surface)
      for (const method of methods) {
        expect(actual, `${surface.name}.${method}`).toContain(method)
        // Superseded by marking tabs, and kept for code written before.
        if (method === 'finalize') expect(BROWSER_DOCUMENTATION).not.toContain(method)
        else expect(BROWSER_DOCUMENTATION, `documentation should mention ${method}`).toContain(method)
      }
    }
  })

  it('does not expose TypeScript-private helper methods on model-facing prototypes', () => {
    const forbidden = [
      'evaluateInternal',
      'evaluateIn',
      'retryUntil',
      'resolveBox',
      'pointFor',
      'oopifOriginInMainFrame',
      'scoped',
      'state',
    ]
    for (const surface of [Locator, FrameLocator]) {
      const actual = prototypeMethods(surface)
      for (const method of forbidden) expect(actual).not.toContain(method)
    }
  })

  it('exposes packaged lookup documents but rejects traversal and excluded capabilities', async () => {
    const globals: Record<string, unknown> = {}
    await setupBrowserRuntime({ globals })
    const documentation = (
      globals.agent as {
        documentation: { get(name: string): Promise<string> }
      }
    ).documentation
    await expect(documentation.get('file-uploads')).resolves.toContain('filechooser')
    await expect(documentation.get('confirmations')).rejects.toThrow(/not found/i)
    await expect(documentation.get('../api')).rejects.toThrow(/Invalid browser documentation name/)
    await expect(documentation.get('capabilities/tab/browserAuth')).rejects.toThrow(/not found/i)
    await expect(documentation.get('capabilities/tab/webmcp')).resolves.toContain('# Tab Capability: webmcp')
  })
})
