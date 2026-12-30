// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentPanel } from '@/components/editor/agent/AgentPanel'
import { ExternalAgentToolRenderer } from '@/components/editor/components/ExternalAgentRenderer'
import { dispatchBack, useMobileSwipeBack } from '@/hooks/useAndroidBackButton'
import { queryClient } from '@/lib/query-client'
import { providerKeys } from '@/lib/provider-queries'
import { useEditorStore } from '@/stores/editor-store'
import { useExternalAgentsStore } from '@/stores/external-agents-store'
import { useProjectStore } from '@/stores/project-store'
import { useSessionPanelStore } from '@/stores/session-panel-store'
import { bindWorkspaceStores, MOBILE_WORKSPACE_SYNC } from '@/stores/workspace-sync'
import { MobileChatsScreen } from './MobileChatsScreen'

type Swipe = { id: string; gesture: string; phase: 'begin' | 'cancel' | 'commit' }
const bridge = vi.hoisted(() => ({
  swipe: undefined as ((event: Swipe) => void) | undefined,
  setTarget: vi.fn(async (_target: { id: string | null; preview?: boolean }) => {}),
}))
vi.mock('@/lib/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/native')>()),
  nativePlatform: () => 'ios',
  hasNativeTabBar: () => true,
  NativeShell: {
    addListener: async (name: string, callback: (event: Swipe) => void) => {
      if (name === 'chatSwipe') bridge.swipe = callback
      return {
        remove: async () => {
          if (bridge.swipe === callback) bridge.swipe = undefined
        },
      }
    },
    setChatSwipeTarget: bridge.setTarget,
    finishChatSwipe: async () => {},
  },
}))
vi.mock('@/lib/chat-queries', () => ({ useChatHistoryList: () => ({ items: [] }) }))
vi.mock('@/lib/agent-session-queries', () => ({
  NO_SESSION: /no active session/i,
  useAgentSessionState: () => ({
    mcp: { error: 'No active session' },
    tasks: {},
    subagents: {},
    skills: {},
    cron: {},
    plugins: {},
    peers: {},
    extensions: {},
  }),
}))
vi.mock('./MobileSheet', () => ({
  MobileSheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
}))
vi.mock('@/components/editor/ChatPanel', () => ({
  // Keep the actual row, Session sheet contents, navigation and editor store.
  ChatPanel({ chatId }: { chatId: string }) {
    const id = useEditorStore((s) => s.tabs.find((t) => t.id === chatId)?.chatId)
    const panelOpen = useSessionPanelStore((s) => s.open)
    const child = id === 1 ? 2 : 3
    return (
      <div data-chat={chatId}>
        <ExternalAgentToolRenderer
          toolPart={{
            output: {
              agent_id: 'ext-' + child,
              task_id: 'task',
              chat_id: child,
              agent_type: 'codex',
              description: 'Work',
              status: 'running',
            },
          }}
        />
        {panelOpen && (
          <AgentPanel
            variant="overlay"
            open
            chatId={id}
            providerId="codex"
            facts={{ parentChat: id && id > 1 ? { chatId: id - 1, title: 'Parent', workspaceId: 1 } : null }}
            onClose={() => useSessionPanelStore.getState().setOpen(false)}
          />
        )}
      </div>
    )
  },
}))

let root: Root
let container: HTMLDivElement
let unbind: () => void
const leave = vi.fn()
const agent = {
  agentId: 'ext-2',
  parentChatId: 1,
  childChatId: 2,
  description: 'Work',
  model: 'default',
  providerId: 'codex',
  status: 'running' as const,
  workspaceId: 1,
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  leave.mockClear()
  queryClient.setQueryData(providerKeys.list(undefined), [])
  useProjectStore.setState({
    activeWorkspaceId: 1,
    activeProjectId: 4,
    projects: [
      {
        id: 4,
        name: 'Example',
        rootPath: '/',
        createdAt: 0,
        updatedAt: 0,
        workspaces: [1, 2].map((id) => ({ id, name: 'Workspace ' + id, branchName: 'main', worktreePath: '/' + id })),
      },
    ],
  })
  unbind = bindWorkspaceStores(MOBILE_WORKSPACE_SYNC)
  useEditorStore.getState().openChatTab('chat:1', 'Parent')
})
afterEach(async () => {
  await act(async () => root.unmount())
  unbind()
  useExternalAgentsStore.getState().reset()
  useSessionPanelStore.setState(useSessionPanelStore.getInitialState())
  useEditorStore.setState(useEditorStore.getInitialState())
  useProjectStore.setState(useProjectStore.getInitialState())
  queryClient.clear()
  container.remove()
})

