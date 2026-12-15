import { queryOptions, useQuery } from '@tanstack/react-query'
import type { CanvasWorkflowListItem } from '@/types/canvas-workflow'
import { api } from './api'
import { apiOn, onNode, useChatNodeId } from './chat-api-context'

/**
 * TanStack Query layer for canvas workflows: the library list (shared by the
 * sub-workflow picker and the cron editor), run lookup for chat banners, and
 * callers that feed a sub-workflow variables.
 */

const canvasWorkflowKeys = {
  list: () => ['canvas-workflows', 'list'] as const,
  run: (runId: number) => ['canvas-workflows', 'run', runId] as const,
  callers: (workflowId: number) => ['canvas-workflows', 'callers', workflowId] as const,
}

type CanvasWorkflowListResponse = Awaited<ReturnType<typeof api.canvasWorkflowList>>

const RUN_POLL_MS = 2_000
const NO_WORKFLOWS: CanvasWorkflowListItem[] = []

const selectWorkflows = (res: CanvasWorkflowListResponse) => res.workflows

export function useCanvasWorkflows(options?: { enabled?: boolean; poll?: boolean; nodeId?: string }) {
  const chatNode = useChatNodeId()
  const nodeId = options?.nodeId ?? chatNode
  const query = useQuery({
    queryKey: onNode(canvasWorkflowKeys.list(), nodeId),
    queryFn: () => apiOn(nodeId).canvasWorkflowList(),
    select: selectWorkflows,
    enabled: options?.enabled,
    refetchInterval: (q) =>
      options?.enabled && options.poll && q.state.data?.workflows.some((w) => w.lastRun?.status === 'running')
        ? RUN_POLL_MS
        : false,
  })
  return { ...query, workflows: query.data ?? NO_WORKFLOWS }
}

export const canvasRunQuery = (runId: number) =>
  queryOptions({
    queryKey: canvasWorkflowKeys.run(runId),
    queryFn: async () => (await api.canvasWorkflowGetRun(runId)).run,
  })

/** Other workflows that call this one through a Sub-workflow node, with the keys each hands over. */
export function useCanvasWorkflowCallers(workflowId: number | undefined) {
  return useQuery({
    queryKey: canvasWorkflowKeys.callers(workflowId ?? 0),
    queryFn: async () => (await api.canvasWorkflowCallers(workflowId!)).callers,
    enabled: !!workflowId,
  })
}
