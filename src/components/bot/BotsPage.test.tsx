// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNavigationStore } from '@/stores/navigation-store'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { BotsPage } from './BotsPage'
import { MobileHeaderContext, type MobileHeaderShell } from '@/components/mobile/MobileHeader'

const mocks = vi.hoisted(() => ({
  online: true,
  remote: vi.fn(),
  local: vi.fn(),
}))
vi.mock('@/components/project/RemoteMachineTrees', () => ({
  useThisMachine: () => ({ label: 'Studio', online: true }),
  useThisMachineLabel: () => 'Studio',
  useOtherMachines: () => [{ nodeId: 'air', online: mocks.online, label: 'Air' }],
}))
vi.mock('@/components/channel/AgentManageDialog', () => ({ AgentManageDialog: () => null }))
vi.mock('@/components/app-shell/TitlebarRow', () => ({ TitlebarRow: () => null }))
vi.mock('@/components/icons/ProviderLabel', () => ({ ProviderIcon: () => null }))
vi.mock('@/stores/channel-store', () => ({ useChannelStore: {} }))
vi.mock('@/lib/api', () => ({
  api: { agentList: mocks.local },
  apiFor: (nodeId: string) => {
    if (nodeId !== 'air') throw new Error('Unexpected node')
    return { agentList: mocks.remote }
  },
}))
vi.mock('@/lib/chat-status-events', () => ({ watchChatStatus: () => () => {} }))
vi.mock('@/lib/web-auth', () => ({}))

let host: HTMLDivElement
let root: Root
let client: QueryClient
const button = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
const render = async () =>
  act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <BotsPage />
        </IntlProvider>
      </QueryClientProvider>,
    )
  })
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.clearAllMocks()
  mocks.online = true
  const bot = { id: 7, name: 'Alex', model: 'gpt-6', provider: 'codex' }
  mocks.local.mockResolvedValue({ agents: [{ ...bot, instructions: 'Review' }] })
  mocks.remote.mockResolvedValue({ agents: [{ ...bot, instructions: 'Test' }] })
  useNavigationStore.getState().showMain({ kind: 'bots' })
  client = new QueryClient()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await render()
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  client.clear()
  useNavigationStore.getState().showWorkbench()
  useNavigationStore.getState().clearChatLatestRequest()
  vi.unstubAllGlobals()
})

it('distinguishes same-ID bots, filters by host and opens the remote chat on its own node', async () => {
  expect(button('bots-row-7')?.textContent).toContain('Studio')
  expect(button('bots-row-air-7')?.textContent).toContain('Air')
  const pin = button('bots-row-air-7')!
    .closest('li')!
    .querySelector<HTMLButtonElement>('[aria-label="Pin to sidebar"]')!
  await act(async () => pin.click())
  expect(useCoordinatorUiStore.getState().pinnedBots.air).toEqual([7])
  expect(pin.getAttribute('aria-pressed')).toBe('true')
  expect(button('bots-row-7')!.closest('li')!.querySelector('[aria-pressed="true"]')).toBeNull()
  await act(async () => pin.click())
  expect(useCoordinatorUiStore.getState().pinnedBots.air).toEqual([])
  const filter = button('bots-machine-filter')!
  expect(filter.textContent).toBe('All machines')
  await act(async () => {
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  })
  expect(filter.textContent).toBe('Air')
  expect(button('bots-row-7')).toBeNull()
  await act(async () => button('bots-row-air-7')!.click())
  expect(useNavigationStore.getState().main).toEqual({ kind: 'bot', botId: 7, nodeId: 'air' })
  expect(useNavigationStore.getState().latestChatRequest).toBeNull()
})

it('opens a bot at its newest message on a phone, where going back closed its chat', async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <BotsPage mobile />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => button('bots-row-air-7')!.click())
  const { main, latestChatRequest, showMain } = useNavigationStore.getState()
  expect(main).toEqual({ kind: 'bot', botId: 7, nodeId: 'air' })
  expect(latestChatRequest).toBe(main)
  // Coming back to it from a page over it is another visit, which did not ask.
  showMain({ kind: 'bot', botId: 7, nodeId: 'air' })
  expect(latestChatRequest).not.toBe(useNavigationStore.getState().main)
})

it('keeps offline rows visible without falling back to local actions', async () => {
  mocks.online = false
  await render()
  expect(button('bots-row-air-7')?.disabled).toBe(true)
  expect(host.textContent).not.toContain('Unavailable · Air')
  await act(async () =>
    button('bots-machine-filter')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })),
  )
  expect(host.textContent).toContain('Unavailable · Air')
  expect(button('bots-new')?.disabled).toBe(true)
  expect(button('bots-row-7')).toBeNull()
})

