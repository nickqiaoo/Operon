import type { EditorTab } from '@/types/editor'
import type { Notification } from '@/types/notification'
import { isAssistantNotification } from '@/types/notification'
import { chatKey, chatRefFromTabId, chatRefOfTab, localChat, type ChatKey } from '@/lib/chat-ref'

/**
 * The sidebar's Active list: one row per conversation in play, across every
 * project and workspace, grouped by whose turn it is.
 *
 * - `needs`: blocked on the user (an approval or question), or a board item asking for them.
 * - `done`: finished a turn the user has not looked at yet.
 * - `running`: mid-turn.
 * - `recent`: the latest conversations with activity, so getting back to one is one click.
 *
 * A conversation is the unit, not a tab: it can show here with no tab open (the
 * user closed it, or it was driven from the phone), and opening it brings the
 * tab back. A chat shows once, in its most urgent group.
 */
export type ActiveGroup = 'needs' | 'done' | 'running' | 'recent'

export const ACTIVE_GROUPS: readonly ActiveGroup[] = ['needs', 'done', 'running', 'recent']

/** App's `openChat`: focuses the chat's tab wherever it is, else opens one in its workspace. */
export type OpenChat = (target: { chatId: number; workspaceId?: number; title?: string; subAgent?: boolean }) => void

export interface RecentChat {
  id: number
  botId?: number
  title: string
  updatedAt: number
  workspaceId?: number | null
  providerId?: string
}

export interface ActiveEntry {
  nodeId?: string
  botId?: number
  machine?: string
  offline?: boolean
  syncedAt?: number
  key: string
  group: ActiveGroup
  chatId?: number
  /** The history list excludes coordinator homes and supplies the workspace, including null. */
  fromHistory?: boolean
  /** Where the chat's tab is open, if it is. The only way in for a tab whose chat is not saved yet. */
  tab?: { workspaceId: number | null; tabId: string }
  /** The unread inbox row behind this entry: the way in for a board item, which has no chat. */
  notification?: Notification
  /**
   * Unread rows of the external agents folded into this lead conversation (see
   * `ActiveInput.parentOfChat`): read along with it by "Mark all read".
   */
  childNotifications?: Notification[]
  /**
   * The conversation's other unread rows: a task session can have both its
   * chat's row and its task's row. Read together with `notification`, since
   * they are one row here.
   */
  relatedNotifications?: Notification[]
  title: string
  /** The title is a notification's (a server template the UI localizes), not the chat's own. */
  titleFromNotification?: boolean
  /** The agent the chat runs on, for its icon. Absent for board items and chats only an inbox row knows. */
  providerId?: string
  workspaceId: number | null
  projectId: number | null
  /** Orders a group: the latest activity known. */
  at: number
}

export interface ActiveInput {
  /** Every editor bucket, the current one with its live tabs. */
  buckets: ReadonlyArray<{ workspaceId: number | null; tabs: readonly EditorTab[] }>
  /** The user's conversations, most recently active first (server-side, so tabs need not be open). */
  recentChats: readonly RecentChat[]
  /** Unread inbox rows, any order. */
  unread: readonly Notification[]
  /** This machine's chats only (see `nodeChatIds`). */
  pendingChatIds: ReadonlySet<number>
  runningChatIds: ReadonlySet<number>
  streamingTabIds: ReadonlySet<string>
  unseenTabIds: ReadonlySet<string>
  projectOfWorkspace: (workspaceId: number) => number | null
  recentLimit?: number
  /**
   * External agents' conversations, by the conversation that dispatched them.
   * An agent does not get a row of its own: it is part of its lead's work, so it
   * lifts the lead's row instead (running, finished). Only one waiting on the user
   * keeps its own row, since that is where the approval or question is answered.
   */
  parentOfChat?: ReadonlyMap<number, number>
  /**
   * Also list unread board / device notices that ask nothing of the user (a
   * task finished, a phone paired), as `done`. The sidebar's Focus view does:
   * it replaced the Inbox page, so an unread notice has nowhere else to show.
   */
  includeInfo?: boolean
}

