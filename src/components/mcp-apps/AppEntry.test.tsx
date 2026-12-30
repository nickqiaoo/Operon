// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { beforeEach, expect, it, vi } from 'vitest'
import { AppEntry } from './AppEntry'

const mocks = vi.hoisted(() => ({ exists: false, csp: {}, call: vi.fn(async () => ({ content: [] })) }))
vi.mock('./McpAppFrame', () => ({ default: () => <div>app view</div> }))
vi.mock('@/lib/mcp-app-queries', async (original) => ({
  ...(await original<typeof import('@/lib/mcp-app-queries')>()),
  appResource: () => ({ queryKey: ['resource'], queryFn: async () => ({ html: '', grant: 'g', csp: mocks.csp }) }),
  appCatalog: () => ({ queryKey: ['catalog'], queryFn: async () => [] }),
  statAppFile: async () => ({ exists: mocks.exists, etag: null, writable: true }),
  callAppTool: mocks.call,
}))

beforeEach(() => mocks.call.mockClear())

it('says a file is missing instead of opening the app on its home page, and opens it once it is back', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const box = document.createElement('div')
  const root = createRoot(box)
  const selection = { id: 'drawio', title: 'draw.io', tool: 'diagram_file', uri: 'ui://drawio/library' }
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <QueryClientProvider client={new QueryClient()}>
          <AppEntry location="file" selection={selection} filePath="/tmp/gone.drawio" />
        </QueryClientProvider>
      </IntlProvider>,
    ),
  )
  await vi.waitFor(() => act(async () => expect(box.textContent).toContain('File not found')))
  expect(mocks.call).not.toHaveBeenCalled()
  mocks.exists = true
  await vi.waitFor(() => act(async () => expect(box.textContent).toBe('app view')), { timeout: 4000 })
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('does not start an app in a browser when it needs a program on the computer', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.csp = { allowLoopback: true }
  const box = document.createElement('div')
  const root = createRoot(box)
  const selection = { id: 'oa', title: 'Open Artifacts', tool: 'home', uri: 'ui://oa/home' }
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <QueryClientProvider client={new QueryClient()}>
          <AppEntry location="global" selection={selection} />
        </QueryClientProvider>
      </IntlProvider>,
    ),
  )
  await vi.waitFor(() =>
    act(async () => expect(box.textContent).toContain('Open Artifacts only opens in the desktop app')),
  )
  expect(mocks.call).not.toHaveBeenCalled()
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
