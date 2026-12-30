import type { CoordinatorChange, LogicalProject } from '@shared/coordinators'
import { subscribeEvents } from './event-stream'
import { queryClient } from './query-client'
import type { SseSubscription } from './sse'

/**
 * Live updates for Projects and Bots: this machine's `coordinators` channel on
 * the shared `/api/events` connection. A frame says what changed; the matching
 * queries are read again. Polling stays as the fallback: slow while the feed is
 * live, quick while it's down or the server is too old to offer it.
 */

export type CoordinatorFeedState = 'connecting' | 'live' | 'down' | 'unsupported'

let feedState: CoordinatorFeedState = 'connecting'
let subscription: SseSubscription | null = null
let openedBefore = false

export function coordinatorFeedState(): CoordinatorFeedState {
  return feedState
}

/** How often a Coordinator's work is read again besides the feed. */
export function workPollInterval(): number {
  return feedState === 'live' ? 60_000 : 5_000
}

/** How often the Project list is read again besides the feed. */
export function projectsPollInterval(): number {
  return feedState === 'live' ? 5 * 60_000 : 30_000
}

// Keys spelled out rather than imported from coordinator-queries, which imports
// this file; they must match `coordinatorKeys` (on this machine: no node part).
const ALL = ['coordinator'] as const
const PROJECTS = ['coordinator', 'logical-projects'] as const
const projectKey = (id: string) => ['coordinator', 'logical-project', id] as const
const workKey = (chatId: number) => ['coordinator', 'work', chatId] as const

function projectById(id: string): LogicalProject | undefined {
  return (
    queryClient.getQueryData<LogicalProject>(projectKey(id)) ??
    queryClient.getQueryData<LogicalProject[]>(PROJECTS)?.find((p) => p.logicalProjectId === id)
  )
}

function projectWork(id: string): void {
  const project = projectById(id)
  if (project) workChanged(project.coordinatorRef.chatId)
}

// Work lists changed while their read was already on the way. Each is read
// once more when that read lands, instead of cancelling it for a new one.
const staleWork = new Set<number>()
let stopWatchingWork: (() => void) | null = null

function watchWorkReads(): void {
  if (stopWatchingWork) return
  stopWatchingWork = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return
    const [scope, kind, chatId] = event.query.queryKey
    if (scope !== 'coordinator' || kind !== 'work' || typeof chatId !== 'number') return
    if (event.query.state.fetchStatus !== 'idle' || !staleWork.delete(chatId)) return
    void queryClient.invalidateQueries({ queryKey: workKey(chatId) })
  })
}

/** Read a work list again, reusing a read already in flight and repeating it once if needed. */
function workChanged(chatId: number): void {
  if (queryClient.isFetching({ queryKey: workKey(chatId) }) > 0) {
    watchWorkReads()
    staleWork.add(chatId)
    return
  }
  void queryClient.invalidateQueries({ queryKey: workKey(chatId) })
}

/** Apply one frame. Exported for tests. */
export function applyCoordinatorChange(change: CoordinatorChange): void {
  switch (change.type) {
    case 'project-changed': {
      // Our own save already put this version (or a newer one) in the cache.
      const known = projectById(change.logicalProjectId)
      if (known && known.version >= change.version) return
      void queryClient.invalidateQueries({ queryKey: PROJECTS })
      void queryClient.invalidateQueries({ queryKey: projectKey(change.logicalProjectId) })
      return
    }
    case 'links-changed':
      void queryClient.invalidateQueries({ queryKey: PROJECTS })
      void queryClient.invalidateQueries({ queryKey: projectKey(change.logicalProjectId) })
      // What the Project holds is its links: its work list changes with them.
      projectWork(change.logicalProjectId)
      return
    case 'soul-changed':
      void queryClient.invalidateQueries({ queryKey: [...ALL, 'soul', change.coordinatorChatId] })
      return
    case 'schedules-changed':
      void queryClient.invalidateQueries({ queryKey: [...ALL, 'schedules', change.coordinatorChatId] })
      return
    case 'memory-changed':
      // The agent's folder: its notes, and a project's rules.
      void queryClient.invalidateQueries({ queryKey: [...ALL, 'memory', change.coordinatorChatId] })
      void queryClient.invalidateQueries({ queryKey: [...ALL, 'rules', change.coordinatorChatId] })
      return
    case 'work-changed':
      workChanged(change.coordinatorChatId)
      return
  }
}

/**
 * Attach the listener once; it stays for the session. Detaching on unmount
 * would drop frames while the channel is still on the wire (see
 * `event-stream.ts`), so pages come and go without touching it.
 */
export function ensureCoordinatorEvents(): void {
  if (subscription) return
  subscription = subscribeEvents<CoordinatorChange>('coordinators', {
    onEvent: applyCoordinatorChange,
    onOpen: () => {
      feedState = 'live'
      // A reconnect: whatever changed while it was down was never sent.
      if (openedBefore) {
        staleWork.clear()
        void queryClient.invalidateQueries({ queryKey: ALL })
      }
      openedBefore = true
    },
    onError: () => {
      if (feedState !== 'unsupported') feedState = 'down'
    },
    onUnsupported: () => {
      feedState = 'unsupported'
    },
  })
}

/** Test seam. */
export function resetCoordinatorEventsForTests(): void {
  subscription?.close()
  subscription = null
  stopWatchingWork?.()
  stopWatchingWork = null
  staleWork.clear()
  feedState = 'connecting'
  openedBefore = false
}
