// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { ChannelStoreContext, createChannelStore } from '@/stores/channel-store'
import { useProjectStore } from '@/stores/project-store'
import { ChannelList } from './ChannelList'

it('requires confirmation to archive and lets the user restore the channel', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const client = new QueryClient()
  const store = createChannelStore(undefined, client)
  const previous = useProjectStore.getState()
  useProjectStore.setState({
    projects: [{ id: 1, name: 'Test', rootPath: '/repo', createdAt: 0, updatedAt: 0, workspaces: [] }],
  })
  store.setState({ channels: [{ id: 4, name: 'design', description: '', projectId: 1, createdAt: 0 }] })
  vi.spyOn(api, 'channelUnreadList').mockResolvedValue({ channels: [] })
  const save = vi.spyOn(api, 'channelSetArchived').mockResolvedValue({ success: true })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const click = async (selector: string) => {
    await act(async () => document.querySelector<HTMLElement>(selector)!.click())
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <ChannelStoreContext.Provider value={store}>
              <ChannelList shown={false} />
            </ChannelStoreContext.Provider>
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    await click('[aria-label="Archive channel"]')
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Archive #design?')
    await click('[role=dialog] button:first-of-type')
    expect(save).not.toHaveBeenCalled()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await click('[aria-label="Archive channel"]')
    await click('[role=dialog] button:last-of-type')
    expect(save).toHaveBeenCalledWith(4, true)
    expect(host.querySelector('[data-archive]')).toBeNull()
    await click('summary')
    await click('[aria-label="Restore #design"]')
    expect(save).toHaveBeenCalledWith(4, false)
    expect(host.querySelector('[data-archive]')).toBeTruthy()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    useProjectStore.setState(previous)
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
