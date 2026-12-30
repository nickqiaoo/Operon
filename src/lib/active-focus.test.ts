// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { ActiveEntry } from './active-conversations'
import { useNavigationStore } from '@/stores/navigation-store'
import { useProjectStore } from '@/stores/project-store'
import {
  focusChatTarget,
  notificationsByMachine,
  openFocusChat,
  readFocusNotifications,
  watchFocusNode,
} from './active-focus'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  owner: vi.fn(),
  close: vi.fn(),
  release: vi.fn(),
}))
vi.mock('./chat-api-context', async (original) => ({
  ...(await original<typeof import('./chat-api-context')>()),
  apiOn: (node?: string) => ({
    coordinatorOwner: (id: number) => mocks.owner(node, id),
    inboxMarkRead: (payload: object) => mocks.read(node, payload),
  }),
}))
vi.mock('./event-stream', () => ({ subscribeEvents: () => ({ close: mocks.close }) }))
vi.mock('./chat-status-events', () => ({ watchChatStatus: () => mocks.release }))

const entry = (nodeId?: string, taskId: number | null = null): ActiveEntry => ({
  nodeId,
  group: 'needs',
  key: 'chat:7',
  title: 'Release',
  chatId: 7,
  workspaceId: 1,
  projectId: 1,
  at: 100,
  notification: {
    id: 8,
    kind: 'chat_complete',
    severity: 'info',
    projectId: 1,
    workspaceId: 1,
    chatId: 7,
    taskId,
    agentId: null,
    title: 'Release',
    body: null,
    sourceKey: 'chat:7',
    readAt: null,
    archivedAt: null,
    createdAt: 100,
    updatedAt: 100,
  },
})

describe('desktop Focus', () => {
  it('groups same-number notifications by host and never marks an offline copy read', async () => {
    const groups = notificationsByMachine([entry(), entry('air'), { ...entry('other'), offline: true }])
    expect([...groups]).toEqual([
      [undefined, [8]],
      ['air', [8]],
    ])
    await readFocusNotifications(new QueryClient(), 'air', groups.get('air')!)
    expect(mocks.read).toHaveBeenCalledWith('air', { ids: [8] })
  })

  it('shares one watcher between badge and list until both unmount', () => {
    const client = new QueryClient()
    const stop = watchFocusNode(client, 'air')
    const second = watchFocusNode(client, 'air')
    stop()
    expect(mocks.close).not.toHaveBeenCalled()
    second()
    expect(mocks.close).toHaveBeenCalledTimes(1)
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  it('opens the owning project, bot or task without calling the local opener', async () => {
    const local = vi.fn()
    for (const owner of [
      { kind: 'bot', botId: 2 },
      { kind: 'project', logicalProjectId: 'release' },
    ]) {
      mocks.owner.mockResolvedValueOnce({ owner })
      await openFocusChat(entry('air'), local)
      expect(mocks.owner).toHaveBeenCalledWith('air', 7)
      expect(useNavigationStore.getState().main).toEqual({ ...owner, nodeId: 'air' })
    }
    await openFocusChat(entry('air', 9), local)
    expect(useNavigationStore.getState()).toMatchObject({ main: { kind: 'board', nodeId: 'air' }, boardTaskId: 9 })
    expect(local).not.toHaveBeenCalled()
    // A late board refresh must never deliver the remote id to a local page.
    useNavigationStore.getState().showWorkbench()
    expect(useNavigationStore.getState().boardTaskId).toBeNull()
    await openFocusChat(entry('air', 9), local)
    useNavigationStore.getState().showMain({ kind: 'board', view: 'board' })
    expect(useNavigationStore.getState().boardTaskId).toBeNull()
  })

  it('opens a private worker under its Bot even when the row names a repository', async () => {
    const local = vi.fn()
    const owner = { kind: 'bot', botId: 21 }
    const thread = { chatId: 7, title: 'Release', providerId: 'fake' }
    mocks.owner.mockResolvedValueOnce({ owner, thread })
    await openFocusChat(entry(), local)
    expect(useNavigationStore.getState().main).toEqual({ ...owner, thread })
    expect(local).not.toHaveBeenCalled()
  })

  it('uses the workspace saved on a dispatched thread when its running row has none', async () => {
    const local = vi.fn()
    mocks.owner.mockResolvedValueOnce({ owner: null, workspaceId: 42 })
    await openFocusChat({ ...entry(), workspaceId: null }, local)
    expect(local).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 42 }))
  })

  it('does not let a delayed owner lookup replace a newer navigation', async () => {
    mocks.owner.mockResolvedValueOnce({ owner: { kind: 'bot', botId: 2 } })
    const opening = openFocusChat(entry('air'), vi.fn())
    useNavigationStore.getState().showMain({ kind: 'projects' })
    expect(await opening).toBe(false)
    expect(useNavigationStore.getState().main.kind).toBe('projects')
  })
})

describe('a tapped notification', () => {
  const workspace = {
    id: 6,
    projectId: 1,
    name: 'main',
    branchName: 'main',
    worktreePath: '/repo',
    createdAt: 0,
    updatedAt: 0,
  }

  it('opens a chat whose workspace is known without asking the machine', async () => {
    mocks.owner.mockClear()
    useProjectStore.setState({
      projects: [{ id: 1, name: 'operon', rootPath: '/repo', createdAt: 0, updatedAt: 0, workspaces: [workspace] }],
    })
    expect(await focusChatTarget(7, undefined, 6)).toEqual({ owner: null, workspaceId: 6 })
    expect(mocks.owner).not.toHaveBeenCalled()
    // Workspace ids repeat across machines: the other one still has to be asked.
    mocks.owner.mockResolvedValueOnce({ owner: null, workspaceId: 6 })
    await focusChatTarget(7, 'air', 6)
    expect(mocks.owner).toHaveBeenCalledWith('air', 7)
  })

  it('asks again when the first lookup hangs on a dead connection', async () => {
    vi.useFakeTimers()
    try {
      mocks.owner.mockClear()
      mocks.owner.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ owner: { kind: 'bot', botId: 2 } })
      const target = focusChatTarget(7)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await target).toMatchObject({ owner: { kind: 'bot', botId: 2 } })
      expect(mocks.owner).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
