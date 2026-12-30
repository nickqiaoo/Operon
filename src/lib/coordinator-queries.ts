import { pullStage } from '@shared/project-delivery'
import { useEffect } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { useIntl, type IntlShape } from 'react-intl'
import type { CoordinatorOwner, CoordinatorWork, LogicalProject, OpenCoordinator, WorkItem } from '@shared/coordinators'
import { api } from './api'
import { ApiError } from './api-client'
import { sameChat } from './chat-ref'
import { apiOn, onNode } from './chat-api-context'
import { ensureCoordinatorEvents, projectsPollInterval, workPollInterval } from './coordinator-events'
import { queryClient } from './query-client'

/**
 * TanStack Query layer for Projects and Bots: each owns a main chat (its
 * Coordinator) on the machine that hosts it. A remote host has its own cache.
 */

const ownerKey = (owner: CoordinatorOwner): string =>
  owner.kind === 'project' ? `project/${owner.logicalProjectId}` : `bot/${owner.botId}`

export const coordinatorKeys = {
  all: ['coordinator'] as const,
  projects: (nodeId?: string) => onNode(['coordinator', 'logical-projects'] as const, nodeId),
  project: (id: string, nodeId?: string) => onNode(['coordinator', 'logical-project', id] as const, nodeId),
  work: (chatId: number, nodeId?: string) => onNode(['coordinator', 'work', chatId] as const, nodeId),
  open: (owner: CoordinatorOwner, nodeId?: string) => onNode(['coordinator', 'open', ownerKey(owner)] as const, nodeId),
  soul: (chatId: number, nodeId?: string) => onNode(['coordinator', 'soul', chatId] as const, nodeId),
}

const NO_PROJECTS: LogicalProject[] = []

export const logicalProjectsQuery = queryOptions({
  queryKey: coordinatorKeys.projects(),
  queryFn: async () => (await api.logicalProjectList()).items,
  staleTime: 30_000,
  refetchInterval: () => projectsPollInterval(),
})

/** Every Project on this machine, archived ones included (callers filter). */
export function useLogicalProjects(nodeId?: string) {
  useEffect(ensureCoordinatorEvents, [])
  const query = useQuery({
    ...logicalProjectsQuery,
    queryKey: coordinatorKeys.projects(nodeId),
    queryFn: async () => (await apiOn(nodeId).logicalProjectList()).items,
    refetchInterval: nodeId ? 30_000 : () => projectsPollInterval(),
  })
  return { ...query, projects: query.data ?? NO_PROJECTS }
}

/** One Project, seeded from the list so the page draws at once. */
export function useLogicalProject(id: string | null, nodeId?: string) {
  return useQuery({
    queryKey: coordinatorKeys.project(id ?? '', nodeId),
    queryFn: () => apiOn(nodeId).logicalProjectGet(id!),
    enabled: id != null,
    refetchInterval: nodeId ? 15_000 : false,
    initialData: () =>
      queryClient
        .getQueryData<LogicalProject[]>(coordinatorKeys.projects(nodeId))
        ?.find((p) => p.logicalProjectId === id),
    initialDataUpdatedAt: () => queryClient.getQueryState(coordinatorKeys.projects(nodeId))?.dataUpdatedAt,
    staleTime: 10_000,
  })
}

/** Put a Project the server just returned into both caches. */
export function storeLogicalProject(project: LogicalProject, nodeId?: string): void {
  const previous = queryClient.getQueryData<LogicalProject>(coordinatorKeys.project(project.logicalProjectId, nodeId))
  if (previous?.archived && !project.archived) {
    void queryClient.invalidateQueries({ queryKey: coordinatorKeys.open(project.coordinatorRef.owner, nodeId) })
  }
  queryClient.setQueryData(coordinatorKeys.project(project.logicalProjectId, nodeId), project)
  queryClient.setQueryData<LogicalProject[]>(coordinatorKeys.projects(nodeId), (prev) => {
    if (!prev) return prev
    const rest = prev.filter((p) => p.logicalProjectId !== project.logicalProjectId)
    return [project, ...rest]
  })
}

export async function archiveLogicalProject(
  project: LogicalProject,
  archived: boolean,
  nodeId?: string,
): Promise<void> {
  storeLogicalProject(
    await apiOn(nodeId).logicalProjectUpdate(project.logicalProjectId, { version: project.version, archived }),
    nodeId,
  )
}

export function invalidateLogicalProjects(id?: string, nodeId?: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: coordinatorKeys.projects(nodeId) }),
    id ? queryClient.invalidateQueries({ queryKey: coordinatorKeys.project(id, nodeId) }) : undefined,
  ]).then(() => undefined)
}

/**
 * The work a Coordinator holds: threads it started, chats linked to it, a Bot's
 * assigned tasks. The `coordinators` feed says when to read it again; polling
 * is the fallback (slow while the feed is live, see `coordinator-events.ts`).
 */
