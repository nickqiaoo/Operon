// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import type { ActiveEntry } from '@/lib/active-conversations'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useDesktopFocus } from '@/lib/active-focus'
import * as native from '@/lib/native'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { MobileFocus } from './MobileFocus'
import { MobileHeaderContext, type MobileHeaderShell } from './MobileHeader'
import { isMobileTab, MOBILE_TABS, MobileTabBar } from './MobileTabBar'

const app = vi.hoisted(() => ({
  addListener:
    vi.fn<(_event: string, listener: (state: { isActive: boolean }) => void) => Promise<{ remove: () => void }>>(),
}))
vi.mock('@capacitor/app', () => ({ App: app }))

vi.mock('@/lib/delegation-queries', () => ({
  delegationMachinesQuery: () => ({ queryKey: ['machines'], queryFn: async () => ({ machines: [] }) }),
}))
vi.mock('@/components/active/ActiveConversations', () => ({
  AgentIcon: ({ entry, size }: { entry: ActiveEntry; size: number }) => (
    <span data-bot={entry.botId} data-size={size} />
  ),
  activeEntryTitle: (row: ActiveEntry) => row.title,
  useLocationLabel: () => () => 'main',
}))
vi.mock('@/components/active/FocusApproval', () => ({
  FocusApproval: ({ entry }: { entry: ActiveEntry }) => <span>Review on {entry.machine}</span>,
}))
vi.mock('@/stores/chat-pending-input-store', () => ({
  useChatPendingInputStore: () =>
    new Map([
      ['air:7', [{}]],
      ['offline:7', [{}]],
    ]),
}))
const history = vi.hoisted(() =>
  vi.fn(() => ({
    items: [
      { id: 7, title: 'Local duplicate', updatedAt: 1 },
      { id: 10, title: 'Older chat', updatedAt: 1 },
    ],
    isInitialLoading: false,
    isError: false,
    refresh: vi.fn(),
  })),
)
vi.mock('@/lib/chat-queries', () => ({ useChatHistoryList: history }))
const refreshAccountUsage = vi.hoisted(() => vi.fn())
vi.mock('@/components/app-shell/useAccountUsage', () => ({ refreshAccountUsage }))
vi.mock('./MobileUsageStrip', () => ({ MobileUsageStrip: () => null }))
vi.mock('./MobilePullReminder', () => ({ MobilePullReminder: () => null }))

