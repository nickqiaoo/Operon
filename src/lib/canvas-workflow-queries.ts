import { queryOptions, useQuery } from '@tanstack/react-query'
import type { CanvasWorkflowListItem, CanvasWorkflowRun } from '@/types/canvas-workflow'
import { api } from './api'
import { queryClient } from './query-client'

/**
 * TanStack Query layer for canvas workflows: the library list (shared by the
 * canvas page, the sub-workflow picker and the cron editor), each workflow's
 * run history, a live run being polled, and the callers that feed it variables.
 */

export const canvasWorkflowKeys = {
  all: ['canvas-workflows'] as const,
  document: (id: number) => ["canvas-workflows", "document", id] as const,
  list: () => ['canvas-workflows', 'list'] as const,
  runs: (workflowId: number) => ['canvas-workflows', 'runs', workflowId] as const,
  run: (runId: number) => ['canvas-workflows', 'run', runId] as const,
  callers: (workflowId: number) => ['canvas-workflows', 'callers', workflowId] as const,
}

type CanvasWorkflowListResponse = Awaited<ReturnType<typeof api.canvasWorkflowList>>

const RUN_POLL_MS = 2_000
const NO_WORKFLOWS: CanvasWorkflowListItem[] = []

/** Every workspace's workflows; the canvas page filters by project itself. */
export const canvasWorkflowsQuery = queryOptions({
  queryKey: canvasWorkflowKeys.list(),
  queryFn: () => api.canvasWorkflowList(),
})

const selectWorkflows = (res: CanvasWorkflowListResponse) => res.workflows

export function useCanvasWorkflows(options?: { enabled?: boolean; poll?: boolean }) {
  const query = useQuery({
    ...canvasWorkflowsQuery,
    select: selectWorkflows,
    enabled: options?.enabled,
    refetchInterval: (q) =>
      options?.enabled && options.poll && q.state.data?.workflows.some((w) => w.lastRun?.status === "running")
        ? RUN_POLL_MS
        : false,
  })
  return { ...query, workflows: query.data ?? NO_WORKFLOWS }
}

/** Patch the cached library in place after a write, so it updates without a refetch. */
export function patchCanvasWorkflowList(update: (list: CanvasWorkflowListItem[]) => CanvasWorkflowListItem[]) {
  queryClient.setQueryData<CanvasWorkflowListResponse>(canvasWorkflowKeys.list(), (prev) =>
    prev ? { ...prev, workflows: update(prev.workflows) } : prev,
  )
}

/** The editor changes names, node counts and runs: re-list when leaving it. */
export function invalidateCanvasWorkflowList() {
  return queryClient.invalidateQueries({ queryKey: canvasWorkflowKeys.list() })
}

/** The latest 20 runs of one workflow. */
export function useCanvasWorkflowRuns(workflowId: number | undefined) {
  return useQuery({
    queryKey: canvasWorkflowKeys.runs(workflowId ?? 0),
    queryFn: async () => (await api.canvasWorkflowListRuns(workflowId!, 20)).runs,
    enabled: !!workflowId,
  })
}

export const isTerminalRun = (run: CanvasWorkflowRun | undefined) =>
  run?.status === 'success' || run?.status === 'error'

/** A run that was just started, polled every 2s until it finishes (or the poll fails). */
export const canvasRunQuery = (runId: number) => queryOptions({
  queryKey: canvasWorkflowKeys.run(runId),
  queryFn: async () => (await api.canvasWorkflowGetRun(runId)).run,
})

export function useCanvasWorkflowRun(runId: number | null) {
  return useQuery({
    ...canvasRunQuery(runId ?? 0),
    enabled: runId != null,
    // A failed poll ends the watch rather than retrying behind the user's back.
    retry: false,
    refetchInterval: (query) =>
      query.state.status === 'error' || isTerminalRun(query.state.data) ? false : RUN_POLL_MS,
  })
}

export function invalidateCanvasWorkflowRuns(workflowId: number) {
  return queryClient.invalidateQueries({ queryKey: canvasWorkflowKeys.runs(workflowId) })
}

/** Other workflows that call this one through a Sub-workflow node, with the keys each hands over. */
export function useCanvasWorkflowCallers(workflowId: number | undefined) {
  return useQuery({
    queryKey: canvasWorkflowKeys.callers(workflowId ?? 0),
    queryFn: async () => (await api.canvasWorkflowCallers(workflowId!)).callers,
    enabled: !!workflowId,
  })
}

// A reopened editor waits for the old editor’s final write before reading its buffer.
const pendingWrites = new Map<number, Promise<unknown>>()
const deleted = new Set<number>()
export const isWorkflowDeleted = (id: number) => deleted.has(id)

export function queueWorkflowWrite<T>(id: number, write: () => Promise<T>): Promise<T> {
  const result = (pendingWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(write)
  pendingWrites.set(id, result)
  const clear = () => { if (pendingWrites.get(id) === result) pendingWrites.delete(id) }
  void result.then(clear, clear)
  return result
}

export function loadWorkflowDocument(id: number) {
  return queryClient.fetchQuery({
    queryKey: canvasWorkflowKeys.document(id),
    queryFn: async () => {
      await pendingWrites.get(id)?.catch(() => {})
      return (await api.canvasWorkflowGet(id)).workflow
    },
    staleTime: 0,
  })
}

export function saveWorkflowDocument(id: number, input: Parameters<typeof api.canvasWorkflowUpdate>[1]) {
  return queueWorkflowWrite(id, async () => {
    if (deleted.has(id)) return
    const result = await api.canvasWorkflowUpdate(id, input)
    if (!result.workflow) throw new Error("Failed to save workflow")
    void invalidateCanvasWorkflowList()
  })
}

export function deleteWorkflowDocument(id: number) {
  return queueWorkflowWrite(id, async () => {
    await api.canvasWorkflowDelete(id)
    deleted.add(id)
    patchCanvasWorkflowList(items => items.filter(item => item.id !== id))
  })
}
