import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { queryOptions, useQuery, useMutation, useMutationState } from '@tanstack/react-query'
import type { CronjobTask, CronjobUpsertInput } from '@/types/cronjob'
import { toUpsertInput } from '@/components/cronjob/cronjobUtils'
import { api } from './api'
import { subscribeEvents } from './event-stream'
import { queryClient } from './query-client'
import type { SseSubscription } from './sse'

/**
 * TanStack Query layer for scheduled tasks. The desktop page and the mobile
 * screen share one cached list and live-update via the shared `/api/events`
 * `cronjobs` SSE channel (plus `chat-status` for per-chat streaming &
 * approval-waiting state) — no polling required.
 */

export const cronjobKeys = {
  all: ['cronjobs'] as const,
  run: ['cronjobs', 'run'] as const,
  list: () => ['cronjobs', 'list'] as const,
  history: (id: number) => ['cronjobs', 'history', id] as const,
}

type CronjobListResponse = Awaited<ReturnType<typeof api.cronjobList>>

type CronjobEventFrame =
  | { type: 'sync'; runningJobIds: number[] }
  | { type: 'changed'; jobId: number; runningJobIds: number[] }

let serverRunningJobIds: number[] = []
const runningListeners = new Set<() => void>()
let eventSubscription: SseSubscription | null = null
let syncedOnce = false

function setServerRunningJobIds(next: number[]) {
  if (
    next.length === serverRunningJobIds.length &&
    next.every((id, index) => id === serverRunningJobIds[index])
  ) {
    return
  }
  serverRunningJobIds = next
  for (const listener of runningListeners) listener()
}

function subscribeRunningJobIds(listener: () => void): () => void {
  runningListeners.add(listener)
  return () => {
    runningListeners.delete(listener)
  }
}

function getServerRunningJobIds(): number[] {
  return serverRunningJobIds
}

/**
 * Keep the shared `/api/events` `cronjobs` listener attached once opened.
 * `event-stream.ts` keeps a joined channel on the wire even after its last
 * subscriber leaves (dropping frames in the meantime and skipping reconnect on
 * re-subscribe), so detaching when the user navigates into a run's chat tab
 * caused the "run ended" frame to be dropped and left stale running dots.
 */
function ensureCronjobEventStream() {
  if (eventSubscription) return
  eventSubscription = subscribeEvents<CronjobEventFrame>('cronjobs', {
    onEvent: (frame) => {
      if (frame.type === 'sync') {
        setServerRunningJobIds(frame.runningJobIds)
        if (syncedOnce) {
          void queryClient.invalidateQueries({ queryKey: cronjobKeys.all })
        }
        syncedOnce = true
        return
      }
      if (frame.type === 'changed') {
        setServerRunningJobIds(frame.runningJobIds)
        void queryClient.invalidateQueries({ queryKey: cronjobKeys.list() })
        void queryClient.invalidateQueries({ queryKey: cronjobKeys.history(frame.jobId) })
      }
    },
  })
}

/** Subscribe to real-time schedule lifecycle updates on the shared `/api/events` stream. */
export function useCronjobEvents(enabled = true) {
  useEffect(() => {
    if (!enabled) return
    ensureCronjobEventStream()
  }, [enabled])
}

export const cronjobsQuery = queryOptions({
  queryKey: cronjobKeys.list(),
  queryFn: async () => {
    const res = await api.cronjobList()
    if (res.runningJobIds) setServerRunningJobIds(res.runningJobIds)
    return res
  },
})

const selectCronjobs = (res: CronjobListResponse) => res.cronjobs

/** Every scheduled task, unsorted (callers sort for their own layout). */
export function useCronjobs(enabled = true) {
  return useQuery({ ...cronjobsQuery, enabled, select: selectCronjobs })
}

/** Run history of one task. Keyed by id, so switching tasks never shows the previous one's runs. */
export function useCronjobHistory(id: number, enabled = true) {
  return useQuery({
    enabled,
    queryKey: cronjobKeys.history(id),
    queryFn: async () => (await api.cronjobHistory(id)).history,
  })
}

function patchList(update: (jobs: CronjobTask[]) => CronjobTask[]) {
  queryClient.setQueryData<CronjobListResponse>(cronjobKeys.list(), (prev) =>
    prev ? { ...prev, cronjobs: update(prev.cronjobs) } : prev,
  )
}

function replaceJob(job: CronjobTask) {
  patchList((jobs) => jobs.map((item) => (item.id === job.id ? job : item)))
}

/** Writes for scheduled tasks; each one patches the cached list with the server's answer. */
export function useCronjobActions() {
  const startingIds = new Set(useStartingSchedules())

  const create = useCallback(async (input: CronjobUpsertInput) => {
    const { cronjob } = await api.cronjobCreate(input)
    patchList((jobs) => [cronjob, ...jobs])
    return cronjob
  }, [])

  const update = useCallback(async (id: number, input: CronjobUpsertInput) => {
    const { cronjob } = await api.cronjobUpdate(id, input)
    replaceJob(cronjob)
    return cronjob
  }, [])

  const remove = useCallback(async (id: number) => {
    await api.cronjobDelete(id)
    patchList((jobs) => jobs.filter((item) => item.id !== id))
    queryClient.removeQueries({ queryKey: cronjobKeys.history(id) })
  }, [])

  const setEnabled = useCallback(
    (job: CronjobTask, enabled: boolean) => update(job.id, { ...toUpsertInput(job), enabled }),
    [update],
  )

  const { mutateAsync: run } = useMutation({
    mutationKey: cronjobKeys.run,
    mutationFn: async (job: CronjobTask) => {
      const result = await api.cronjobRun(job.id)
      if (result.cronjob) replaceJob(result.cronjob)
      void queryClient.invalidateQueries({ queryKey: cronjobKeys.history(job.id) })
      return result
    },
  })

  return { create, update, remove, setEnabled, run, runningIds: startingIds }
}

/** Schedules whose manual "Run now" launch request is currently in flight. */
function useStartingSchedules() {
  return useMutationState({
    filters: { mutationKey: cronjobKeys.run, status: 'pending' },
    select: (mutation) => (mutation.state.variables as CronjobTask).id,
  })
}

/** Schedules currently executing in the background (server-reported + just-clicked). */
export function useRunningSchedules() {
  const starting = useStartingSchedules()
  const activeOnServer = useSyncExternalStore(subscribeRunningJobIds, getServerRunningJobIds)
  if (starting.length === 0) return activeOnServer
  if (activeOnServer.length === 0) return starting
  return [...new Set([...activeOnServer, ...starting])]
}