it('keeps same-number chats separate, hides offline actions and deduplicates history on its own machine', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const local: ActiveEntry = {
    group: 'running',
    key: 'chat:7',
    chatId: 7,
    machine: 'Studio',
    title: 'Build',
    at: Date.now(),
    workspaceId: 1,
    projectId: 1,
  }
  const air: ActiveEntry = {
    ...local,
    key: 'air/chat:7',
    nodeId: 'air',
    machine: 'Air',
    group: 'needs',
    title: 'Tests',
  }
  const offline: ActiveEntry = { ...air, key: 'offline/chat:7', nodeId: 'offline', machine: 'Mini', offline: true }
  const stale: ActiveEntry = {
    ...local,
    key: 'offline/chat:8',
    nodeId: 'offline',
    machine: 'Mini',
    chatId: 8,
    title: 'Last seen working',
    offline: true,
  }
  const unread: ActiveEntry = { ...local, group: 'done', key: 'chat:9', chatId: 9, title: 'Results' }
  const recent: ActiveEntry = { ...air, group: 'recent', key: 'air/chat:10', chatId: 10, title: 'Remote history' }
  const focus = {
    host: 'Studio',
    rows: [recent, unread, local, stale, air, offline],
    multiple: true,
    hasMore: false,
    loading: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  }
  const onOpen = vi.fn()
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileFocus
            focus={focus}
            onOpen={onOpen}
            onAccount={vi.fn()}
            onBoard={vi.fn()}
            onPulls={vi.fn()}
            onNewChat={vi.fn()}
          />
        </IntlProvider>,
      ),
    )
    expect(container.textContent).toContain('Review on Air')
    expect(container.textContent).not.toContain('Review on Mini')
    expect(Array.from(container.querySelectorAll('h2'), (h) => h.textContent)).toEqual([
      'Needs you · 2',
      'Working · 2',
      'Unread · 1',
      'Recent',
    ])
    // Only what is known to be working moves: an offline machine's row is from its last sync.
    expect(Array.from(container.querySelectorAll('.shimmer'), (title) => title.textContent)).toEqual(['Build'])
    expect(container.querySelectorAll('[aria-label=Running]')).toHaveLength(1)
    expect(container.textContent!.indexOf('Remote history')).toBeLessThan(container.textContent!.indexOf('Older chat'))
    expect(container.textContent).toContain('Air · main')
    const buttons = Array.from(container.querySelectorAll('button'))
    buttons.find((b) => b.textContent?.includes('Mini'))!.click()
    expect(onOpen).not.toHaveBeenCalled()
    buttons.find((b) => b.textContent?.includes('Air'))!.click()
    expect(onOpen).toHaveBeenCalledWith(air)
    buttons.find((b) => b.textContent?.includes('Older chat'))!.click()
    expect(onOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ machine: 'Studio', chatId: 10, fromHistory: true }),
    )
    expect(container.textContent).toContain('Older chat')
    expect(container.textContent).not.toContain('Local duplicate')
    expect(container.textContent).toContain('Build')
    expect(container.textContent).toContain('Air')
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows conversation loading during routing and preserves the list when cancelled', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const focus = {
    host: 'Studio',
    rows: [],
    multiple: false,
    hasMore: false,
    loading: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  }
  const render = (opening: boolean) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileFocus
            opening={opening}
            focus={focus}
            onOpen={vi.fn()}
            onAccount={vi.fn()}
            onBoard={vi.fn()}
            onPulls={vi.fn()}
            onNewChat={vi.fn()}
          />
        </IntlProvider>,
      ),
    )
  try {
    await render(false)
    const list = container.querySelector('.overflow-y-auto')!
    await render(true)
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading conversation…')
    expect(list.hasAttribute('inert')).toBe(true)
    await render(false)
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('.overflow-y-auto')).toBe(list)
    expect(list.hasAttribute('inert')).toBe(false)
  } finally {
    await act(async () => root.unmount())
  }
})

it('renders the same five navigation targets on Web and native shells', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const change = vi.fn()
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileTabBar active="projects" onChange={change} pending={1} />
        </IntlProvider>,
      ),
    )
    expect(MOBILE_TABS).toEqual(['focus', 'chats', 'projects', 'bots', 'channel'])
    expect(['assistant', 'changes', 'more'].some(isMobileTab)).toBe(false)
    const buttons = Array.from(container.querySelectorAll('button'))
    expect(buttons.map((b) => b.textContent)).toEqual(['Focus', 'Chats', 'Projects', 'Bots', 'Channels'])
    expect(container.querySelector('[aria-current="page"]')?.textContent).toBe('Projects')
    buttons[3].click()
    expect(change).toHaveBeenCalledWith('bots')
  } finally {
    await act(async () => root.unmount())
  }
})

