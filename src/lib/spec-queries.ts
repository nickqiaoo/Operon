import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { SpecStage } from '@shared/spec'
import { api } from './api'
import { queryClient } from './query-client'

/**
 * TanStack Query layer for specs. One cache entry per spec serves every view
 * of it (the chat card, the task page, mobile), and stopping one refreshes the
 * rest through `invalidateSpec`.
 */

export const specKeys = {
  all: ['spec'] as const,
  view: (taskId: number) => ['spec', 'view', taskId] as const,
}

const POLL_MS = 2500

/** Refresh every mounted view of a spec after acting on it. */
export function invalidateSpec(taskId: number) {
  return queryClient.invalidateQueries({ queryKey: specKeys.view(taskId) })
}

/**
 * The record of the spec behind a task. `stage` is the task's own `specStage` where
 * the caller has it, so stopping it elsewhere refetches at once.
 */
export function useSpecView(taskId: number, stage?: SpecStage | null, enabled = true) {
  const query = useQuery({
    queryKey: specKeys.view(taskId),
    queryFn: async () => (await api.specGet(taskId)).spec,
    enabled,
    // A failed read shows its error at once.
    retry: false,
    // The workflow is retired: only one still running when it was can change by itself.
    refetchInterval: (q) => (q.state.data?.running ? POLL_MS : false),
  })

  const { refetch } = query
  useEffect(() => {
    if (enabled && stage !== undefined) void refetch()
  }, [stage, enabled, refetch])

  const error = query.error ? (query.error instanceof Error ? query.error.message : String(query.error)) : null
  return { spec: query.data ?? null, error }
}
