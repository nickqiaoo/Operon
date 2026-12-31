// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useChatReadOnlyReason } from '@/lib/chat-read-only'
import { ApiError } from '@/lib/api-client'
import { api, apiFor } from '@/lib/api'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useEditorStore } from '@/stores/editor-store'
import { selectCoordinatorTab } from '@/components/coordinator/CoordinatorPanels'
import { BotHomePage } from './BotHomePage'
import { PhonePanels } from '@/components/coordinator/PhonePanels'
import { MobileFilePreviewSheet } from '@/components/mobile/MobileFilePreviewSheet'
import { useMobileSwipeBack } from '@/hooks/useAndroidBackButton'

type SwipeEvent = { id: string; gesture: string; phase: 'begin' | 'cancel' | 'commit' }
const swipe = vi.hoisted(() => ({
  ios: false,
  target: vi.fn(async (_options: { id: string | null; preview?: boolean }) => {}),
  listener: undefined as ((event: SwipeEvent) => void) | undefined,
}))
vi.mock('@/lib/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/native')>()),
  nativePlatform: () => (swipe.ios ? 'ios' : 'web'),
  NativeShell: {
    setChatSwipeTarget: swipe.target,
    finishChatSwipe: async () => {},
    addListener: async (name: string, listener: (event: SwipeEvent) => void) => {
      if (name === 'chatSwipe') swipe.listener = listener
      return {
        remove: async () => {
          if (swipe.listener === listener) swipe.listener = undefined
        },
      }
    },
  },
}))
vi.mock('@/components/coordinator/CoordinatorPanels', () => ({
  CoordinatorPanel: ({ children }: { children: ReactNode }) => children,
  selectCoordinatorTab: vi.fn(),
}))
vi.mock('@/components/editor/ChatPanel', () => ({
  ChatPanel: function ChatPanel({
    chatId,
    conversationHeader,
    embeddedThread,
  }: {
    chatId: string
    conversationHeader?: ReactNode
    embeddedThread?: { chatId: number; isSubAgent?: boolean }
  }) {
    const reason = useChatReadOnlyReason(embeddedThread?.chatId)
    return (
      <div data-chat={chatId} data-dispatched={embeddedThread?.isSubAgent}>
        {conversationHeader}
        {reason}
      </div>
    )
  },
}))
vi.mock('@/components/workspace-browser/FilePreviewPane', () => ({ FilePreviewPane: () => null }))
vi.mock('@/components/channel/AgentManageDialog', () => ({ AgentManageDialog: () => null }))
vi.mock('@/components/app-shell/TitlebarRow', () => ({
  TitlebarRow: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/components/app-shell/TopBarControlsReserve', () => ({ TopBarControlsReserve: () => null }))
vi.mock('@/lib/coordinator-events', () => ({
  ensureCoordinatorEvents: () => {},
  projectsPollInterval: () => false,
  workPollInterval: () => false,
}))

const air = 'a'.repeat(32)
const remote = apiFor(air)
const owner = { kind: 'bot', botId: 7 } as const
const home = { title: 'Remote', ref: { nodeId: air, chatId: 12, owner }, cwd: '/remote', git: false }
const bot = {
  id: 7,
  name: 'Alex',
  provider: 'codex',
  model: 'gpt-6',
  instructions: 'Test',
  canDelegate: false,
  env: [],
  createdAt: 1,
  permissionMode: '',
  thinkingLevel: '',
}
const heartbeat = { enabled: false, intervalMinutes: 30, prompt: 'Check', revision: 2 }
let host: HTMLDivElement
let client: QueryClient
let root: Root
const get = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 4))
  })
}
// A busy machine takes longer than a fixed wait to draw the row.
const openWorker = async () => {
  for (let i = 0; i < 500 && !get('work-row-9'); i++) await settle()
  await act(async () => get('work-row-9')!.click())
}
const render = async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <BotHomePage active onOpenChat={vi.fn()} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  host = document.createElement('div')
  document.body.append(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(host)
  useNavigationStore.getState().showMain({ ...owner, nodeId: air })
  vi.spyOn(api, 'delegationMachines').mockResolvedValue({
    machines: [
      { nodeId: 'studio', label: 'Studio', online: true, current: true },
      { nodeId: air, label: 'Air', online: true, current: false, paired: true },
    ],
  })
  vi.spyOn(api, 'coordinatorOpen').mockRejectedValue(new Error('Unexpected local open'))
  vi.spyOn(api, 'saveBotHeartbeat').mockRejectedValue(new Error('Unexpected local write'))
  vi.spyOn(api, 'imProviderList').mockResolvedValue({ providers: [] })
  const account = {
    id: 1,
    source: 'telegram',
    instanceId: 'qa',
    agentId: bot.id,
    selfUserId: 'me',
    selfBotId: null,
    displayName: 'Air Telegram',
    connected: true,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    access: { shareMain: false, workspaces: false, diff: false, rooms: [] },
    pairing: { revision: 'r1', senderId: '111', displayName: 'Tester', confirmed: 1 },
  }
  vi.spyOn(remote, 'imProviderList').mockResolvedValue({
    providers: [account, { ...account, id: 2, agentId: 8, displayName: 'Other bot account' }],
  })
  vi.spyOn(remote, 'agentList').mockResolvedValue({ agents: [bot] })
  vi.spyOn(remote, 'coordinatorOpen').mockResolvedValue(home)
  vi.spyOn(remote, 'coordinatorWork').mockResolvedValue({
    items: [
      {
        chat: { nodeId: air, chatId: 9 },
        worker: 'private',
        state: 'completed',
        allowed: ['inspect'],
        title: 'Notes',
        observedAt: 1,
        sources: [],
      },
      {
        chat: { nodeId: air, chatId: 10 },
        state: 'idle',
        allowed: ['inspect'],
        title: 'Review',
        sourceLabel: 'Release',
        observedAt: 1,
        sources: [],
      },
    ],
    unavailableNodes: [],
  })
  vi.spyOn(remote, 'botOutputs').mockResolvedValue({ files: [], dir: '/remote/outputs' })
  vi.spyOn(remote, 'botHeartbeat').mockResolvedValue(heartbeat)
  vi.spyOn(remote, 'saveBotHeartbeat').mockResolvedValue({ ...heartbeat, enabled: true })
  vi.spyOn(remote, 'botSchedules').mockResolvedValue({ items: [] })
  vi.spyOn(remote, 'botChannels').mockResolvedValue({ items: [{ id: 1, name: 'Updates', projectId: 8 }] })
  vi.spyOn(remote, 'logicalProjectList').mockResolvedValue({ items: [] })
  vi.spyOn(remote, 'botSoul').mockResolvedValue({ text: 'Air soul', revision: 's' })
  vi.spyOn(remote, 'coordinatorMemory').mockResolvedValue({ text: 'Air memory', revision: 'm' })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  client.clear()
  useNavigationStore.getState().showWorkbench()
  useEditorStore.setState({ tabs: [], activeTabId: '' })
  swipe.ios = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('routes home, activity, records, profile, schedule and writes to the same remote bot', async () => {
  await render()
  await settle()
  await settle()
  expect(get('work-row-9')).toBeTruthy()
  expect(host.querySelector(`[data-chat="chat:${air}:12"]`)).toBeTruthy()
  expect(api.coordinatorOpen).not.toHaveBeenCalled()
  expect(get('bot-details')?.textContent).toContain('Review')
  expect(get('bot-edit')).toBeTruthy()
  expect(api.imProviderList).not.toHaveBeenCalled()
  expect(get('bot-connections')?.textContent).toContain('Air Telegram')
  expect(get('bot-connections')?.textContent).toContain('Separate chat')
  expect(get('bot-connections')?.textContent).not.toContain('Other bot account')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Pin to sidebar"]')!.click())
  expect(useCoordinatorUiStore.getState().pinnedBots[air]).toEqual([7])
  expect(useCoordinatorUiStore.getState().pinnedBots.local ?? []).toEqual([])
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Unpin from sidebar"]')!.click())
  for (const method of [
    'botOutputs',
    'botChannels',
    'botSoul',
    'botHeartbeat',
    'botSchedules',
    'coordinatorMemory',
  ] as const) {
    expect(remote[method]).toHaveBeenCalledWith(12)
  }
  expect(client.getQueryData(['coordinator', 'memory', 12, air])).toMatchObject({ text: 'Air memory' })
  expect(client.getQueryData(['coordinator', 'memory', 12])).toBeUndefined()
  await openWorker()
  expect(host.querySelector(`[data-chat="chat:${air}:9"]`)).toBeTruthy()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Heartbeat"][role="switch"]')!.click())
  await act(async () => host.querySelector<HTMLButtonElement>('form button[type=submit]')!.click())
  expect(remote.saveBotHeartbeat).toHaveBeenCalledWith(12, { ...heartbeat, enabled: true })
  expect(api.saveBotHeartbeat).not.toHaveBeenCalled()
  await act(async () =>
    Array.from(get('bot-details')!.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Updates'))!
      .click(),
  )
  expect(useNavigationStore.getState().main).toMatchObject({
    kind: 'board',
    view: 'channels',
    nodeId: air,
    channelId: 1,
  })
})

function PhoneBot({ preview, close }: { preview: boolean; close: () => void }) {
  useMobileSwipeBack()
  const [previewingThreads, setPreviewingThreads] = useState(false)
  return (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <PhonePanels.Provider
          value={{
            section: 'activity',
            native: swipe.ios,
            keyboardOpen: false,
            previewingThreads,
            setPreviewingThreads,
            select: vi.fn(),
            setTitle: vi.fn(),
          }}
        >
          <BotHomePage active onOpenChat={vi.fn()} />
        </PhonePanels.Provider>
        {preview && <MobileFilePreviewSheet preview={{ path: '/report.md', nonce: 1 }} rootPath="/" onClose={close} />}
      </IntlProvider>
    </QueryClientProvider>
  )
}

it('reveals Activity during an iOS worker swipe and keeps the worker mounted on cancellation', async () => {
  swipe.ios = true
  const close = vi.fn()
  const renderPhone = (preview: boolean) => act(async () => root.render(<PhoneBot preview={preview} close={close} />))
  await renderPhone(false)
  await settle()
  await settle()
  await openWorker()
  const worker = get('project-thread')
  const id = `chat:${air}:9`
  expect(swipe.target).toHaveBeenLastCalledWith({ id, preview: true })
  const phase = (gesture: string, phase: SwipeEvent['phase']) =>
    act(async () => swipe.listener?.({ id, gesture, phase }))
  await phase('first', 'begin')
  expect(worker?.classList.contains('hidden')).toBe(true)
  expect(get('bot-activity')?.classList.contains('hidden')).toBe(false)
  await phase('first', 'cancel')
  expect(get('project-thread')).toBe(worker)
  expect(worker?.classList.contains('hidden')).toBe(false)
  await renderPhone(true)
  // A sheet is no page: neither it nor what is under it is swiped away from the side.
  expect(swipe.target).toHaveBeenLastCalledWith({ id: null })
  await phase('late', 'begin')
  await phase('late', 'commit')
  expect(close).not.toHaveBeenCalled()
  expect(get('project-thread')).toBe(worker)
  await renderPhone(false)
  expect(swipe.target).toHaveBeenLastCalledWith({ id, preview: true })
  await phase('next', 'begin')
  await phase('next', 'commit')
  expect(get('project-thread')).toBeNull()
  expect(swipe.target).toHaveBeenLastCalledWith({ id: null })
})

it('swipes out of a file preview before leaving the worker conversation', async () => {
  const close = vi.fn()
  const renderPhone = (preview = false) => act(async () => root.render(<PhoneBot preview={preview} close={close} />))
  const drag = (from: number, dx: number, dy = 0) =>
    act(async () => {
      const start = { clientX: from, clientY: 50, identifier: 1 }
      const end = { ...start, clientX: from + dx, clientY: 50 + dy }
      for (const type of ['touchstart', 'touchmove', 'touchend']) {
        document.dispatchEvent(
          Object.assign(new Event(type, { cancelable: true }), {
            touches: type === 'touchstart' ? [start] : type === 'touchmove' ? [end] : [],
            changedTouches: [end],
          }),
        )
      }
    })
  await renderPhone()
  await settle()
  await settle()
  await openWorker()
  const worker = get('project-thread')
  expect(worker).toBeTruthy()
  await renderPhone(true)
  await drag(50, 150)
  await drag(2, 150, 200)
  await drag(2, 15)
  expect(close).not.toHaveBeenCalled()
  await drag(2, 150)
  expect(close).toHaveBeenCalledOnce()
  expect(get('project-thread')).toBe(worker)
  await renderPhone()
  await drag(2, 150)
  expect(get('project-thread')).toBeNull()
  expect(get('work-row-9')).toBeTruthy()
})

it('leaves an expanded worker on a phone to the title bar, without a second back row', async () => {
  useNavigationStore
    .getState()
    .showMain({ ...owner, nodeId: air, thread: { chatId: 9, title: 'Notes', providerId: 'codex' } })
  await act(async () => root.render(<PhoneBot preview={false} close={vi.fn()} />))
  await settle()
  const thread = get('expanded-thread')!
  expect(thread.querySelectorAll(`[data-chat="chat:${air}:9"]`)).toHaveLength(1)
  expect(get('header-coordinator-origin')).toBeNull()
  expect(thread.textContent).not.toContain('Notes')
})

it('expands a worker inside the same Bot without duplicating the chat or opening a repository tab', async () => {
  await render()
  await settle()
  await openWorker()
  await act(async () => get('project-thread-expand')!.click())
  expect(useNavigationStore.getState().main).toMatchObject({ ...owner, nodeId: air, thread: { chatId: 9 } })
  expect(get('expanded-thread')?.textContent).toContain('Notes')
  expect(host.querySelectorAll(`[data-chat="chat:${air}:9"]`)).toHaveLength(1)
  expect(useEditorStore.getState().findChatTab({ nodeId: air, chatId: 9 })).toBeUndefined()
  await act(async () => get('expanded-thread')!.querySelector('button')!.click())
  expect(get('expanded-thread')).toBeNull()
  expect(useNavigationStore.getState().main).toEqual({ ...owner, nodeId: air })
})

it('shows missed checks and repeat windows on the owning machine', async () => {
  vi.mocked(remote.botHeartbeat).mockResolvedValue({
    ...heartbeat,
    enabled: true,
    unchecked: [{ check: 'Errors', reason: 'Sign-in required' }],
  })
  vi.mocked(remote.botSchedules).mockResolvedValue({
    items: [
      {
        id: 3,
        name: 'Brief',
        prompt: 'Summarize',
        time: '08:00',
        days: [2],
        intervalMinutes: 45,
        endTime: '11:00',
        enabled: true,
        revision: 2,
        running: false,
      },
    ],
  })
  await render()
  await settle()
  await settle()
  expect(remote.coordinatorOpen).toHaveBeenCalledWith(owner, 'en')
  const panel = get('bot-schedules')?.textContent
  expect(panel).toContain('Errors · Sign-in required')
  expect(panel).toContain('08:00–11:00 · every 45 min')
})

it('saves quiet hours using the remote host clock even when checks are disabled', async () => {
  const quietHours = { enabled: true, start: '23:00', end: '08:00' }
  vi.mocked(remote.botHeartbeat).mockResolvedValue({ ...heartbeat, quietHours, timeZone: 'Asia/Taipei' })
  await render()
  await settle()
  await settle()
  expect(host.textContent).toContain('Asia/Taipei')
  const start = host.querySelector<HTMLInputElement>('[aria-label="Quiet hours start"]')!
  expect(start.value).toBe('23:00')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(start, '21:30')
    start.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => host.querySelector<HTMLButtonElement>('form button[type=submit]')!.click())
  expect(remote.saveBotHeartbeat).toHaveBeenCalledWith(12, {
    ...heartbeat,
    quietHours: { ...quietHours, start: '21:30' },
  })
  expect(api.saveBotHeartbeat).not.toHaveBeenCalled()
})

it('distinguishes an older host from a deleted bot and retries on that host', async () => {
  vi.mocked(remote.coordinatorOpen).mockRejectedValueOnce(new ApiError(404, '404 Not Found'))
  await render()
  await settle()
  await settle()
  expect(host.textContent).toContain('Alex')
  expect(host.textContent).toContain('Air')
  expect(host.textContent).toContain('doesn’t support bot chats')
  expect(host.textContent).not.toContain('no longer available')
  await act(async () => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click())
  await settle()
  expect(remote.coordinatorOpen).toHaveBeenCalledTimes(2)
  expect(api.coordinatorOpen).not.toHaveBeenCalled()
  expect(host.querySelector(`[data-chat="chat:${air}:12"]`)).toBeTruthy()
})

it('shows an unavailable bot when the host explicitly reports it missing', async () => {
  vi.mocked(remote.coordinatorOpen).mockRejectedValueOnce(new ApiError(404, 'Not found', 'bot_unavailable'))
  await render()
  await settle()
  expect(host.textContent).toContain('no longer available')
  expect(host.textContent).not.toContain('Update Operon')
})

it('rejects a home chat belonging to the wrong machine', async () => {
  vi.mocked(remote.coordinatorOpen).mockResolvedValueOnce({ ...home, ref: { ...home.ref, nodeId: 'studio' } })
  await render()
  await settle()
  expect(host.textContent).toContain('no longer available')
  expect(remote.coordinatorWork).not.toHaveBeenCalled()
  expect(host.querySelector('[data-chat]')).toBeNull()
})

it('drops the worker selection and heartbeat draft when switching to another bot with the same IDs', async () => {
  await render()
  await settle()
  await settle()
  expect(get('work-row-9')).toBeTruthy()
  await openWorker()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Heartbeat"][role="switch"]')!.click())
  expect(get('bot-schedules')?.querySelector('[aria-label="Edit checklist"]')).toBeTruthy()
  vi.mocked(api.coordinatorOpen).mockResolvedValue({ ...home, ref: { ...home.ref, nodeId: 'studio' } })
  vi.spyOn(api, 'agentList').mockResolvedValue({ agents: [{ ...bot, name: 'Studio Alex' }] })
  vi.spyOn(api, 'coordinatorWork').mockResolvedValue({
    items: [
      {
        chat: { nodeId: 'studio', chatId: 9 },
        worker: 'private',
        state: 'idle',
        allowed: ['inspect'],
        title: 'Local',
        observedAt: 1,
        sources: [],
      },
    ],
    unavailableNodes: [],
  })
  vi.spyOn(api, 'botHeartbeat').mockResolvedValue(heartbeat)
  vi.spyOn(api, 'botSchedules').mockResolvedValue({ items: [] })
  vi.spyOn(api, 'botChannels').mockResolvedValue({ items: [] })
  vi.spyOn(api, 'botOutputs').mockResolvedValue({ files: [], dir: '/local' })
  vi.spyOn(api, 'logicalProjectList').mockResolvedValue({ items: [] })
  vi.spyOn(api, 'botSoul').mockResolvedValue({ text: 'Local soul', revision: 'ls' })
  vi.spyOn(api, 'coordinatorMemory').mockResolvedValue({ text: 'Local memory', revision: 'lm' })
  // A warm cache keeps BotView mounted, so the machine part of each key matters.
  client.setQueryData(['bots', 'list'], [{ ...bot, name: 'Studio Alex' }])
  client.setQueryData(['coordinator', 'open', 'bot/7'], { ...home, ref: { ...home.ref, nodeId: 'studio' } })
  await act(async () => useNavigationStore.getState().showMain(owner))
  await settle()
  expect(get('work-row-9')?.textContent).toContain('Local')
  expect(get('bot-title')?.textContent).toBe('Studio Alex')
  expect(host.querySelector('[data-chat="chat:12"]')).toBeTruthy()
  expect(get('project-thread')).toBeNull()
  expect(get('bot-schedules')?.querySelector('[aria-label="Edit checklist"]')).toBeNull()
  expect(client.getQueryData(['coordinator', 'memory', 12])).toMatchObject({ text: 'Local memory' })
})

it('uses the avatar for background work, prioritizes waiting and keeps the name for details', async () => {
  await render()
  await settle()
  const key = ['coordinator', 'work', 12, air]
  const update = async (...states: string[]) => {
    await act(async () => {
      client.setQueryData(key, {
        items: states.map((state, i) => ({
          chat: { nodeId: air, chatId: i + 20 },
          worker: 'private',
          state,
          title: 'Check',
          allowed: ['inspect'],
          observedAt: 1,
          sources: [],
        })),
        unavailableNodes: [],
      })
    })
    await settle()
  }
  const face = get('bot-presence')!
  expect(face.dataset.state).toBe('idle')
  await update('working')
  expect(face.dataset.state).toBe('working')
  expect(face.querySelectorAll('.bot-working-dot')).toHaveLength(3)
  expect(host.textContent).not.toContain('Working in background')
  await act(async () => face.click())
  expect(selectCoordinatorTab).toHaveBeenLastCalledWith('activity')
  await act(async () => get('bot-title')!.click())
  expect(selectCoordinatorTab).toHaveBeenLastCalledWith('bot')
  await update('working', 'needs_input')
  expect(face.dataset.state).toBe('waiting')
  expect(face.getAttribute('aria-label')).toBe('Waiting for you')
  expect(face.querySelector('.bot-working-dot')).toBeNull()
  await update('completed')
  expect(face.dataset.state).toBe('idle')
  await act(async () => face.click())
  expect(selectCoordinatorTab).toHaveBeenLastCalledWith('bot')
})

it('hides channel conversations and heartbeat checks and opens scheduled runs in Activity', async () => {
  const check = {
    chat: { nodeId: air, chatId: 31 },
    state: 'working' as const,
    title: 'Heartbeat',
    allowed: [],
    observedAt: 1,
    sources: [],
    worker: 'heartbeat' as const,
  }
  vi.mocked(remote.coordinatorWork).mockResolvedValue({
    items: [
      check,
      {
        ...check,
        chat: { nodeId: air, chatId: 37 },
        worker: undefined,
        channelConversation: true,
        title: 'Channel reply',
      },
      {
        ...check,
        chat: { nodeId: air, chatId: 38 },
        worker: undefined,
        channelConversation: true,
        sourceLabel: '#Updates',
        title: 'Channel history',
        state: 'idle',
      },
      { ...check, chat: { nodeId: air, chatId: 32 }, worker: 'scheduled', title: 'Brief' },
      { ...check, chat: { nodeId: air, chatId: 33 }, worker: 'webhook', title: 'Webhook' },
      { ...check, chat: { nodeId: air, chatId: 34 }, worker: undefined, title: 'Assigned' },
      {
        ...check,
        chat: { nodeId: air, chatId: 35 },
        worker: undefined,
        dispatchedByBot: true,
        title: 'Delegated',
        state: 'completed',
      },
    ],
    heartbeatRuns: [check, { ...check, chat: { nodeId: air, chatId: 36 }, state: 'completed', summary: 'NO_CHANGE' }],
    unavailableNodes: [],
  })
  await render()
  await settle()
  await settle()
  expect(get('bot-activity')?.textContent).toContain('Delegated')
  expect(get('work-row-35')?.textContent).toContain('Background task')
  expect(get('bot-activity')?.textContent).not.toContain('Heartbeat')
  expect(get('bot-activity')?.textContent).not.toContain('Channel reply')
  expect(get('bot-activity')?.textContent).not.toContain('Channel history')
  for (const title of ['Brief', 'Webhook', 'Assigned']) expect(get('bot-activity')?.textContent).toContain(title)
  expect(get('bot-presence')?.dataset.state).toBe('working')
  await act(async () => get('work-row-32')!.click())
  expect(host.querySelector(`[data-chat="chat:${air}:32"]`)).toBeTruthy()
  expect(get('heartbeat-history')?.textContent).toContain('No changes')
  expect(get('heartbeat-history')?.textContent).toContain('Working')
  expect(get('bot-details')?.textContent).toContain('Assigned')
})

it('opens past assigned work in place and returns to the same list', async () => {
  await render()
  await settle()
  await settle()
  const row = get('work-row-10')!
  expect(row.textContent).toContain('Release')
  expect(row.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Turn ended')
  expect(get('work-row-9')?.textContent).toContain('Done')
  expect(get('work-row-9')?.textContent).toContain('Background task')
  await act(async () => row.click())
  expect(useNavigationStore.getState().main).toMatchObject({ ...owner, nodeId: air })
  expect(host.querySelector(`[data-chat="chat:${air}:12"]`)).toBeTruthy()
  const thread = get('project-thread')!
  expect(thread.querySelector(`[data-chat="chat:${air}:10"]`)?.getAttribute('data-dispatched')).toBe('false')
  expect(thread.textContent).toContain('Turn ended')
  expect(thread.textContent).toContain('read-only in Activity')
  expect(get('project-thread-expand')).toBeTruthy()
  expect(get('project-thread-back')?.getAttribute('aria-label')).toBe('Back to activity')
  await act(async () => get('project-thread-back')!.click())
  expect(get('project-thread')).toBeNull()
  expect(get('work-row-10')).toBe(row)
  await act(async () => row.click())
  await act(async () => get('project-thread-expand')!.click())
  expect(useNavigationStore.getState().main.kind).toBe('workbench')
  expect(useEditorStore.getState().findChatTab({ nodeId: air, chatId: 10 })).toBeTruthy()
})
