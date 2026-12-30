// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { appCatalog, useLocalAppCatalog } from '@/lib/mcp-app-queries'
import { AppsView } from './AppsNav'

vi.mock('./AppEntry', () => ({ AppEntry: () => <div>Opened app</div> }))

it('keeps the Apps page local and hides cached app entries in remote contexts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = new QueryClient()
  const rootElement = document.createElement('div')
  const root = createRoot(rootElement)
  const entry = { type: 'global', tool: 'diagram', uri: 'ui://drawio/app.html' } as const
  const app = {
    id: 'drawio',
    title: 'Local diagram',
    description: 'Draw and edit diagrams.',
    mount: 'drawio',
    entrypoints: [entry],
    tools: [],
    resources: [entry.uri],
    displayModes: {},
    capabilities: {},
    declaresApp: true,
    hasSettings: false,
    hasMentions: false,
  }
  client.setQueryData(appCatalog().queryKey, [app])
  client.setQueryData(appCatalog('air').queryKey, [{ ...app, title: 'Remote diagram' }])
  function Entries({ nodeId }: { nodeId?: string }) {
    const apps = useLocalAppCatalog(nodeId, true)
    return <output>{apps?.length ?? 0}</output>
  }
  const render = (nodeId?: string) =>
    act(async () => {
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <AppsView selection={nodeId ? { ...entry, id: app.id, title: 'Remote diagram', nodeId } : undefined} />
            <Entries nodeId={nodeId} />
          </QueryClientProvider>
        </IntlProvider>,
      )
    })
  try {
    await render()
    expect(rootElement.querySelector('output')?.textContent).toBe('1')
    await render('air')
    expect(rootElement.querySelector('output')?.textContent).toBe('0')
    expect(rootElement.querySelector('[data-testid="machine-target"]')).toBeNull()
    expect(rootElement.textContent).toContain('Local diagram')
    expect(rootElement.textContent).toContain('Draw and edit diagrams.')
    expect(rootElement.textContent).not.toMatch(/Remote diagram|Opened app/)
  } finally {
    act(() => root.unmount())
    client.clear()
    vi.unstubAllGlobals()
  }
})