const DEFAULT_RECENT_LIMIT = 20

const GROUP_RANK: Record<ActiveGroup, number> = { needs: 0, done: 1, running: 2, recent: 3 }

export function chatIdOfTab(tab: EditorTab): number | undefined {
  if (tab.chatId != null) return tab.chatId
  const match = /^chat:(\d+)$/.exec(tab.id)
  return match ? Number(match[1]) : undefined
}

/** The tab-holding part of the editor store a chat-to-tab lookup reads. */
export interface TabBuckets {
  tabs: EditorTab[]
  workspaceStates: Record<string, { tabs: EditorTab[] }>
}

let tabIndexCache: { tabs: EditorTab[]; states: TabBuckets['workspaceStates']; index: Map<ChatKey, string> } | null =
  null

/**
 * Which tab shows each conversation, built once per change to the tabs and
 * shared by every row that asks, instead of each row scanning every bucket.
 * The current workspace's tabs win over other buckets; side chats never
 * count. A remote chat matches only a tab of its machine, a local chat only a
 * tab with no machine, so a remote chat 12 never finds this machine's chat 12.
 */
export function chatTabIndex(state: TabBuckets): Map<ChatKey, string> {
  if (tabIndexCache?.tabs === state.tabs && tabIndexCache.states === state.workspaceStates) return tabIndexCache.index
  const index = new Map<ChatKey, string>()
  const add = (tab: EditorTab) => {
    if (tab.type !== 'chat' || tab.isSideChat) return
    const remote = chatRefOfTab(tab) ?? chatRefFromTabId(tab.id)
    const local = tab.nodeId ? undefined : chatIdOfTab(tab)
    const key = remote?.nodeId ? chatKey(remote) : local != null ? chatKey(localChat(local)) : undefined
    if (key && !index.has(key)) index.set(key, tab.id)
  }
  state.tabs.forEach(add)
  for (const bucket of Object.values(state.workspaceStates)) bucket.tabs.forEach(add)
  tabIndexCache = { tabs: state.tabs, states: state.workspaceStates, index }
  return index
}

interface Candidate {
  chatId: number
  botId?: number
  title?: string
  titleFromNotification?: boolean
  providerId?: string
  workspaceId?: number | null
  at: number
  tab?: { workspaceId: number | null; tabId: string }
  notification?: Notification
  /** Unread rows on this chat that `notification` outranked. */
  others: Notification[]
  inRecent: boolean
}

/** A notice that tells the user something ended, rather than that work moved or waits on them. */
function isNewsOnly(n: Notification): boolean {
  if (n.severity === 'action') return false
  return n.chatId == null || n.kind === 'task_done' || n.kind === 'task_failed'
}

