// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, expect, it, vi } from 'vitest'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { applyInboxEventToUnread, inboxUnreadQuery } from '@/lib/inbox-queries'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { PinnedBots, SidebarProjectsGroup, SidebarBotsGroup } from './SidebarGroups'

vi.mock('@/components/active/ActiveConversations', () => ({ useChatAttention: () => null }))
vi.mock('@/components/bot/BotsPage', () => ({ BotFormDialog: () => null }))
vi.mock('@/components/logical-project/NewProjectDialog', () => ({ NewProjectDialog: () => null }))
vi.mock('./Directory', () => ({
  useDirectoryMachines: () => ({ machines: [{ online: true }, { online: true, nodeId: 'other' }] }),
  useProjectDirectory: () => ({
    sources: [
      {
        online: true,
        items: [1, 3, 4, 2].map((id) => ({
          logicalProjectId: String(id),
          name: 'Project ' + id,
          createdAt: id,
          updatedAt: 10 - id,
          coordinatorRef: { chatId: id },
          archived: id === 4,
        })),
      },
    ],
  }),
  useBotDirectory: () => ({
    sources: [],
    bots: [2, 1, 3, 4, 5].map((id) => ({ source: { online: true }, bot: { id, name: 'Bot ' + id, createdAt: id } })),
  }),
}))

function testClient() {
  const client = new QueryClient()
  client.setQueryData(inboxUnreadQuery().queryKey, [])
  client.setQueryData(inboxUnreadQuery('other').queryKey, [])
  return client
}

afterEach(() => {
  useNavigationStore.getState().showWorkbench()
  vi.unstubAllGlobals()
})

it('keeps Projects and Bots in creation order on selection and hides sidebar counts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={testClient()}>
          <IntlProvider locale="en">
            <SidebarProjectsGroup onNavigate={vi.fn()} />
            <SidebarBotsGroup onNavigate={vi.fn()} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    for (const group of ['project', 'bot']) {
      const heading = host.querySelector(`[data-testid="sidebar-group-${group}s"]`)
      expect(heading?.textContent?.toLowerCase()).toBe(group + 's')
      const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>(`[data-testid^="sidebar-${group}-"]`))
      const ids = () => rows().map((row) => row.dataset.testid)
      const expected = (group === 'bot' ? [5, 4, 3] : [3, 2, 1]).map((id) => `sidebar-${group}-${id}`)
      expect(ids()).toEqual(expected)
      await act(async () => rows()[2].click())
      expect(ids()).toEqual(expected)
      expect(rows()[2].getAttribute('aria-current')).toBe('page')
    }
    const state = () => host.querySelector('[data-testid="sidebar-bot-1"] .bot-presence')?.getAttribute('data-state')
    const runs = useChatRunningStore.getState()
    await act(async () => runs.set({ chatId: 12, nodeId: 'other' }, true, { botId: 1 }))
    expect(state()).toBeUndefined()
    await act(async () =>
      runs.sync('local', [
        { chatId: 12, botId: 1 },
        { chatId: 13, botId: 1 },
      ]),
    )
    expect(state()).toBe('working')
    const ids = () => Array.from(host.querySelectorAll('[data-testid^="sidebar-bot-"]'), (row) => row.textContent)
    expect(ids()).toEqual(['Bot 1', 'Bot 5', 'Bot 4', 'Bot 3'])
    await act(async () => runs.set({ chatId: 12 }, false))
    expect(state()).toBe('working')
    await act(async () => runs.set({ chatId: 13 }, false))
    expect(state()).toBeUndefined()
    expect(ids()).toEqual(['Bot 5', 'Bot 4', 'Bot 3'])
    await act(async () =>
      runs.sync(
        'local',
        [1, 2, 4, 5].map((botId) => ({ chatId: botId, botId })),
      ),
    )
    expect(ids()).toEqual(['Bot 5', 'Bot 4', 'Bot 2', 'Bot 1', 'Bot 3'])
    const inputs = useChatPendingInputStore.getState()
    const request = {
      approvalId: 'req',
      requestedAt: 1,
      userFacing: true,
      toolName: 'Bash',
      bot: { id: 1, name: 'Bot 1', homeChatId: 10, quiet: true },
    }
    await act(async () => inputs.set({ chatId: 1, nodeId: 'other' }, [request]))
    expect(ids()[0]).toBe('Bot 5')
    await act(async () => inputs.set({ chatId: 1 }, [request]))
    expect(ids()[0]).toBe('Bot 1Needs you')
    await act(async () => inputs.set({ chatId: 1 }, []))
    expect(ids()[0]).toBe('Bot 5')
    await act(async () => inputs.sync('other', []))
    await act(async () => runs.sync('local', []))
    await act(async () => runs.sync('other', []))
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows unread Bot replies beyond View all, when collapsed and pinned, until read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = testClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  const ui = useCoordinatorUiStore.getState()
  const dot = (id: string) => host.querySelector(`[data-testid="${id}"] [aria-label="Unread"]`)
  const reply = {
    id: 7,
    kind: 'bot_message',
    severity: 'info',
    agentId: 1,
    chatId: 10,
    sourceKey: 'chat:10',
    title: 'Bot 1',
    body: 'Done',
    createdAt: 1,
    updatedAt: 1,
    readAt: null,
    archivedAt: null,
    taskId: null,
    projectId: null,
    workspaceId: null,
  } as const
  client.setQueryData(inboxUnreadQuery('other').queryKey, [reply])
  client.setQueryData(inboxUnreadQuery().queryKey, [{ ...reply, id: 8, kind: 'chat_needs_input' }])
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <PinnedBots onNavigate={vi.fn()} />
            <SidebarBotsGroup onNavigate={vi.fn()} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    expect(host.querySelector('[data-testid="sidebar-bot-1"]')).toBeNull()
    await act(async () => {
      applyInboxEventToUnread(client, { type: 'notification_upsert', notification: reply })
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(dot('sidebar-bot-1')).toBeTruthy()
    await act(async () => ui.setGroupCollapsed('bots', true))
    expect(dot('sidebar-group-bots')).toBeTruthy()
    await act(async () => ui.setBotPinned('local', 1, true))
    expect(dot('sidebar-group-bots')).toBeNull()
    expect(dot('pinned-bots')).toBeTruthy()
    await act(async () => {
      applyInboxEventToUnread(client, { type: 'notification_read', ids: [7] })
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(dot('pinned-bots')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    ui.setBotPinned('local', 1, false)
    ui.setGroupCollapsed('bots', false)
    client.clear()
  }
})
