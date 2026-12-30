// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyInboxEventToUnread, inboxKeys } from '@/lib/inbox-queries'
import { onNode } from '@/lib/chat-api-context'
import { queryClient } from '@/lib/query-client'
import { useInboxStore } from '@/stores/inbox-store'
import type { Notification } from '@/types/notification'
import { useVisibleChatInboxRead } from './useVisibleChatInboxRead'

const { app, local, remote } = vi.hoisted(() => {
  const api = () => ({
    inboxMarkRead: vi.fn(async () => ({ ids: [1] })),
    inboxSetViewing: vi.fn(async (_report: { chatIds: number[] }) => ({ ok: true })),
  })
  return {
    app: {
      addListener:
        vi.fn<(_event: string, cb: (state: { isActive: boolean }) => void) => Promise<{ remove: () => void }>>(),
    },
    local: api(),
    remote: api(),
  }
})
vi.mock('@capacitor/app', () => ({ App: app }))
vi.mock('@/lib/native', () => ({ isNativeApp: () => true }))
vi.mock('@/lib/api', () => ({ api: local, apiFor: () => remote }))

const reply: Notification = {
  id: 1,
  kind: 'chat_complete',
  severity: 'info',
  projectId: null,
  workspaceId: null,
  chatId: 42,
  taskId: null,
  agentId: null,
  title: 'Reply',
  body: null,
  sourceKey: 'chat:42',
  readAt: null,
  archivedAt: null,
  createdAt: 1,
  updatedAt: 1,
}
const other = { ...reply, id: 2, chatId: 43, sourceKey: 'chat:43' }
const key = inboxKeys.unread()
const remoteKey = onNode(key, 'air')
let root: Root

function Chat({ nodeId }: { nodeId?: string }) {
  useVisibleChatInboxRead(42, true, nodeId)
  return null
}

const open = (nodeId?: string) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Chat nodeId={nodeId} />
      </QueryClientProvider>,
    ),
  )

async function finishReply() {
  const event = { type: 'notification_upsert', notification: reply } as const
  await act(async () => {
    useInboxStore.getState().applyEvent(event)
    applyInboxEventToUnread(queryClient, event)
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  app.addListener.mockResolvedValue({ remove: vi.fn() })
  root = createRoot(document.createElement('div'))
  queryClient.setQueryData(key, [other])
})

afterEach(async () => {
  await act(async () => root.unmount())
  queryClient.clear()
  useInboxStore.setState({ items: [] })
  vi.useRealTimers()
  vi.mocked(document.hasFocus).mockRestore()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('keeps a watched reply out of Focus even when the native composer owns focus and no read echo arrives', async () => {
  await open()
  local.inboxMarkRead.mockClear()
  await finishReply()
  await act(async () => root.render(null))
  expect(queryClient.getQueryData(key)).toEqual([other])
  expect(local.inboxMarkRead).toHaveBeenCalledOnce()
  expect(local.inboxMarkRead).toHaveBeenCalledWith({ sourceKeys: ['chat:42'] })
  expect(local.inboxSetViewing.mock.calls.map(([report]) => report.chatIds)).toEqual([[42], []])

  // A later turn in the same chat finishes after navigating back to Focus.
  await finishReply()
  expect(local.inboxMarkRead).toHaveBeenCalledOnce()
  expect(queryClient.getQueryData(key)).toContainEqual(reply)
})

it('leaves a reply unread while the native app is inactive and reads it on return', async () => {
  await open()
  const change = app.addListener.mock.calls[0][1]
  await act(async () => change({ isActive: false }))
  local.inboxMarkRead.mockClear()
  await finishReply()
  expect(local.inboxMarkRead).not.toHaveBeenCalled()
  expect(queryClient.getQueryData(key)).toContainEqual(reply)
  await act(async () => change({ isActive: true }))
  expect(queryClient.getQueryData(key)).toEqual([other])
  expect(local.inboxSetViewing.mock.calls.map(([report]) => report.chatIds)).toEqual([[42], [], [42]])
})

it("reads a reply arriving through the other machine's Focus refresh only on that machine", async () => {
  vi.mocked(document.hasFocus).mockReturnValue(true)
  queryClient.setQueryData(key, [reply])
  queryClient.setQueryData(remoteKey, [other])
  await open('air')
  remote.inboxMarkRead.mockClear()
  await act(async () => {
    queryClient.setQueryData(remoteKey, [reply, other])
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(queryClient.getQueryData(remoteKey)).toEqual([other])
  expect(remote.inboxMarkRead).toHaveBeenCalledOnce()
  expect(queryClient.getQueryData(key)).toEqual([reply])
  expect(local.inboxMarkRead).not.toHaveBeenCalled()
})

it('reads refreshed chat and task replies without clearing a separate task update', async () => {
  await open()
  local.inboxMarkRead.mockClear()
  const task = { ...reply, id: 3, taskId: 6, kind: 'task_reply', sourceKey: 'task:6' }
  const update = { ...reply, id: 4, taskId: 7, kind: 'task_done', sourceKey: 'task:7' }
  await act(async () => {
    queryClient.setQueryData(key, [reply, task, update])
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(queryClient.getQueryData(key)).toEqual([update])
  expect(local.inboxMarkRead).toHaveBeenCalledWith({ sourceKeys: ['chat:42'] })
  expect(local.inboxMarkRead).toHaveBeenCalledWith({ ids: [3] })
})