export function buildActiveEntries(input: ActiveInput): ActiveEntry[] {
  const projectOf = (workspaceId: number | null | undefined) =>
    workspaceId == null ? null : input.projectOfWorkspace(workspaceId)
  const candidates = new Map<number, Candidate>()
  const candidate = (chatId: number) => {
    let found = candidates.get(chatId)
    if (!found) {
      found = { chatId, at: 0, others: [], inRecent: false }
      candidates.set(chatId, found)
    }
    return found
  }
  const entries: ActiveEntry[] = []
  const runningChatIds = new Set(input.runningChatIds)
  const unseenChatIds = new Set<number>()

  input.recentChats.forEach((chat) => {
    const c = candidate(chat.id)
    c.botId = chat.botId
    c.title = chat.title
    c.providerId = chat.providerId
    c.workspaceId = chat.workspaceId ?? null
    c.at = Math.max(c.at, chat.updatedAt)
    c.inRecent = true
  })

  for (const bucket of input.buckets) {
    for (const tab of bucket.tabs) {
      if (tab.type !== 'chat' || tab.isSideChat) continue
      // These lists are this machine's conversations; a tab showing another
      // machine's chat would alias a local one of the same id.
      if (tab.nodeId) continue
      const chatId = chatIdOfTab(tab)
      const streaming = input.streamingTabIds.has(tab.id)
      if (chatId == null) {
        // A new conversation's first turn, before the server has given it an id.
        if (streaming) {
          entries.push({
            key: `tab:${tab.id}`,
            group: 'running',
            tab: { workspaceId: bucket.workspaceId, tabId: tab.id },
            title: tab.title,
            providerId: tab.providerId,
            workspaceId: bucket.workspaceId,
            projectId: projectOf(bucket.workspaceId),
            at: Number.MAX_SAFE_INTEGER,
          })
        }
        continue
      }
      const c = candidate(chatId)
      // The same chat open twice (an older build could do that) keeps the first tab.
      if (c.tab) continue
      c.tab = { workspaceId: bucket.workspaceId, tabId: tab.id }
      // The tab's bucket is where it is shown; its live title beats the listed one.
      c.workspaceId = bucket.workspaceId
      c.title = tab.title || c.title
      c.providerId = tab.providerId ?? c.providerId
      // The streaming store hears a mounted panel's turn before the server's turn status frame.
      if (streaming) runningChatIds.add(chatId)
      if (input.unseenTabIds.has(tab.id)) unseenChatIds.add(chatId)
    }
  }

  for (const n of input.unread) {
    if (isAssistantNotification(n)) continue
    // Finished tasks and paired devices are news rather than work in progress:
    // only the Focus view lists them. (An agent's reply on a task is not news:
    // it is a conversation that moved, like a finished chat turn.)
    if (isNewsOnly(n) && !input.includeInfo) continue
    if (n.chatId == null) {
      // A board item with no session to show it by.
      entries.push({
        key: `notification:${n.id}`,
        group: n.severity === 'action' ? 'needs' : 'done',
        notification: n,
        title: n.title,
        titleFromNotification: true,
        workspaceId: n.workspaceId,
        projectId: n.projectId ?? projectOf(n.workspaceId),
        at: n.updatedAt,
      })
      continue
    }
    const c = candidate(n.chatId)
    if (n.kind === 'bot_message' || n.kind === 'chat_complete' || n.kind === 'chat_needs_input') {
      c.botId ??= n.agentId ?? undefined
    }
    // `needs` beats `done`; within a kind, the newest row speaks for the chat.
    const better =
      !c.notification ||
      (n.severity === 'action' && c.notification.severity !== 'action') ||
      (n.severity === c.notification.severity && n.updatedAt > c.notification.updatedAt)
    if (better) {
      if (c.notification) c.others.push(c.notification)
      c.notification = n
    } else {
      c.others.push(n)
    }
    if (c.title === undefined) {
      c.title = n.title
      c.titleFromNotification = true
    }
    if (c.workspaceId === undefined) c.workspaceId = n.workspaceId
    c.at = Math.max(c.at, n.updatedAt)
  }

  const groupOf = (c: Candidate): ActiveGroup | null =>
    input.pendingChatIds.has(c.chatId) || c.notification?.severity === 'action'
      ? 'needs'
      : runningChatIds.has(c.chatId)
        ? 'running'
        : unseenChatIds.has(c.chatId) || c.notification != null
          ? 'done'
          : c.inRecent
            ? 'recent'
            : null

  // Fold each external agent into its lead, unless it waits on the user or the
  // lead is not known here (no title to show it by): then it keeps its own row.
  const folded = new Map<number, { group: ActiveGroup | null; at: number; notifications: Notification[] }>()
  const foldedAway = new Set<number>()
  for (const c of candidates.values()) {
    const parentId = input.parentOfChat?.get(c.chatId)
    if (parentId == null) continue
    const group = groupOf(c)
    if (group === 'needs') continue
    const parent = candidates.get(parentId)
    if (!parent || parent.title === undefined) continue
    foldedAway.add(c.chatId)
    const into = folded.get(parentId) ?? { group: null, at: 0, notifications: [] }
    if (group && group !== 'recent' && (into.group == null || GROUP_RANK[group] < GROUP_RANK[into.group]))
      into.group = group
    into.at = Math.max(into.at, c.at)
    if (c.notification && c.notification.readAt == null) into.notifications.push(c.notification)
    into.notifications.push(...c.others)
    folded.set(parentId, into)
  }

  const recent: ActiveEntry[] = []
  for (const c of candidates.values()) {
    if (foldedAway.has(c.chatId)) continue
    const own = groupOf(c)
    const children = folded.get(c.chatId)
    const group: ActiveGroup | null =
      children?.group != null && (own == null || GROUP_RANK[children.group] < GROUP_RANK[own]) ? children.group : own
    // Running or blocked chats nobody listed (a sub-agent, a teammate) have nothing to show them by.
    if (!group || c.title === undefined) continue
    const workspaceId = c.workspaceId ?? null
    const entry: ActiveEntry = {
      key: `chat:${c.chatId}`,
      group,
      chatId: c.chatId,
      fromHistory: c.inRecent,
      tab: c.tab,
      notification: c.notification,
      ...(children?.notifications.length ? { childNotifications: children.notifications } : {}),
      ...(c.others.length ? { relatedNotifications: c.others } : {}),
      title: c.title,
      titleFromNotification: c.titleFromNotification,
      botId: c.botId,
      providerId: c.providerId,
      workspaceId,
      projectId: c.notification?.projectId ?? projectOf(workspaceId),
      at: Math.max(c.at, children?.at ?? 0),
    }
    if (group === 'recent') recent.push(entry)
    else entries.push(entry)
  }

  entries.sort((a, b) => GROUP_RANK[a.group] - GROUP_RANK[b.group] || b.at - a.at)
  recent.sort((a, b) => b.at - a.at)
  return [...entries, ...recent.slice(0, input.recentLimit ?? DEFAULT_RECENT_LIMIT)]
}