export function useCoordinatorWork(
  chatId: number | undefined,
  options?: { enabled?: boolean; nodeId?: string; host?: string },
) {
  useEffect(ensureCoordinatorEvents, [])
  return useQuery({
    queryKey: coordinatorKeys.work(chatId ?? 0, options?.nodeId),
    queryFn: async ({ queryKey, client }) => {
      const work = await apiOn(options?.nodeId).coordinatorWork(chatId!)
      return mergeOfflineWork(work, client.getQueryData<CoordinatorWork>(queryKey))
    },
    enabled: chatId != null && options?.enabled !== false,
    refetchInterval: (query) =>
      options?.nodeId ||
      query.state.data?.unavailableNodes.length ||
      (options?.host && query.state.data?.items.some((i) => i.chat.nodeId !== options.host))
        ? 10_000
        : workPollInterval(),
    staleTime: 2_000,
  })
}

/** Partial reads cannot turn an unreachable thread into a completed or missing one. */
export function mergeOfflineWork(work: CoordinatorWork, previous?: CoordinatorWork): CoordinatorWork {
  if (!previous || !work.unavailableNodes.length) return work
  const retained = previous.items.filter(
    (item) =>
      work.unavailableNodes.includes(item.chat.nodeId) && !work.items.some((next) => sameChat(next.chat, item.chat)),
  )
  return retained.length ? { ...work, items: [...work.items, ...retained] } : work
}

export function invalidateCoordinatorWork(chatId: number, nodeId?: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: coordinatorKeys.work(chatId, nodeId) })
}

/**
 * A Bot's (or Project's) main chat. Opening is idempotent on the server — a
 * Bot's first open creates its Home Chat — so it is read like any query.
 */
export function useOpenCoordinator(owner: CoordinatorOwner | null, nodeId?: string) {
  const { locale } = useIntl()
  const query = useQuery({
    queryKey: owner ? coordinatorKeys.open(owner, nodeId) : ['coordinator', 'open', 'none'],
    queryFn: () => apiOn(nodeId).coordinatorOpen(owner!, locale),
    enabled: owner != null,
    staleTime: 30_000,
    retry: false,
  })
  const { data, refetch } = query
  useEffect(() => {
    if (owner?.kind === 'bot' && data?.locale != null && data.locale !== locale) void refetch()
  }, [owner?.kind, locale, data?.locale, refetch])
  return query
}

/** The Bot whose Home Chat this is, among the ones opened this session. */
export function botOfHomeChat(chatId: number): number | undefined {
  for (const [key, data] of queryClient.getQueriesData<OpenCoordinator>({ queryKey: ['coordinator', 'open'] })) {
    if (key.length === 3 && data && data.ref.chatId === chatId && data.ref.owner.kind === 'bot')
      return data.ref.owner.botId
  }
  return undefined
}

/** The Project whose main chat this is (this machine's chats only). */
export function projectOfMainChat(chatId: number): LogicalProject | undefined {
  return queryClient.getQueryData(logicalProjectsQuery.queryKey)?.find((p) => p.coordinatorRef.chatId === chatId)
}

// --- How a WorkItem's state reads (PROJECTS-UI 3.5): one table for every surface. ---

export type WorkGroup = 'review' | 'landing' | 'needs' | 'working' | 'failed' | 'completed'

export const WORK_GROUP_ORDER: readonly WorkGroup[] = ['needs', 'review', 'working', 'failed', 'landing', 'completed']

export function workGroupOf(state: WorkItem['state']): WorkGroup {
  switch (state) {
    case 'needs_input':
      return 'needs'
    case 'working':
    case 'paused':
      return 'working'
    case 'failed':
    case 'interrupted':
      return 'failed'
    case 'completed':
    case 'cancelled':
    case 'idle':
      return 'completed'
  }
}

export function workGroupLabel(intl: IntlShape, group: WorkGroup): string {
  switch (group) {
    case 'review':
      return intl.formatMessage({ id: 'coordinator.group.review', defaultMessage: 'Ready for review' })
    case 'landing':
      return intl.formatMessage({ id: 'coordinator.group.landing', defaultMessage: 'Landing' })
    case 'needs':
      return intl.formatMessage({ id: 'coordinator.group.needs', defaultMessage: 'Needs you' })
    case 'working':
      return intl.formatMessage({ id: 'coordinator.group.working', defaultMessage: 'Working' })
    case 'failed':
      return intl.formatMessage({ id: 'coordinator.group.failed', defaultMessage: 'Failed' })
    case 'completed':
      return intl.formatMessage({ id: 'coordinator.group.completed', defaultMessage: 'Completed' })
  }
}

