// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { channelUnreadKey } from '@/lib/channel-queries'
import { useChannelStore } from '@/stores/channel-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { SidebarChannelsGroup } from './SidebarChannelsGroup'

vi.mock('@/components/coordinator/Directory', () => ({
  useDirectoryMachines: () => ({ machines: [{ label: 'Home', online: true }] }),
}))

it('keeps the selected, unread and waiting channels visible beyond the three newest', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = new QueryClient()
  const prev = useChannelStore.getState()
  const ui = useCoordinatorUiStore.getState()
  const host = document.createElement('div')
  const root = createRoot(host)
  useChannelStore.setState({
    loadChannels: vi.fn().mockResolvedValue(undefined),
    channels: Array.from({ length: 8 }, (_, i) => ({
      id: i + 1,
      projectId: null,
      name: 'room-' + (i + 1),
      description: '',
      createdAt: i,
    })),
  })
  useNavigationStore.getState().showMain({ kind: 'board', view: 'channels', channelId: 1 })
  client.setQueryData(channelUnreadKey, [
    { channelId: 2, unread: 5, threads: {} },
    { channelId: 3, unread: 0, threads: { 4: 1 } },
    { channelId: 4, unread: 0, threads: {}, attention: 2 },
  ])
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <SidebarChannelsGroup onNavigate={vi.fn()} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    expect(host.textContent?.match(/room-\d/g)).toEqual([
      'room-8',
      'room-7',
      'room-6',
      'room-4',
      'room-3',
      'room-2',
      'room-1',
    ])
    expect(host.querySelector('[aria-current]')?.textContent).toBe('room-1')
    expect(host.querySelector('[aria-label="Unread"]')).toBeTruthy()
    expect(host.textContent).toContain('room-25')
    await act(async () => ui.setGroupCollapsed('channels', true))
    expect(host.textContent).toBe('Channels2')
  } finally {
    await act(async () => root.unmount())
    useChannelStore.setState(prev)
    useCoordinatorUiStore.setState(ui)
    useNavigationStore.getState().showWorkbench()
    client.clear()
    vi.unstubAllGlobals()
  }
})
