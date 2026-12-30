import { describe, expect, it } from 'vitest'
import type { EditorTab } from '@/types/editor'
import type { Notification } from '@/types/notification'
import {
  activeAttentionCounts,
  buildActiveEntries,
  chatTabIndex,
  dismissibleNotification,
  entryNotificationIds,
  focusPriorityEntries,
  unreadNotificationIds,
  type ActiveInput,
  type RecentChat,
} from './active-conversations'
import { chatKey, localChat } from './chat-ref'

const tab = (id: string, chatId?: number, extra: Partial<EditorTab> = {}): EditorTab => ({
  id,
  chatId,
  title: `Tab ${id}`,
  type: 'chat',
  closable: true,
  providerId: 'claude-code',
  ...extra,
})

const recent = (id: number, updatedAt = id, extra: Partial<RecentChat> = {}): RecentChat => ({
  id,
  title: `Chat ${id}`,
  updatedAt,
  workspaceId: 10,
  providerId: 'codex',
  ...extra,
})

const notification = (id: number, overrides: Partial<Notification> = {}): Notification => ({
  id,
  kind: 'chat_complete',
  severity: 'info',
  projectId: 1,
  workspaceId: 10,
  chatId: id,
  taskId: null,
  agentId: null,
  title: `Notification ${id}`,
  body: null,
  sourceKey: `chat:${id}`,
  readAt: null,
  archivedAt: null,
  createdAt: id,
  updatedAt: id,
  ...overrides,
})

const input = (overrides: Partial<ActiveInput>): ActiveInput => ({
  buckets: [],
  recentChats: [],
  unread: [],
  pendingChatIds: new Set(),
  runningChatIds: new Set(),
  streamingTabIds: new Set(),
  unseenTabIds: new Set(),
  projectOfWorkspace: () => 1,
  ...overrides,
})

const summary = (entries: ReturnType<typeof buildActiveEntries>) => entries.map((e) => [e.key, e.group])

