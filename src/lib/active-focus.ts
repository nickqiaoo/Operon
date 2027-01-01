import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react'
import { useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { useInboxStore } from '@/stores/inbox-store'
import { useEditorStore } from '@/stores/editor-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useProjectStore } from '@/stores/project-store'
import type { InboxEvent, Notification } from '@/types/notification'
import { apiOn, onNode } from './chat-api-context'
import { ApiError } from './api-client'
import { chatTabId, nodeEntries, nodeKeyOf } from './chat-ref'
import { reviewPendingChat } from './bot-input'
import { applyChannelUnread, channelUnreadKey } from './channel-queries'
import { watchChatStatus } from './chat-status-events'
import { delegationMachinesQuery } from './delegation-queries'
import { deviceRequestKeys } from './device-request-queries'
import { subscribeEvents } from './event-stream'
import { inboxKeys, inboxUnreadQuery } from './inbox-queries'
import { chatHistoryKeys } from './chat-queries'
import { findWorkspace } from './workspace-nav'
import { buildActiveEntries, unreadNotificationIds, type ActiveEntry } from './active-conversations'

const focusKey = (nodeId: string | undefined, key: string) => (nodeId ? nodeId + '/' + key : key)
const unreadKey = (nodeId: string) => onNode(inboxKeys.unread(), nodeId)

/** The existing stream hub shares one connection per machine with open chat tabs. */
type Watch = { close: () => void; users: number }
const watches = new WeakMap<QueryClient, Map<string, Watch>>()

export function watchFocusNode(client: QueryClient, nodeId: string) {
  const nodes = watches.get(client) ?? new Map<string, Watch>()
  watches.set(client, nodes)
  const watch = nodes.get(nodeId) ?? { users: 0, close: startWatch(client, nodeId) }
  nodes.set(nodeId, watch)
  watch.users++
  return () => {
    if (--watch.users === 0) {
      nodes.delete(nodeId)
      watch.close()
    }
  }
}

function startWatch(client: QueryClient, nodeId: string) {
  const release = watchChatStatus(nodeId)
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      void client.invalidateQueries({ queryKey: unreadKey(nodeId), exact: true })
      void client.invalidateQueries({ queryKey: onNode(chatHistoryKeys.recent(), nodeId) })
    }, 150)
  }
  const refreshDeviceRequests = () =>
    void client.invalidateQueries({ queryKey: onNode(deviceRequestKeys.all, nodeId), exact: true })
  const subscription = subscribeEvents<InboxEvent>(
    'inbox',
    {
      onOpen: () => {
        refresh()
        refreshDeviceRequests()
        void client.invalidateQueries({ queryKey: onNode(channelUnreadKey, nodeId) })
      },
      onEvent: (event) => {
        if (event.type === 'channel_unread') applyChannelUnread(client, event.unread, nodeId)
        else if (event.type === 'device_requests') refreshDeviceRequests()
        else if (event.type !== 'counts') refresh()
      },
    },
    nodeId,
  )
  return () => {
    clearTimeout(timer)
    subscription.close()
    release()
  }
}

