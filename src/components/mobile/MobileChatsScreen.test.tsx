// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/query-client'
import { clearChatDraft, setChatDraft } from '@/lib/chat-drafts'
import type { ChatHistoryListItem } from '@/lib/chat-queries'
import type { EditorTab } from '@/types/editor'
import { dispatchBack, useBackHandler, useMobileSwipeBack } from '@/hooks/useAndroidBackButton'
import { useNavigationStore } from '@/stores/navigation-store'
import { useSessionPanelStore } from '@/stores/session-panel-store'
import { providerKeys } from '@/lib/provider-queries'
import { MobileChatsScreen, requestNewChatFromOpenChat } from './MobileChatsScreen'
import { NativeFeaturesContext } from './useMobileTabs'

const fixtures = vi.hoisted(() => ({
  editor: {
    openChatTab: vi.fn((id: string) => id),
    setTabChatId: vi.fn(),
    tabs: [] as EditorTab[],
    currentWorkspaceId: 1,
    currentNodeId: 'headless',
    createChatTab: vi.fn(() => 'draft'),
    setActiveTab: vi.fn(),
  },
  history: [] as ChatHistoryListItem[],
  localProviders: vi.fn(),
  remoteProviders: vi.fn(),
  remoteModels: vi.fn(),
  presentAgentSheet: vi.fn(async () => {}),
  updateAgentSheet: vi.fn(async () => {}),
  dismissAgentSheet: vi.fn(async () => {}),
  onAgentSheetDismissed: undefined as (() => void) | undefined,
  native: false,
  ios: false,
  swipe: undefined as
    ((event: { id: string; gesture: string; phase: 'begin' | 'cancel' | 'commit' }) => void) | undefined,
  setChatSwipeTarget: vi.fn(async () => {}),
  finishChatSwipe: vi.fn(async () => {}),
  onAgentPicked: undefined as ((event: { id: string }) => void) | undefined,
}))

vi.mock('@/lib/api', () => ({ api: { getProviders: fixtures.localProviders } }))
vi.mock('@/lib/chat-api-context', () => ({
  apiOn: () => ({ getProviders: fixtures.remoteProviders, getProviderModels: fixtures.remoteModels }),
}))
vi.mock('@/stores/editor-store', () => ({
  useEditorStore: Object.assign((select: (state: typeof fixtures.editor) => unknown) => select(fixtures.editor), {
    getState: () => fixtures.editor,
  }),
}))
vi.mock('@/lib/native', () => ({
  nativePlatform: () => (fixtures.ios ? 'ios' : 'web'),
  isNativeApp: () => fixtures.native,
  hasNativeTabBar: () => fixtures.native,
  NativeShell: {
    presentAgentSheet: fixtures.presentAgentSheet,
    updateAgentSheet: fixtures.updateAgentSheet,
    dismissAgentSheet: fixtures.dismissAgentSheet,
    setChatSwipeTarget: fixtures.setChatSwipeTarget,
    finishChatSwipe: fixtures.finishChatSwipe,
    addListener: async (
      name: string,
      listener: typeof fixtures.onAgentPicked | typeof fixtures.swipe | (() => void),
    ) => {
      if (name === 'agentSheetDismissed') {
        fixtures.onAgentSheetDismissed = listener as () => void
        return {
          remove: async () => {
            fixtures.onAgentSheetDismissed = undefined
          },
        }
      }
      if (name === 'chatSwipe') {
        fixtures.swipe = listener as typeof fixtures.swipe
        return {
          remove: async () => {
            fixtures.swipe = undefined
          },
        }
      }
      fixtures.onAgentPicked = listener as typeof fixtures.onAgentPicked
      return {
        remove: async () => {
          fixtures.onAgentPicked = undefined
        },
      }
    },
  },
}))
vi.mock('@/lib/chat-queries', () => ({ useChatHistoryList: () => ({ items: fixtures.history }) }))
vi.mock('@/lib/spec-queries', () => ({ specKeys: {} }))
vi.mock('@/components/editor/ChatPanel', () => ({ ChatPanel: () => <textarea aria-label="Draft" /> }))
vi.mock('@/components/editor/components/ModelSelectorPanel', () => ({ ProviderIcon: () => null }))
vi.mock('./MobileSpecChatsList', () => ({ MobileSpecChatsList: () => null }))
vi.mock('./MobileSheet', () => ({
  MobileSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
    useBackHandler(open, onClose)
    return open ? children : null
  },
}))
vi.mock('./MobileHeader', () => ({
  MobileHeader: () => null,
  TopScrollEdge: () => null,
  useMobileContentBottom: () => '0px',
  useMobileContentOffset: () => '0px',
}))
vi.mock('./PullToRefresh', () => ({ PullToRefresh: ({ children }: { children: ReactNode }) => children }))