it('publishes the native Focus controls only while its tab is visible', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const focus = {
    host: 'Studio',
    rows: [],
    multiple: false,
    hasMore: false,
    loading: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  }
  const onAccount = vi.fn()
  const onBoard = vi.fn()
  const onPulls = vi.fn()
  const publishHeader = vi.fn<MobileHeaderShell['publishHeader']>()
  const clearHeader = vi.fn()
  const shell: MobileHeaderShell = {
    native: true,
    nativeRootHeaders: true,
    topInset: '0px',
    barHeight: 44,
    tabBarOverlay: 0,
    projectName: null,
    workspaceName: null,
    openContext: vi.fn(),
    bell: null,
    publishHeader,
    clearHeader,
  }
  const render = (active: boolean) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileHeaderContext.Provider value={shell}>
            <MobileFocus
              active={active}
              focus={focus}
              onOpen={vi.fn()}
              onAccount={onAccount}
              onBoard={onBoard}
              onPulls={onPulls}
              onNewChat={vi.fn()}
            />
          </MobileHeaderContext.Provider>
        </IntlProvider>,
      ),
    )
  try {
    await render(false)
    expect(publishHeader).not.toHaveBeenCalled()
    await render(true)
    const list = container.querySelector<HTMLElement>('.overflow-y-auto')!
    expect(list.parentElement?.style.paddingTop).toBe('')
    expect(list.style.paddingTop).toContain('44px')
    const [owner, spec] = publishHeader.mock.calls[0]
    expect(spec.actions?.map((action) => action.symbol)).toEqual([
      'GitPullRequest',
      'square.grid.2x2',
      'person.crop.circle',
    ])
    spec.actions?.[0].onClick()
    expect(onPulls).toHaveBeenCalledOnce()
    expect(onBoard).not.toHaveBeenCalled()
    spec.actions?.[1].onClick()
    expect(onBoard).toHaveBeenCalledOnce()
    expect(onAccount).not.toHaveBeenCalled()
    spec.actions?.[2].onClick()
    expect(onAccount).toHaveBeenCalledOnce()
    expect(spec.title).toBe('Focus')
    expect(spec.segments).toBeUndefined()
    expect(container.querySelector('h2')?.textContent).toBe('Recent')
    expect(container.textContent).not.toContain('Nothing waiting on you')
    await render(false)
    expect(clearHeader).toHaveBeenCalledWith(owner)
    await render(true)
    expect(publishHeader.mock.calls.at(-1)?.[1].title).toBe('Focus')
  } finally {
    await act(async () => root.unmount())
  }
})

it('offers a new chat only after history loads successfully with no conversations', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const focus = {
    host: 'Studio',
    rows: [],
    multiple: false,
    hasMore: false,
    loading: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  }
  const onNewChat = vi.fn()
  const render = async (isInitialLoading: boolean, isError: boolean) => {
    history.mockReturnValueOnce({ items: [], isInitialLoading, isError, refresh: vi.fn() })
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileFocus
            focus={focus}
            onOpen={vi.fn()}
            onAccount={vi.fn()}
            onBoard={vi.fn()}
            onPulls={vi.fn()}
            onNewChat={onNewChat}
          />
        </IntlProvider>,
      ),
    )
  }
  try {
    await render(true, false)
    expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading…')
    expect(container.textContent).not.toContain('New chat')
    await render(false, true)
    expect(container.textContent).toContain('Try again')
    expect(container.textContent).not.toContain('New chat')
    await render(false, false)
    expect(container.querySelector('h2')).toBeNull()
    Array.from(container.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('New chat'))!
      .click()
    expect(onNewChat).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
  }
})

it('refreshes Focus and paged history together only after a full pull at the top', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const focus = {
    host: 'Studio',
    rows: [],
    multiple: false,
    hasMore: false,
    loading: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  }
  const refresh = vi.fn()
  history.mockReturnValueOnce({ items: [], isInitialLoading: false, isError: false, refresh })
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileFocus
            focus={focus}
            onOpen={vi.fn()}
            onAccount={vi.fn()}
            onBoard={vi.fn()}
            onPulls={vi.fn()}
            onNewChat={vi.fn()}
          />
        </IntlProvider>,
      ),
    )
    const list = container.querySelector('.overflow-y-auto')!
    const pull = (distance: number) =>
      act(async () => {
        const touch = (clientY: number) => [{ clientX: 10, clientY } as Touch]
        list.dispatchEvent(new TouchEvent('touchstart', { touches: touch(0) }))
        list.dispatchEvent(new TouchEvent('touchmove', { touches: touch(distance) }))
        list.dispatchEvent(new TouchEvent('touchend'))
      })
    list.scrollTop = 40
    await pull(160)
    list.scrollTop = 0
    await pull(40)
    expect(focus.refresh).not.toHaveBeenCalled()
    refreshAccountUsage.mockClear()
    await pull(160)
    expect(refreshAccountUsage).toHaveBeenCalledOnce()
    expect(focus.refresh).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Refreshing…')
  } finally {
    await act(async () => root.unmount())
  }
})