/** The Focus view's top section (and the phone's inbox): every row but the plain recent ones. */
export function focusPriorityEntries(entries: readonly ActiveEntry[]): ActiveEntry[] {
  return entries.filter((entry) => entry.group !== 'recent')
}

/** The unread notices behind these rows: what "Mark all read" reads. */
export function unreadNotificationIds(entries: readonly ActiveEntry[]): number[] {
  return entries.flatMap((entry) => [
    ...(entry.notification && entry.notification.readAt == null ? [entry.notification.id] : []),
    ...(entry.relatedNotifications ?? []).map((n) => n.id),
    ...(entry.childNotifications ?? []).map((n) => n.id),
  ])
}

/** The row's own unread rows (not its folded agents'): what opening or dismissing it reads. */
export function entryNotificationIds(entry: ActiveEntry): number[] {
  return [entry.notification, ...(entry.relatedNotifications ?? [])]
    .filter((n): n is Notification => n != null && n.readAt == null)
    .map((n) => n.id)
}

/**
 * The unread notice whose reading takes this row off the priority list, so
 * dismissing the row means reading it. Null when the row would stay anyway: a
 * running turn, or a chat blocked on an approval no notice speaks for.
 */
export function dismissibleNotification(entry: ActiveEntry): Notification | null {
  const notification = entry.notification
  if (!notification || notification.readAt != null) return null
  if (entry.group === 'running') return null
  if (entry.group === 'needs' && notification.severity !== 'action') return null
  return notification
}

/** How many rows want the user: the rail badge. */
export function activeAttentionCounts(entries: readonly ActiveEntry[]): { needs: number; done: number } {
  let needs = 0
  let done = 0
  for (const entry of entries) {
    if (entry.group === 'needs') needs += 1
    else if (entry.group === 'done') done += 1
  }
  return { needs, done }
}