function Screen({ openChatId }: { openChatId?: number }) {
  useMobileSwipeBack()
  return (
    <MobileChatsScreen initialChatTabId="chat:1" openChatId={openChatId} onOpenSpecChat={() => {}} onChatBack={leave} />
  )
}
const render = (openChatId?: number) =>
  root.render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <Screen openChatId={openChatId} />
      </IntlProvider>
    </QueryClientProvider>,
  )
/** The conversation a swipe back would show is mounted too, under the open one. */
const covered = ':not([inert] *)'
const shown = () => container.querySelector('[data-chat]' + covered)?.getAttribute('data-chat')
const click = (selector: string) =>
  act(async () => container.querySelector<HTMLButtonElement>(selector + covered)!.click())
const back = () =>
  act(async () => {
    expect(dispatchBack()).toBe(true)
  })
const row = '[aria-label="Open conversation"]'

it('opens live and historical agent rows, reuses tab ids and pops nested chats before leaving', async () => {
  useExternalAgentsStore.getState().upsert('local', agent)
  const editor = useEditorStore.getState()
  editor.openChatTab('chat:uuid', 'Previously opened')
  editor.setTabChatId('chat:uuid', 3)
  editor.setActiveTab('chat:1')
  await act(async () => render())
  await click(row)
  expect(shown()).toBe('chat:2')
  await click(row)
  expect(shown()).toBe('chat:uuid')
  await back()
  expect(shown()).toBe('chat:2')
  await back()
  expect(shown()).toBe('chat:1')
  expect(useEditorStore.getState().activeTabId).toBe('chat:1')
  expect(leave).not.toHaveBeenCalled()
  await back()
  expect(leave).toHaveBeenCalledOnce()
})

it('dismisses the Session sheet on child and parent taps and avoids a back loop', async () => {
  useExternalAgentsStore.getState().upsert('local', agent)
  await act(async () => render())
  await act(async () => useSessionPanelStore.getState().setOpen(true))
  await click('[title="Open conversation: Work"]')
  expect(shown()).toBe('chat:2')
  expect(useSessionPanelStore.getState().open).toBe(false)
  await click(row)
  expect(shown()).toBe('chat:3')
  await act(async () => useSessionPanelStore.getState().setOpen(true))
  await click('[data-testid="session-parent-chat"]')
  expect(shown()).toBe('chat:2')
  expect(useEditorStore.getState().tabs.find((t) => t.id === 'chat:2')?.isSubAgent).toBe(true)
  await act(async () => useSessionPanelStore.getState().setOpen(true))
  await click('[data-testid="session-parent-chat"]')
  expect(shown()).toBe('chat:1')
  expect(useSessionPanelStore.getState().open).toBe(false)
  await back()
  expect(leave).toHaveBeenCalledOnce()
})

it('keeps the parent across workspace changes and ignores background tabs', async () => {
  useExternalAgentsStore.getState().upsert('local', { ...agent, workspaceId: 2 })
  await act(async () => render())
  await act(async () => {
    useEditorStore.getState().openChatTab('chat:4', 'Background', { background: true })
  })
  expect(shown()).toBe('chat:1')
  await click(row)
  expect(useEditorStore.getState().currentWorkspaceId).toBe(2)
  expect(shown()).toBe('chat:2')
  // Still swiped off as a page, over the plain background: its parent is not mounted.
  expect(bridge.setTarget).toHaveBeenLastCalledWith({ id: expect.any(String), preview: false })
  await back()
  expect(useEditorStore.getState().currentWorkspaceId).toBe(1)
  expect(shown()).toBe('chat:1')
})

it('shows the parent, not the chat list, under a child swiped back', async () => {
  await act(async () => render())
  await click(row)
  const target = bridge.setTarget.mock.calls.at(-1)![0]
  expect(target).toMatchObject({ id: expect.any(String), preview: true })
  const parent = container.querySelector('[data-chat="chat:1"]')
  const swipe = (phase: Swipe['phase']) => act(async () => bridge.swipe!({ id: target.id!, gesture: 'edge', phase }))
  await swipe('begin')
  expect(shown()).toBe('chat:1')
  await swipe('cancel')
  expect(shown()).toBe('chat:2')
  await swipe('begin')
  await swipe('commit')
  expect(shown()).toBe('chat:1')
  expect(container.querySelector('[data-chat="chat:1"]')).toBe(parent)
  expect(leave).not.toHaveBeenCalled()
})

it('replaces the whole stack when a notification opens a conversation in a different workspace', async () => {
  await act(async () => render())
  await click(row)
  await act(async () => {
    useProjectStore.getState().setActiveWorkspace(2, 4)
    render(7)
  })
  await act(async () => render())
  expect(shown()).toBe('chat:7')
  await back()
  expect(leave).toHaveBeenCalledOnce()
})