describe('buildActiveEntries', () => {
  it('keeps the Bot identity across history, tab changes and merged notifications', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1, 10, { botId: 7 }), recent(2)],
        buckets: [{ workspaceId: 10, tabs: [tab('chat:1', 1)] }],
        unread: [
          notification(1, { chatId: 3, agentId: 8, kind: 'bot_message', updatedAt: 2 }),
          notification(2, { chatId: 3, kind: 'chat_complete', updatedAt: 3 }),
          notification(3, { chatId: 4, agentId: 12, kind: 'chat_complete', updatedAt: 4 }),
        ],
      }),
    )
    expect(entries.find((e) => e.chatId === 1)?.botId).toBe(7)
    expect(entries.find((e) => e.chatId === 2)?.botId).toBeUndefined()
    expect(entries.find((e) => e.chatId === 3)?.botId).toBe(8)
    expect(entries.find((e) => e.chatId === 4)?.botId).toBe(12)
  })

  it('groups conversations by whose turn it is, most urgent first', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(5, 50), recent(4, 40), recent(3, 30), recent(2, 20), recent(1, 10)],
        buckets: [{ workspaceId: 10, tabs: [tab('chat:4', 4)] }],
        pendingChatIds: new Set([2]),
        runningChatIds: new Set([3]),
        unseenTabIds: new Set(['chat:4']),
      }),
    )

    expect(summary(entries)).toEqual([
      ['chat:2', 'needs'],
      ['chat:4', 'done'],
      ['chat:3', 'running'],
      ['chat:5', 'recent'],
      ['chat:1', 'recent'],
    ])
  })

  it('distinguishes listed chats without a workspace from notification-only chats needing a lookup', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1, 10, { workspaceId: null })],
        runningChatIds: new Set([1]),
        unread: [notification(2, { workspaceId: null })],
      }),
    )
    expect(entries.find((e) => e.chatId === 1)).toMatchObject({
      group: 'running',
      fromHistory: true,
      workspaceId: null,
    })
    expect(entries.find((e) => e.chatId === 2)).toMatchObject({ fromHistory: false, workspaceId: null })
  })

  it('keeps a conversation whose tab was closed, so it can be reopened', () => {
    const entries = buildActiveEntries(input({ recentChats: [recent(7)] }))

    expect(entries).toEqual([
      expect.objectContaining({ key: 'chat:7', group: 'recent', chatId: 7, tab: undefined, workspaceId: 10 }),
    ])
  })

  it("prefers an open tab's workspace, live title and agent", () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(7)],
        buckets: [{ workspaceId: 20, tabs: [tab('chat:local', 7, { title: 'Renamed' })] }],
        projectOfWorkspace: (id) => (id === 20 ? 2 : null),
      }),
    )

    expect(entries[0]).toMatchObject({
      tab: { workspaceId: 20, tabId: 'chat:local' },
      title: 'Renamed',
      providerId: 'claude-code',
      workspaceId: 20,
      projectId: 2,
    })
  })

  it('counts a streaming tab as running before the server says so, including an unsaved new chat', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1)],
        buckets: [{ workspaceId: 10, tabs: [tab('chat:1', 1), tab('chat:new')] }],
        streamingTabIds: new Set(['chat:1', 'chat:new']),
      }),
    )

    expect(summary(entries)).toEqual([
      ['tab:chat:new', 'running'],
      ['chat:1', 'running'],
    ])
  })

  it('uses unread inbox rows: an ask is needs, a reply is done, even with no tab or listing', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1)],
        unread: [notification(1), notification(2, { kind: 'chat_needs_input', severity: 'action' })],
      }),
    )

    expect(summary(entries)).toEqual([
      ['chat:2', 'needs'],
      ['chat:1', 'done'],
    ])
    expect(entries[0]).toMatchObject({ title: 'Notification 2', titleFromNotification: true })
    expect(entries[1]).toMatchObject({ title: 'Chat 1', titleFromNotification: undefined })
  })

  it('lets an ask outrank a reply for the same chat', () => {
    const entries = buildActiveEntries(
      input({
        unread: [
          notification(30, { chatId: 9, sourceKey: 'chat:9' }),
          notification(31, { chatId: 9, sourceKey: 'chat:9', kind: 'chat_needs_input', severity: 'action' }),
          notification(32, { chatId: 9, sourceKey: 'chat:9' }),
        ],
      }),
    )

    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ key: 'chat:9', group: 'needs' })
    expect(entries[0].notification?.id).toBe(31)
  })

  it('adds board items asking for the user, but not plain history', () => {
    const entries = buildActiveEntries(
      input({
        unread: [
          notification(6, { kind: 'task_in_review', severity: 'action', chatId: null, taskId: 3, sourceKey: 'task:3' }),
          notification(7, { kind: 'task_done', chatId: null, taskId: 4, sourceKey: 'task:4' }),
          notification(8, { kind: 'assistant_message', chatId: null, sourceKey: 'assistant:8' }),
        ],
      }),
    )

    expect(summary(entries)).toEqual([['notification:6', 'needs']])
  })

  it("lists unread notices as done when asked to (the Focus view), still not the assistant's", () => {
    const entries = buildActiveEntries(
      input({
        includeInfo: true,
        unread: [
          notification(6, { kind: 'task_in_review', severity: 'action', chatId: null, taskId: 3, sourceKey: 'task:3' }),
          notification(7, { kind: 'task_done', chatId: null, taskId: 4, sourceKey: 'task:4' }),
          notification(8, { kind: 'assistant_message', chatId: null, sourceKey: 'assistant:8' }),
        ],
      }),
    )

    expect(summary(entries)).toEqual([
      ['notification:6', 'needs'],
      ['notification:7', 'done'],
    ])
  })

  it('skips running chats nothing names (a sub-agent), side chats, and caps Recent', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1, 1), recent(2, 2), recent(3, 3)],
        buckets: [{ workspaceId: 10, tabs: [tab('chat:99', 99, { isSideChat: true })] }],
        runningChatIds: new Set([50, 99]),
        recentLimit: 2,
      }),
    )

    expect(summary(entries)).toEqual([
      ['chat:3', 'recent'],
      ['chat:2', 'recent'],
    ])
  })

  it('shows a chat open in two tabs once', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1)],
        buckets: [
          { workspaceId: 10, tabs: [tab('chat:local', 1)] },
          { workspaceId: 20, tabs: [tab('chat:1', 1)] },
        ],
      }),
    )

    expect(entries.map((e) => e.tab)).toEqual([{ workspaceId: 10, tabId: 'chat:local' }])
  })

  it('counts the rows that want the user', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1), recent(2), recent(3)],
        buckets: [{ workspaceId: 10, tabs: [tab('chat:2', 2)] }],
        pendingChatIds: new Set([1]),
        unseenTabIds: new Set(['chat:2']),
        runningChatIds: new Set([3]),
      }),
    )

    expect(activeAttentionCounts(entries)).toEqual({ needs: 1, done: 1 })
  })

  it('dismisses a row by reading its notice, only when reading takes it off the list', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(1), recent(2), recent(3), recent(4), recent(5)],
        unread: [
          notification(1, { severity: 'action', kind: 'chat_needs_input' }),
          notification(2),
          notification(3),
          notification(4),
          notification(7, { chatId: null, kind: 'task_done', sourceKey: 'task:7' }),
        ],
        // 3 is mid-turn; 4 waits on an approval its (info) notice does not speak for.
        runningChatIds: new Set([3]),
        pendingChatIds: new Set([4]),
        includeInfo: true,
      }),
    )
    const priority = focusPriorityEntries(entries)

    expect(priority.map((e) => e.key)).not.toContain('chat:5')
    expect(Object.fromEntries(priority.map((e) => [e.key, dismissibleNotification(e)?.id ?? null]))).toEqual({
      'chat:1': 1,
      'chat:2': 2,
      'chat:3': null,
      'chat:4': null,
      'notification:7': 7,
    })
    expect(unreadNotificationIds(priority).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 7])
  })
})

