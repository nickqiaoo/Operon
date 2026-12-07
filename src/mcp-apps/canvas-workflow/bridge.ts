import { App } from '@modelcontextprotocol/ext-apps'
import { useQuery } from '@tanstack/react-query'
import type { CanvasWorkflowListItem, CanvasWorkflowRun } from '@/types/canvas-workflow'
import type { ProviderModelsResponse } from '@/lib/provider-queries'
export const app = new App({ name: 'Canvas Workflows', version: '1.0.0' }, { tools: {} }, { autoResize: false })
export class ToolError extends Error {
  constructor(
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export async function invoke<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await app.callServerTool({ name, arguments: args })
  if (response.isError)
    throw new ToolError(
      response.content.find((c) => c.type === 'text')?.text ?? 'Workflow tool failed',
      response.structuredContent,
    )
  if (!response.structuredContent)
    throw Error(response.content.find((c) => c.type === 'text')?.text ?? 'Workflow tool failed')
  return response.structuredContent as T
}
// Build aliases replace the native panels' query modules inside this standalone bundle.
export function useCanvasWorkflows() {
  const q = useQuery({
    queryKey: ['workflows'],
    queryFn: () => invoke<{ workflows: CanvasWorkflowListItem[] }>('workflow_list'),
  })
  return { ...q, workflows: q.data?.workflows ?? [] }
}
export function useCanvasWorkflowCallers(id?: number) {
  return useQuery({
    queryKey: ['callers', id],
    enabled: !!id,
    queryFn: async () =>
      (
        await invoke<{
          callers: Array<{ name?: string; workflowId: number; workflowName: string; nodeName: string; keys: string[] }>
        }>('workflow_callers', { id })
      ).callers,
  })
}
export function useProviderModels(providerId?: string) {
  return useQuery({
    queryKey: ['models', providerId],
    enabled: !!providerId,
    queryFn: () => invoke<ProviderModelsResponse>('workflow_models', { providerId }),
  })
}
export const api = {
  canvasWorkflowListChildRuns: (runId: number) =>
    invoke<{ runs: CanvasWorkflowRun[] }>('workflow_child_runs', { runId }),
  canvasWorkflowDecide: (runId: number, nodeId: string, approved: boolean) =>
    invoke('workflow_decide', { runId, nodeId, approved }),
}