function SwipeBridge() {
  useMobileSwipeBack()
  return null
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  fixtures.ios = false
  fixtures.editor.tabs = []
  fixtures.history = []
  fixtures.native = false
  fixtures.remoteProviders.mockResolvedValue([
    { id: 'codex', label: 'Codex', logo: 'codex', available: false },
    { id: 'custom', label: 'Operon', logo: 'custom', available: true },
  ])
  fixtures.remoteModels.mockResolvedValue({ models: [] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  useSessionPanelStore.setState(useSessionPanelStore.getInitialState())
  useNavigationStore.getState().clearChatLatestRequest()
  queryClient.clear()
  container.remove()
})

const button = (label: string) =>
  Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label)!
const openPicker = async (liveAgentPicker = false) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en">
          <NativeFeaturesContext value={{ liveAgentPicker }}>
            <MobileChatsScreen onOpenSpecChat={() => {}} />
          </NativeFeaturesContext>
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => button('New chat').click())
}

it('shows recent text, keeps drafts with their own tabs and falls back to the cached agent and model', async () => {
  const row = { tp: 'chat', updatedAt: Date.now(), providerId: 'codex', model: 'model-id' }
  fixtures.history = [
    { ...row, id: 1, title: 'Release', preview: '**Ready** for review' },
    { ...row, id: 2, title: 'Offline mode', preview: 'Sent text' },
    { ...row, id: 3, title: 'First question', preview: 'First question' },
    { ...row, id: 4, title: 'Older machine' },
  ]
  fixtures.editor.tabs = [
    { id: 'chat:uuid', type: 'chat', nodeId: 'headless', chatId: 2, title: 'Offline mode' },
    { id: 'chat:unsent', type: 'chat', nodeId: 'headless', title: 'New task' },
  ]
  queryClient.setQueryData(providerKeys.list('headless'), await fixtures.remoteProviders())
  queryClient.setQueryData(providerKeys.models('codex', 'headless'), {
    models: [{ id: 'model-id', name: 'Example model' }],
  })
  setChatDraft('chat:1', 'Different machine')
  setChatDraft('chat:uuid', 'Check airplane mode')
  setChatDraft('chat:unsent', 'Start here')
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <IntlProvider locale="en">
            <MobileChatsScreen onOpenSpecChat={() => {}} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    const rows = Array.from(container.querySelectorAll('button'), (row) => row.textContent)
    expect(rows).toEqual([
      expect.stringContaining('New taskDraft · Start here'),
      expect.stringContaining('ReleaseReady for review'),
      expect.stringContaining('Offline modeDraft · Check airplane mode'),
      expect.stringContaining('First questionCodex · Example model'),
      expect.stringContaining('Older machineCodex · Example model'),
    ])
    expect(container.textContent).not.toContain('Different machine')
    expect(container.textContent).not.toContain('Sent text')
  } finally {
    for (const id of ['chat:1', 'chat:uuid', 'chat:unsent']) clearChatDraft(id)
  }
})

it('opens a deep link on its workspace machine and excludes side chats from the ordinary list', async () => {
  fixtures.editor.tabs = [
    { id: 'chat:headless:7', type: 'chat', chatId: 7, title: 'Remote' },
    { id: 'chat:8', type: 'chat', chatId: 8, title: 'Bot home', isSideChat: true },
  ]
  const render = (id?: number) =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en">
          <MobileChatsScreen openChatId={id} onOpenSpecChat={() => {}} />
        </IntlProvider>
      </QueryClientProvider>,
    )
  await act(async () => render())
  expect(container.textContent).toContain('Remote')
  expect(container.textContent).not.toContain('Bot home')
  await act(async () => render(7))
  expect(fixtures.editor.setTabChatId).toHaveBeenCalledWith('chat:headless:7', 7)
  expect(useNavigationStore.getState().latestChatRequest).toBe(7)
})

it('opens a chat from the list at its newest message', async () => {
  fixtures.history = [
    {
      id: 5,
      title: 'Release',
      preview: 'Done',
      tp: 'chat',
      updatedAt: Date.now(),
      providerId: 'codex',
      model: 'model-id',
    },
  ]
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en">
          <MobileChatsScreen onOpenSpecChat={() => {}} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  const row = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.includes('Release'))!
  await act(async () => row.click())
  expect(useNavigationStore.getState().latestChatRequest).toBe(5)
})