it('refreshes the visible Focus list once after a long absence, including native-only resumes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const now = vi.spyOn(Date, 'now')
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  vi.spyOn(native, 'isNativeApp').mockReturnValue(true)
  const remove = vi.fn()
  app.addListener.mockResolvedValue({ remove })
  const host = document.createElement('div')
  const root = createRoot(host)
  const focus = {
    host: 'Studio',
    rows: [],
    multiple: false,
    hasMore: false,
    loading: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
  }
  const refresh = vi.fn()
  const render = (active: boolean) => {
    history.mockReturnValueOnce({ items: [], isInitialLoading: false, isError: false, refresh })
    return act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileFocus
            active={active}
            focus={focus}
            onOpen={vi.fn()}
            onAccount={vi.fn()}
            onBoard={vi.fn()}
            onPulls={vi.fn()}
            onNewChat={vi.fn()}
          />
        </IntlProvider>,
      ),
    )
  }
  const page = (visible: boolean) => {
    visibility.mockReturnValue(visible ? 'visible' : 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  }
  try {
    await render(true)
    const list = host.querySelector('.overflow-y-auto')!
    list.scrollTop = 300
    now.mockReturnValue(1000)
    page(false)
    now.mockReturnValue(1500)
    page(true)
    expect(focus.refresh).not.toHaveBeenCalled()
    page(false)
    now.mockReturnValue(120_000)
    page(true)
    expect(focus.refresh).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledOnce()
    expect(app.addListener).toHaveBeenCalledWith('appStateChange', expect.any(Function))
    const change = app.addListener.mock.calls[0][1]
    change({ isActive: false })
    now.mockReturnValue(240_000)
    change({ isActive: true })
    expect(focus.refresh).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenCalledTimes(2)
    change({ isActive: false })
    page(false)
    now.mockReturnValue(360_000)
    page(true)
    change({ isActive: true })
    expect(focus.refresh).toHaveBeenCalledTimes(3)
    expect(refresh).toHaveBeenCalledTimes(3)
    expect(host.querySelector('.overflow-y-auto')?.scrollTop).toBe(300)
    await render(false)
    page(false)
    now.mockReturnValue(480_000)
    page(true)
    expect(focus.refresh).toHaveBeenCalledTimes(3)
    expect(remove).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it('shows running bot and project threads without history and removes them when they stop', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const client = new QueryClient()
  const runs = useChatRunningStore.getState()
  function Screen() {
    const focus = useDesktopFocus([])
    return (
      <MobileFocus
        focus={focus}
        onOpen={vi.fn()}
        onAccount={vi.fn()}
        onBoard={vi.fn()}
        onPulls={vi.fn()}
        onNewChat={vi.fn()}
      />
    )
  }
  try {
    runs.sync('local', [
      { chatId: 7, botId: 3, workTitle: 'Astra' },
      { chatId: 8, workTitle: 'Review PR' },
      { chatId: 9 },
    ])
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <Screen />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    expect(host.textContent).toContain('Working · 2')
    expect(host.querySelector('[data-bot="3"]')?.getAttribute('data-size')).toBe('26')
    expect(host.textContent).toContain('Astra')
    expect(host.textContent).toContain('Review PR')
    expect(host.textContent).not.toContain('Local duplicate')
    await act(async () => runs.set({ chatId: 8 }, false))
    expect(host.textContent).toContain('Working · 1')
    expect(host.textContent).not.toContain('Review PR')
  } finally {
    await act(async () => root.unmount())
    runs.sync('local', [])
    client.clear()
    vi.unstubAllGlobals()
  }
})