describe('buildActiveEntries: external agents fold into their lead', () => {
  const parentOfChat = new Map([
    [54, 53],
    [55, 53],
    [56, 53],
  ])

  it("lists a finished or running agent as its lead, lifted to the lead's row", () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(53, 10), recent(7, 30)],
        unread: [notification(54, { title: 'Agent: Create hello.txt', updatedAt: 60 })],
        runningChatIds: new Set([55]),
        buckets: [{ workspaceId: 10, tabs: [tab('chat:55', 55, { title: 'Agent: Append' })] }],
        parentOfChat,
      }),
    )
    expect(summary(entries)).toEqual([
      ['chat:53', 'done'],
      ['chat:7', 'recent'],
    ])
    expect(entries[0].at).toBe(60)
    expect(unreadNotificationIds(entries)).toEqual([54])
  })

  it('keeps an agent waiting on the user as a row of its own', () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(53, 10)],
        unread: [notification(56, { title: 'Agent: Write e2e', severity: 'action' })],
        parentOfChat,
      }),
    )
    expect(summary(entries)).toEqual([
      ['chat:56', 'needs'],
      ['chat:53', 'recent'],
    ])
  })

  it("keeps an agent's own row when its lead is not known here", () => {
    const entries = buildActiveEntries(
      input({
        unread: [notification(54, { title: 'Agent: Create hello.txt' })],
        parentOfChat,
      }),
    )
    expect(summary(entries)).toEqual([['chat:54', 'done']])
  })

  it("shows a task and its agent's session as one row", () => {
    const entries = buildActiveEntries(
      input({
        recentChats: [recent(40, 40, { title: '#3 Fix login' })],
        buckets: [{ workspaceId: 10, tabs: [tab('chat:40', 40)] }],
        unseenTabIds: new Set(['chat:40']),
        unread: [
          notification(6, {
            kind: 'task_in_review',
            severity: 'action',
            chatId: 40,
            taskId: 3,
            sourceKey: 'task:3',
            updatedAt: 6,
          }),
          notification(9, { kind: 'chat_complete', chatId: 40, sourceKey: 'chat:40', updatedAt: 9 }),
        ],
      }),
    )

    expect(summary(entries)).toEqual([['chat:40', 'needs']])
    expect(entries[0].notification?.id).toBe(6)
    // Opening or dismissing the row reads both of its notices.
    expect(entryNotificationIds(entries[0]).sort((a, b) => a - b)).toEqual([6, 9])
  })

  it("counts an agent's reply on a task, but keeps a finished task for the Focus view", () => {
    const unread = [
      notification(6, { kind: 'task_reply', chatId: 40, taskId: 3, sourceKey: 'task:3' }),
      notification(7, { kind: 'task_done', chatId: 41, taskId: 4, sourceKey: 'task:4' }),
    ]
    const recentChats = [recent(40), recent(41)]

    expect(summary(buildActiveEntries(input({ recentChats, unread })))).toEqual([
      ['chat:40', 'done'],
      ['chat:41', 'recent'],
    ])
    expect(summary(buildActiveEntries(input({ recentChats, unread, includeInfo: true })))).toEqual([
      ['chat:41', 'done'],
      ['chat:40', 'done'],
    ])
  })
})

describe('chatTabIndex', () => {
  const buckets = (tabs: EditorTab[], states: Record<string, EditorTab[]> = {}) => ({
    tabs,
    workspaceStates: Object.fromEntries(Object.entries(states).map(([key, list]) => [key, { tabs: list }])),
  })

  it("keeps this machine's chat 12 and a remote chat 12 apart", () => {
    const index = chatTabIndex(buckets([tab('chat:12', 12), tab('chat:studio:12', 12, { nodeId: 'studio' })]))
    expect(index.get(chatKey(localChat(12)))).toBe('chat:12')
    expect(index.get(chatKey({ nodeId: 'studio', chatId: 12 }))).toBe('chat:studio:12')
    expect(index.get(chatKey({ nodeId: 'air', chatId: 12 }))).toBeUndefined()
  })

  it('prefers the current workspace, skips side chats and finds a tab by its id alone', () => {
    const state = buckets([tab('side', 5, { isSideChat: true }), tab('current', 5)], {
      '3': [tab('other', 5)],
      'air:4': [tab('chat:air:9', undefined, { nodeId: 'air' })],
    })
    const index = chatTabIndex(state)
    expect(index.get(chatKey(localChat(5)))).toBe('current')
    expect(index.get(chatKey({ nodeId: 'air', chatId: 9 }))).toBe('chat:air:9')
  })

  it('is shared until the tabs change, as when switching workspace', () => {
    const first = buckets([tab('a', 1)], { '3': [tab('b', 2)] })
    const index = chatTabIndex(first)
    expect(chatTabIndex({ ...first })).toBe(index)
    // Switching workspace swaps the visible tabs: the lookup follows at once.
    const switched = buckets([tab('b', 2)], { global: [tab('a', 1)] })
    const next = chatTabIndex(switched)
    expect(next).not.toBe(index)
    expect(next.get(chatKey(localChat(2)))).toBe('b')
    expect(next.get(chatKey(localChat(1)))).toBe('a')
  })
})