it("disables all rows when the workspace's machine has no usable agents", async () => {
  await openPicker()
  expect(button('Codex').disabled).toBe(true)
  expect(button('Operon').disabled).toBe(true)
  await act(async () => button('Codex').click())
  expect(fixtures.editor.createChatTab).not.toHaveBeenCalled()
  expect(fixtures.localProviders).not.toHaveBeenCalled()
})

it('passes availability to the native picker and rejects a disabled agent event', async () => {
  fixtures.native = true
  queryClient.setQueryData(providerKeys.list('headless'), await fixtures.remoteProviders())
  queryClient.setQueryData(providerKeys.models('custom', 'headless'), {
    models: [{ modelId: 'provider/model', name: 'Configured model' }],
  })
  await openPicker()
  expect(fixtures.presentAgentSheet).toHaveBeenCalledWith(
    expect.objectContaining({
      agents: [
        expect.objectContaining({ id: 'codex', enabled: false }),
        expect.objectContaining({ id: 'custom', enabled: true }),
      ],
    }),
  )
  await act(async () => fixtures.onAgentPicked?.({ id: 'codex' }))
  expect(fixtures.editor.createChatTab).not.toHaveBeenCalled()

  await act(async () => button('New chat').click())
  await act(async () => fixtures.onAgentPicked?.({ id: 'custom' }))
  expect(fixtures.editor.createChatTab).toHaveBeenCalledWith('custom', 'Chat')
})

it('keeps one native sheet open while the catalog loads and stops listening when dismissed', async () => {
  fixtures.native = fixtures.ios = true
  let resolveProviders!: (rows: { id: string; label: string; available: boolean }[]) => void
  fixtures.remoteProviders.mockReturnValue(
    new Promise((resolve) => {
      resolveProviders = resolve
    }),
  )
  fixtures.remoteModels.mockReturnValue(new Promise(() => {}))
  await openPicker(true)
  await act(async () => requestNewChatFromOpenChat())
  expect(fixtures.presentAgentSheet).toHaveBeenCalledOnce()
  expect(fixtures.presentAgentSheet).toHaveBeenCalledWith(
    expect.objectContaining({
      agents: [],
      emptyText: 'Loading agents…',
    }),
  )
  expect(container.textContent).not.toContain('Loading agents…')
  await act(async () => {
    resolveProviders([
      { id: 'codex', label: 'Codex', available: true },
      { id: 'custom', label: 'Operon', available: true },
    ])
    await vi.waitFor(() => expect(queryClient.getQueryData(providerKeys.list('headless'))).toBeDefined())
  })
  expect(fixtures.updateAgentSheet).toHaveBeenLastCalledWith(
    expect.objectContaining({
      agents: [
        expect.objectContaining({ id: 'codex', enabled: true }),
        expect.objectContaining({ id: 'custom', loading: true, enabled: false }),
      ],
    }),
  )
  await act(async () => fixtures.onAgentSheetDismissed?.())
  await act(async () => fixtures.onAgentPicked?.({ id: 'codex' }))
  expect(fixtures.editor.createChatTab).not.toHaveBeenCalled()
  await act(async () => requestNewChatFromOpenChat())
  expect(fixtures.presentAgentSheet).toHaveBeenCalledTimes(2)
  await act(async () => root.render(null))
  expect(fixtures.dismissAgentSheet).toHaveBeenCalledOnce()
})

it('reveals the existing list, preserves the chat on cancellation, and leaves on commit', async () => {
  fixtures.ios = true
  fixtures.native = true
  fixtures.editor.tabs = [{ id: 'chat:1', type: 'chat', title: 'First chat', chatId: 1 }]
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <SwipeBridge />
        <IntlProvider locale="en">
          <MobileChatsScreen onOpenSpecChat={() => {}} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  const row = button('First chat')
  await act(async () => row.click())
  const draft = container.querySelector('textarea')!
  draft.value = 'Keep this draft'
  const swipe = async (gesture: string, phase: 'begin' | 'cancel' | 'commit') => {
    await act(async () => fixtures.swipe?.({ id: 'chat:1', gesture, phase }))
  }
  expect(fixtures.setChatSwipeTarget).toHaveBeenCalledWith({ id: 'chat:1', preview: true })
  await swipe('first', 'begin')
  expect(row.closest('[inert]')).toBeNull()
  expect(draft.closest('[inert]')).not.toBeNull()
  await swipe('first', 'cancel')
  expect(container.querySelector('textarea')).toBe(draft)
  expect(draft.value).toBe('Keep this draft')
  expect(draft.closest('[inert]')).toBeNull()
  await swipe('second', 'begin')
  await swipe('first', 'commit')
  expect(container.querySelector('textarea')).toBe(draft)
  await swipe('second', 'commit')
  expect(container.querySelector('textarea')).toBeNull()
  expect(button('First chat')).toBe(row)
})