const PAGE_SIZE = 30
export function useDesktopFocus(local: ActiveEntry[]) {
  const [pages, setPages] = useState(1)
  // What each machine last had while it was reachable, and, of those that no longer are, on screen.
  const snapshots = useRef(new Map<string, ActiveEntry[]>())
  const [lastRows, setLastRows] = useState<ReadonlyMap<string, ActiveEntry[]>>(() => new Map())
  const intl = useIntl()
  const client = useQueryClient()
  const { data, isError, isPending } = useQuery({ ...delegationMachinesQuery(), refetchInterval: 30_000 })
  const peers = useMemo(
    () => (data?.machines ?? []).filter((m) => !m.current && m.paired !== false && m.nodeId && m.nodeId !== 'local'),
    [data],
  )
  const host =
    data?.machines.find((m) => m.current)?.label ??
    intl.formatMessage({ id: 'sidebar.machine.this', defaultMessage: 'This machine' })
  // Dropping the last chat-status watcher clears that node's running and pending
  // stores. Reconcile just the changed peers so other machines keep their state.
  const subscriptions = useRef(new Map<string, () => void>())
  useEffect(() => {
    const current = subscriptions.current
    return () => {
      current.forEach((close) => close())
      current.clear()
    }
  }, [client])
  useEffect(() => {
    const current = subscriptions.current
    const online = new Set(peers.filter((p) => p.online && !isError).map((p) => p.nodeId))
    for (const [id, close] of current) {
      if (online.has(id)) continue
      current.delete(id)
      close()
    }
    for (const id of online) if (!current.has(id)) current.set(id, watchFocusNode(client, id))
  }, [client, peers, isError])

  const pending = useChatPendingInputStore((s) => s.pendingByChat)
  const running = useChatRunningStore((s) => s.turns)
  const unread = useQueries({
    queries: peers.map(({ nodeId, online }) => ({
      ...inboxUnreadQuery(nodeId),
      enabled: online && !isError,
      refetchInterval: 60_000,
    })),
  })
  const recent = useQueries({
    queries: peers.flatMap(({ nodeId, online }) =>
      Array.from({ length: pages }, (_, page) => ({
        queryKey: [...onNode(chatHistoryKeys.recent(), nodeId), page],
        queryFn: () => apiOn(nodeId).chatHistoryList(undefined, 'chat', { limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
        enabled: online && !isError,
        retry: false,
        staleTime: 15_000,
        refetchInterval: page ? (false as const) : 60_000,
      })),
    ),
  })
  let hasMore = false

  const rows: ActiveEntry[] = []
  // Bot and project home chats are registered as side tabs. A pending request
  // can arrive before the machine provides a title in history or notifications.
  const fallbackTitle = (chatId: number, nodeId?: string) => {
    const id = chatTabId({ chatId, nodeId })
    const editor = useEditorStore.getState()
    const title = editor.tabs.find((tab) => tab.id === id)?.title
    if (title) return title
    for (const bucket of Object.values(editor.workspaceStates)) {
      const name = bucket.tabs.find((tab) => tab.id === id)?.title
      if (name) return name
    }
    return intl.formatMessage({ id: 'project.context.chat', defaultMessage: 'Chat #{id}' }, { id: chatId })
  }
  const add = (entries: ActiveEntry[], machine: string, nodeId?: string, offline = false, syncedAt?: number) => {
    // A pending child may have no ordinary chat-history row or unread notification.
    // Keep it independently actionable even after Mark all read.
    const byChat = nodeEntries(pending, nodeKeyOf(nodeId))
    const working = nodeEntries(running, nodeKeyOf(nodeId))
    for (const entry of entries) {
      let botId = entry.botId
      if (entry.chatId != null) {
        if (botId == null) botId = working.get(entry.chatId)?.botId ?? byChat.get(entry.chatId)?.[0]?.bot?.id
        byChat.delete(entry.chatId)
        working.delete(entry.chatId)
      }
      rows.push({ ...entry, botId, nodeId, machine, offline, syncedAt, key: focusKey(nodeId, entry.key) })
    }
    for (const [chatId, turn] of working) {
      // Ordinary local children can already be folded into a lead. Only add
      // independent work here. Older peers may have no work metadata.
      if (byChat.has(chatId) || turn.workTitle === null || (!nodeId && !turn.workTitle && turn.botId == null)) continue
      rows.push({
        key: focusKey(nodeId, `chat:${chatId}`),
        nodeId,
        chatId,
        machine,
        offline,
        syncedAt,
        group: 'running',
        botId: turn.botId,
        title: turn.workTitle || fallbackTitle(chatId, nodeId),
        at: turn.startedAt ?? syncedAt ?? 0,
        workspaceId: null,
        projectId: null,
      })
    }
    for (const [chatId, requests] of byChat) {
      if (!requests.length) continue
      rows.push({
        key: focusKey(nodeId, `chat:${chatId}`),
        nodeId,
        chatId,
        machine,
        offline,
        syncedAt,
        group: 'needs',
        botId: requests[0]?.bot?.id ?? working.get(chatId)?.botId,
        title: working.get(chatId)?.workTitle || fallbackTitle(chatId, nodeId),
        at: Math.max(...requests.map((r) => r.requestedAt)),
        workspaceId: null,
        projectId: null,
      })
    }
  }
  add(local, host)
  const offlineIds: string[] = []
  peers.forEach((peer, i) => {
    const { nodeId, label } = peer
    const history = recent.slice(i * pages, (i + 1) * pages)
    const offline = !peer.online || isError || unread[i].isError || history[0].isError
    if (offline) {
      offlineIds.push(nodeId)
      const snapshot = lastRows.get(nodeId)
      if (snapshot) {
        rows.push(...snapshot.map((row) => ({ ...row, offline: true })))
        return
      }
    }
    if (!offline && history.at(-1)?.data?.length === PAGE_SIZE) hasMore = true
    const entries = buildActiveEntries({
      recentChats: history.flatMap((page) => page.data ?? []),
      unread: unread[i].data ?? [],
      pendingChatIds: new Set(nodeEntries(pending, nodeId).keys()),
      runningChatIds: new Set(nodeEntries(running, nodeId).keys()),
      buckets: [],
      streamingTabIds: new Set(),
      unseenTabIds: new Set(),
      projectOfWorkspace: () => null,
      includeInfo: true,
      recentLimit: PAGE_SIZE * pages,
    })
    add(entries, label, nodeId, offline, unread[i].dataUpdatedAt)
  })
  const offlineKey = offlineIds.join()
  useLayoutEffect(() => {
    if (offlineKey) setLastRows(new Map(snapshots.current))
  }, [offlineKey])
  useEffect(() => {
    const live = new Set(peers.map((p) => p.nodeId))
    for (const id of snapshots.current.keys()) if (!live.has(id)) snapshots.current.delete(id)
    for (const { nodeId } of peers)
      if (!offlineIds.includes(nodeId))
        snapshots.current.set(
          nodeId,
          rows.filter((row) => row.nodeId === nodeId),
        )
  })
  return {
    rows,
    host,
    multiple: peers.length > 0,
    hasMore,
    loading: isPending || unread.some((q) => q.isLoading) || recent.some((q) => q.isLoading),
    loadMore: () => setPages((count) => count + 1),
    // Prefixes include each online peer and all loaded pages. Offline queries stay disabled.
    refresh: () =>
      Promise.all([
        client.refetchQueries({ queryKey: delegationMachinesQuery().queryKey, exact: true, type: 'active' }),
        client.refetchQueries({ queryKey: inboxKeys.unread(), type: 'active' }),
        client.refetchQueries({ queryKey: chatHistoryKeys.recent(), type: 'active' }),
      ]),
  }
}

export function notificationsByMachine(entries: ActiveEntry[]) {
  const groups = new Map<string | undefined, number[]>()
  for (const entry of entries) {
    if (entry.offline) continue
    const ids = unreadNotificationIds([entry])
    if (!ids.length) continue
    const existing = groups.get(entry.nodeId)
    if (existing) existing.push(...ids)
    else groups.set(entry.nodeId, ids)
  }
  return groups
}

export async function readFocusNotifications(client: QueryClient, nodeId: string | undefined, ids: number[]) {
  if (!ids.length) return
  if (!nodeId) return useInboxStore.getState().markRead(ids)
  await apiOn(nodeId).inboxMarkRead({ ids })
  client.setQueryData<Notification[]>(unreadKey(nodeId), (previous) => previous?.filter((n) => !ids.includes(n.id)))
}

/** Wait this long for the first answer, then ask again: a phone back from the background can hold a dead connection. */
const FIRST_LOOKUP_MS = 5_000
const LAST_LOOKUP_MS = 15_000

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/**
 * Where a conversation opens. `ownWorkspaceId`: the chat's own workspace, as its
 * notification names it (a list row can name one it only borrowed: leave it out).
 * Such a chat is never a Project's or Bot's own (same rule as
 * `/coordinators/:id/owner`), so when the tree has the workspace there is nothing
 * to ask, and a tapped notification opens without waiting for the network.
 */
export async function focusChatTarget(chatId: number, nodeId?: string, ownWorkspaceId?: number | null) {
  if (ownWorkspaceId != null && findWorkspace(ownWorkspaceId, nodeId))
    return { owner: null, workspaceId: ownWorkspaceId }
  const lookup = () => apiOn(nodeId).coordinatorOwner(chatId)
  const found = await within(lookup(), FIRST_LOOKUP_MS)
    .catch((error) => {
      if (error instanceof ApiError) throw error
      return within(lookup(), LAST_LOOKUP_MS)
    })
    .catch((error) => {
      // Older nodes have ordinary conversations but no coordinator lookup.
      if (error instanceof ApiError && error.status === 404)
        return { owner: null, thread: undefined, workspaceId: undefined }
      throw error
    })
  const { owner, thread } = found
  return { owner: owner && thread ? { ...owner, thread } : owner, workspaceId: found.workspaceId }
}

/** Resolve a coordinator without opening or creating a Bot home chat. */
export async function openFocusChat(entry: ActiveEntry, openLocal: (entry: ActiveEntry) => void) {
  const { chatId, nodeId } = entry
  if (entry.offline) return
  const nav = useNavigationStore.getState()
  if (entry.notification?.taskId != null && nodeId) {
    nav.showMain({ kind: 'board', view: 'board', nodeId }, entry.notification.taskId)
    return
  }
  if (chatId == null || entry.notification?.taskId != null) {
    if (!nodeId) openLocal(entry)
    return
  }
  if (reviewPendingChat(chatId, nodeId)) return
  return openChatDestination({ ...entry, chatId }, (workspaceId) => openLocal({ ...entry, workspaceId }))
}

export async function openChatDestination(
  entry: Pick<ActiveEntry, 'nodeId' | 'title' | 'workspaceId' | 'providerId'> & { chatId: number },
  openLocal: (workspaceId: number | null) => void,
  ownWorkspaceId?: number | null,
) {
  const { chatId, nodeId } = entry
  const nav = useNavigationStore.getState()
  const before = nav.main
  const current = () => before === useNavigationStore.getState().main
  const { owner, workspaceId: savedWorkspace } = await focusChatTarget(chatId, nodeId, ownWorkspaceId)
  if (!current()) return false
  if (owner) {
    nav.requestChatLatest(chatId)
    nav.showMain({ ...owner, nodeId })
    return
  }
  if (!nodeId) {
    openLocal(savedWorkspace ?? entry.workspaceId)
    return
  }

  const api = apiOn(nodeId)
  const ref = { nodeId, chatId }
  const existing = useEditorStore.getState().findChatTab(ref)
  const workspaceId = existing
    ? existing.workspaceId
    : (savedWorkspace ?? entry.workspaceId ?? (await api.chatHistoryGet(chatId, { limit: 1 })).workspaceId)
  if (!current()) return false
  if (workspaceId != null) {
    if (!findWorkspace(workspaceId, nodeId)) await useProjectStore.getState().loadRemoteProjects(nodeId)
    if (!current()) return false
    const workspace = findWorkspace(workspaceId, nodeId)
    if (!workspace) throw new Error('workspace_unavailable')
    useProjectStore.getState().setActiveWorkspace(workspaceId, workspace.projectId, nodeId)
  } else {
    useProjectStore.getState().setActiveWorkspace(null)
  }
  nav.showWorkbench()
  useEditorStore.getState().openChatTab(existing?.tabId ?? chatTabId(ref), entry.title, undefined, entry.providerId)
}