/** The state word on a row; null where the table shows none (idle in a card). */
export function workStateLabel(intl: IntlShape, state: WorkItem['state'], activity = false): string {
  if (activity && state === 'idle')
    return intl.formatMessage({ id: 'bots.activityEnded', defaultMessage: 'Turn ended' })
  switch (state) {
    case 'needs_input':
      return intl.formatMessage({ id: 'coordinator.state.needsInput', defaultMessage: 'Needs you' })
    case 'working':
      return intl.formatMessage({ id: 'coordinator.state.working', defaultMessage: 'Working' })
    case 'paused':
      return intl.formatMessage({ id: 'coordinator.state.paused', defaultMessage: 'Paused' })
    case 'failed':
      return intl.formatMessage({ id: 'coordinator.state.failed', defaultMessage: 'Failed' })
    case 'interrupted':
      return intl.formatMessage({ id: 'coordinator.state.interrupted', defaultMessage: 'Interrupted' })
    case 'completed':
      return intl.formatMessage({ id: 'coordinator.state.done', defaultMessage: 'Done' })
    case 'cancelled':
      return intl.formatMessage({ id: 'coordinator.state.stopped', defaultMessage: 'Stopped' })
    case 'idle':
      return intl.formatMessage({ id: 'coordinator.state.idle', defaultMessage: 'Idle' })
  }
}

export function itemGroup(item: WorkItem): WorkGroup {
  const group = workGroupOf(item.state)
  if (group !== 'completed' || item.state === 'cancelled' || !item.pulls?.length) return group
  const open = item.pulls.filter((p) => p.snapshot?.state === 'OPEN')
  if (open.some((p) => p.snapshot?.checks.failed.length || p.snapshot?.reviewDecision === 'CHANGES_REQUESTED'))
    return 'needs'
  if (open.some((p) => pullStage(p.snapshot) === 'review')) return 'review'
  return open.length && open.every((p) => pullStage(p.snapshot) === 'landing') ? 'landing' : group
}

export function groupWork(items: readonly WorkItem[]): Record<WorkGroup, WorkItem[]> {
  const groups: Record<WorkGroup, WorkItem[]> = {
    needs: [],
    review: [],
    working: [],
    failed: [],
    landing: [],
    completed: [],
  }
  for (const item of items) groups[itemGroup(item)].push(item)
  for (const group of WORK_GROUP_ORDER) groups[group].sort((a, b) => b.observedAt - a.observedAt)
  return groups
}

export function newOperationId(): string {
  return crypto.randomUUID()
}

// Missing resources have a domain code. An unregistered route returns a plain 404.
export function missingCoordinatorRoute(error: unknown) {
  return error instanceof ApiError && error.status === 404 && !error.code
}

/** What to tell the user when a Project / Bot request fails: by code, never the server's log text. */
export function coordinatorErrorMessage(intl: IntlShape, error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'chat_in_other_project':
        return intl.formatMessage({
          id: 'coordinator.error.chatInOtherProject',
          defaultMessage: 'This chat already belongs to another project.',
        })
      case 'incompatible_chat':
        return intl.formatMessage({
          id: 'coordinator.error.incompatibleChat',
          defaultMessage: "This chat can't become a project.",
        })
      case 'missing_project_coordinator':
        return intl.formatMessage({
          id: 'coordinator.error.missingCoordinator',
          defaultMessage: "This project's main chat is missing.",
        })
      case 'bot_not_in_project':
        return intl.formatMessage({
          id: 'coordinator.error.botNotInProject',
          defaultMessage: "Bots don't work in projects. Choose an agent and model.",
        })
      case 'peer_upgrade_required':
        return intl.formatMessage({
          id: 'coordinator.error.unsupported',
          defaultMessage: 'This feature is unavailable on this machine. Update Operon there and try again.',
        })
    }
    if (error.status === 409)
      return intl.formatMessage({
        id: 'coordinator.error.conflict',
        defaultMessage: 'This changed elsewhere. Reload and try again.',
      })
    if (missingCoordinatorRoute(error))
      return intl.formatMessage({
        id: 'coordinator.error.unsupported',
        defaultMessage: 'This feature is unavailable on this machine. Update Operon there and try again.',
      })
    if (error.status === 404)
      return intl.formatMessage({ id: 'coordinator.error.notFound', defaultMessage: 'It no longer exists.' })
    if (error.status === 422)
      return intl.formatMessage({
        id: 'coordinator.error.unavailable',
        defaultMessage: "That agent, model or folder isn't available here.",
      })
    if (error.status === 503)
      return intl.formatMessage({
        id: 'coordinator.error.offline',
        defaultMessage: "The machine can't be reached right now.",
      })
  }
  return intl.formatMessage({ id: 'coordinator.error.generic', defaultMessage: 'Something went wrong. Try again.' })
}