it.each(['web', 'native'])('closes the session panel before leaving the chat on %s back', async (platform) => {
  fixtures.native = platform === 'native'
  const id = 'chat:1'
  fixtures.editor.tabs = [{ id, type: 'chat', title: 'First chat', chatId: 1 }]
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en">
          <MobileChatsScreen initialChatTabId={id} onOpenSpecChat={() => {}} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  const draft = container.querySelector('textarea')!
  await act(async () => useSessionPanelStore.getState().claim(id))
  await act(async () => {
    if (fixtures.native) useSessionPanelStore.getState().setOpen(true)
    else container.querySelector<HTMLButtonElement>('[aria-label="Session panel"]')!.click()
  })
  expect(useSessionPanelStore.getState().open).toBe(true)
  const back = () =>
    act(async () => {
      if (fixtures.native) expect(dispatchBack()).toBe(true)
      else container.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click()
    })
  await back()
  expect(useSessionPanelStore.getState().open).toBe(false)
  expect(container.querySelector('textarea')).toBe(draft)
  await back()
  expect(container.querySelector('textarea')).toBeNull()
  expect(button('First chat').closest('[inert]')).toBeNull()
})

it('opens immediately from the native compose action and enables agents independently of Operon models', async () => {
  fixtures.native = true
  let resolveProviders!: (providers: { id: string; label: string; available: boolean }[]) => void
  fixtures.remoteProviders.mockReturnValue(
    new Promise((resolve) => {
      resolveProviders = resolve
    }),
  )
  fixtures.remoteModels.mockReturnValue(new Promise(() => {}))
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en">
          <MobileChatsScreen onOpenSpecChat={() => {}} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => requestNewChatFromOpenChat())
  expect(container.textContent).toContain('Loading agents…')
  await act(async () => {
    expect(dispatchBack()).toBe(true)
  })
  expect(container.textContent).not.toContain('Loading agents…')
  await act(async () => requestNewChatFromOpenChat())
  expect(fixtures.remoteProviders).toHaveBeenCalledOnce()
  await act(async () => {
    resolveProviders([
      { id: 'codex', label: 'Codex', available: true },
      { id: 'custom', label: 'Operon', available: true },
    ])
    await vi.waitFor(() => expect(queryClient.getQueryData(providerKeys.list('headless'))).toBeDefined())
  })
  expect(fixtures.remoteModels).toHaveBeenCalledOnce()
  expect(button('Operon').disabled).toBe(true)
  expect(button('Codex').disabled).toBe(false)
  await act(async () => button('Codex').click())
  expect(fixtures.editor.createChatTab).toHaveBeenCalledWith('codex', 'Chat')
  expect(fixtures.presentAgentSheet).not.toHaveBeenCalled()
})

it('previews Focus instead of Chats throughout a swipe, preserves the draft on cancel and goes back only on commit', async () => {
  fixtures.ios = fixtures.native = true
  const id = 'chat:1'
  fixtures.editor.tabs = [{ id, type: 'chat', title: 'Workspace row', chatId: 1 }]
  const preview = vi.fn()
  const back = vi.fn()
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <SwipeBridge />
        <IntlProvider locale="en">
          <MobileChatsScreen
            initialChatTabId={id}
            onOpenSpecChat={() => {}}
            onPreviewFocus={preview}
            onChatBack={back}
          />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  const draft = container.querySelector('textarea')!
  draft.value = 'Unsent'
  const swipe = (gesture: string, phase: 'begin' | 'cancel' | 'commit') =>
    act(async () => fixtures.swipe?.({ id, gesture, phase }))
  await swipe('first', 'begin')
  expect(preview).toHaveBeenLastCalledWith(true)
  expect(button('Workspace row')).toBeUndefined()
  expect(draft.closest('[hidden]')).not.toBeNull()
  await swipe('first', 'cancel')
  expect(preview).toHaveBeenLastCalledWith(false)
  expect(back).not.toHaveBeenCalled()
  expect(draft.closest('[hidden]')).toBeNull()
  expect(container.querySelector('textarea')?.value).toBe('Unsent')
  await swipe('second', 'begin')
  expect(preview).toHaveBeenLastCalledWith(true)
  expect(button('Workspace row')).toBeUndefined()
  await swipe('second', 'commit')
  expect(back).toHaveBeenCalledOnce()
  expect(container.querySelector('textarea')).toBeNull()
})