it('reorders bots on desktop only and leaves pinning to the row menu on mobile', async () => {
  const order = useCoordinatorUiStore.getState()
  try {
    act(() => order.setBotOrder(['air:7', 'local:7']))
    expect(host.textContent).toContain('Reset order')
    expect(host.querySelector('[data-testid^="bots-row-"]')).toBe(button('bots-row-air-7'))
    expect(host.querySelector('[aria-label="Reorder Alex"]')).toBeTruthy()
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <BotsPage mobile />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    expect(host.textContent).not.toContain('Reset order')
    expect(host.querySelector('[data-testid^="bots-row-"]')).toBe(button('bots-row-7'))
    expect(host.querySelector('[aria-label="Reorder Alex"]')).toBeNull()
    expect(host.querySelector('[aria-pressed]')).toBeNull()
    const more = button('bots-row-air-7')!.closest('li')!.querySelector('[aria-label="More for Alex"]')!
    await act(async () => {
      more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent)).toEqual(['Pin bot', 'Edit bot', 'Delete'])
    await act(async () => items[0].click())
    expect(useCoordinatorUiStore.getState().pinnedBots.air).toEqual([7])
    expect(host.querySelector('[aria-label="Pinned bots"]')?.textContent).toContain('Alex')
  } finally {
    act(() =>
      useCoordinatorUiStore.setState({
        botOrder: order.botOrder,
        pinnedBots: order.pinnedBots,
        pinOrder: order.pinOrder,
      }),
    )
  }
})

it('uses one native search field, machine menu and create action on iOS', async () => {
  const publishHeader = vi.fn<MobileHeaderShell['publishHeader']>()
  const shell: MobileHeaderShell = {
    native: true,
    nativeRootHeaders: true,
    topInset: '0px',
    barHeight: 44,
    tabBarOverlay: 83,
    projectName: null,
    workspaceName: null,
    openContext: vi.fn(),
    bell: null,
    publishHeader,
    clearHeader: vi.fn(),
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <MobileHeaderContext.Provider value={shell}>
            <BotsPage mobile />
          </MobileHeaderContext.Provider>
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  const header = () => publishHeader.mock.calls.at(-1)![1]
  const page = button('bots-page')!
  const list = page.querySelector<HTMLElement>('.overflow-auto')!
  expect(page.style.paddingTop).toBe('')
  expect(page.style.paddingBottom).toBe('')
  expect(list.style.paddingTop).toContain('44px')
  expect(list.style.paddingBottom).toBe('83px')
  expect(host.querySelector('input[type="search"]')).toBeNull()
  expect(button('bots-machine-filter')).toBeNull()
  expect(button('bots-new')).toBeNull()
  expect(header().actions?.map((a) => a.symbol)).toEqual(['plus'])
  await act(async () => header().search?.onChange('Test'))
  expect(button('bots-row-7')).toBeNull()
  expect(button('bots-row-air-7')).toBeTruthy()
  await act(async () => header().menu?.onSelect('air'))
  expect(header().menu?.nodes).toContainEqual(expect.objectContaining({ id: 'air', selected: true }))
  await act(async () => header().search?.onChange(''))
  expect(button('bots-row-7')).toBeNull()
})

it('shows live work and pending requests on mobile rows and pins for the owning machine', async () => {
  const runs = useChatRunningStore.getState()
  const pending = useChatPendingInputStore.getState()
  const chat = { nodeId: 'air', chatId: 3 }
  try {
    await act(async () => {
      useCoordinatorUiStore.setState({ pinnedBots: { air: [7] } })
      runs.sync('air', [
        { chatId: 3, botId: 7 },
        { chatId: 4, botId: 7 },
      ])
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <BotsPage mobile />
          </IntlProvider>
        </QueryClientProvider>,
      )
    })
    const pin = () => host.querySelector('[aria-label="Pinned bots"] [role="img"]')?.getAttribute('aria-label')
    expect(button('bots-row-7')?.textContent).not.toContain('Working')
    expect(button('bots-row-air-7')?.textContent).toContain('Working')
    expect(pin()).toBe('Working')
    await act(async () => pending.set(chat, [{ approvalId: '1', toolName: 'Read', requestedAt: 1, userFacing: true }]))
    expect(button('bots-row-air-7')?.textContent).toContain('Waiting for you')
    expect(pin()).toBe('Waiting for you')
    await act(async () => runs.set(chat, false))
    expect(pin()).toBe('Working')
    await act(async () => runs.sync('air', []))
    expect(pin()).toBeUndefined()
    expect(button('bots-row-air-7')?.textContent).not.toContain('Working')
  } finally {
    await act(async () => {
      runs.sync('air', [])
      pending.set(chat, [])
      useCoordinatorUiStore.setState({ pinnedBots: {} })
    })
  }
})
