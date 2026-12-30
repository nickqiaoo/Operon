import { useEffect } from 'react'
import { queryOptions, useQuery, useMutation, useMutationState, useQueries } from '@tanstack/react-query'
import type { CronjobTask, CronjobUpsertInput } from '@/types/cronjob'
import { toUpsertInput } from '@/components/cronjob/cronjobUtils'
import { apiFor, type Api } from './api'
import { nodeIdOf, nodeKeyOf } from './chat-ref'
import type { ProjectMachine } from './coordinator-machines'
import { subscribeEvents } from './event-stream'
import { queryClient } from './query-client'

const machineKey = (nodeId?: string) => ['cronjobs', nodeKeyOf(nodeId)] as const
export const cronjobKeys = {
  all: ['cronjobs'] as const,
  run: (nodeId?: string) => [...machineKey(nodeId), 'run'] as const,
  list: (nodeId?: string) => [...machineKey(nodeId), 'list'] as const,
  history: (id: number, nodeId?: string) => [...machineKey(nodeId), 'history', id] as const,
}

type CronjobListResponse = Awaited<ReturnType<Api['cronjobList']>>
type CronjobEventFrame =
  { type: 'sync'; runningJobIds: number[] } | { type: 'changed'; jobId: number; runningJobIds: number[] }

/** The running ids are part of each machine's snapshot, including the snapshot after reconnect. */
export function watchCronjobs(nodeId?: string) {
  let synced = false
  return subscribeEvents<CronjobEventFrame>(
    'cronjobs',
    {
      onEvent: (frame) => {
        queryClient.setQueryData<CronjobListResponse>(
          cronjobKeys.list(nodeId),
          (prev) => prev && { ...prev, runningJobIds: frame.runningJobIds },
        )
        if (frame.type === 'sync') {
          if (synced) void queryClient.invalidateQueries({ queryKey: machineKey(nodeId) })
          synced = true
        } else {
          void queryClient.invalidateQueries({ queryKey: cronjobKeys.list(nodeId) })
          void queryClient.invalidateQueries({ queryKey: cronjobKeys.history(frame.jobId, nodeId) })
        }
      },
    },
    nodeId,
  )
}

export function useCronjobEvents(enabled = true) {
  useEffect(() => {
    if (!enabled) return
    const subscription = watchCronjobs()
    return () => subscription.close()
  }, [enabled])
}

export const cronjobsQueryFor = (nodeId?: string) =>
  queryOptions({
    queryKey: cronjobKeys.list(nodeId),
    queryFn: () => apiFor(nodeId).cronjobList(),
  })

export const cronjobsQuery = cronjobsQueryFor()

/** The mobile screen only displays schedules on its current machine. */
export function useCronjobs(enabled = true) {
  return useQuery({ ...cronjobsQuery, enabled, select: (res) => res.cronjobs })
}

export function useMachineSchedules(machines: ProjectMachine[], visible: boolean) {
  const queries = useQueries({
    queries: machines.map(({ remoteId, online }) => ({
      ...cronjobsQueryFor(remoteId),
      enabled: visible && online,
      retry: false,
      refetchInterval: (query: { state: { status: string } }) =>
        query.state.status === 'error' ? 15_000 : (false as const),
    })),
  })
  const connected = visible
    ? machines
        .filter((m) => m.online)
        .map((m) => m.nodeId)
        .join(',')
    : ''
  useEffect(() => {
    if (!connected) return
    const streams = connected.split(',').map((key) => watchCronjobs(nodeIdOf(key)))
    return () => streams.forEach((stream) => stream.close())
  }, [connected])
  return machines.map((machine, index) => {
    const query = queries[index]
    return {
      ...machine,
      query,
      online: machine.online && !query.isError,
      jobs: query.data?.cronjobs ?? [],
      running: query.data?.runningJobIds ?? [],
    }
  })
}

export function useCronjobHistory(id: number, enabled = true, nodeId?: string) {
  return useQuery({
    enabled,
    queryKey: cronjobKeys.history(id, nodeId),
    queryFn: async () => (await apiFor(nodeId).cronjobHistory(id)).history,
  })
}

/** Bind requests and cache updates to the same machine even when the user navigates during a write. */
export function cronjobActionsFor(nodeId?: string) {
  const api = apiFor(nodeId)
  function patchList(update: (jobs: CronjobTask[]) => CronjobTask[]) {
    queryClient.setQueryData<CronjobListResponse>(
      cronjobKeys.list(nodeId),
      (prev) => prev && { ...prev, cronjobs: update(prev.cronjobs) },
    )
  }
  function replaceJob(job: CronjobTask) {
    patchList((jobs) => jobs.map((item) => (item.id === job.id ? job : item)))
  }
  async function update(id: number, input: CronjobUpsertInput) {
    const { cronjob } = await api.cronjobUpdate(id, input)
    replaceJob(cronjob)
    return cronjob
  }
  return {
    update,
    setEnabled: (job: CronjobTask, enabled: boolean) => update(job.id, { ...toUpsertInput(job), enabled }),
    async create(input: CronjobUpsertInput) {
      const { cronjob } = await api.cronjobCreate(input)
      patchList((jobs) => [cronjob, ...jobs.filter((item) => item.id !== cronjob.id)])
      return cronjob
    },
    async remove(id: number) {
      await api.cronjobDelete(id)
      patchList((jobs) => jobs.filter((item) => item.id !== id))
      queryClient.removeQueries({ queryKey: cronjobKeys.history(id, nodeId) })
    },
    async run(job: CronjobTask) {
      const result = await api.cronjobRun(job.id)
      if (result.cronjob) replaceJob(result.cronjob)
      void queryClient.invalidateQueries({ queryKey: cronjobKeys.history(job.id, nodeId) })
      return result
    },
  }
}

export function useCronjobActions(nodeId?: string) {
  const actions = cronjobActionsFor(nodeId)
  const mutationKey = cronjobKeys.run(nodeId)
  const { mutateAsync: run } = useMutation({ mutationKey, mutationFn: actions.run })
  const starting = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (mutation) => (mutation.state.variables as CronjobTask).id,
  })
  return { ...actions, run, runningIds: new Set(starting) }
}
