import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { pendingApprovalForRun, decideApproval } from './approvals.js'
import { startCanvasWorkflowExecution, type CombinedStorage } from './index.js'
import type { CanvasInputNodeData } from '../../types/canvas-workflow.js'
import { record } from '../../../../shared/mcp-apps.js'

type Continuation = {
  workflowId: number
  runId?: number
  nodeId?: string
  approvalRunId?: number
  fields?: string[]
  expires: number
}
const continuations = new Map<string, Continuation>()
function ask(
  state: Omit<Continuation, 'expires'>,
  message: string,
  properties: Record<string, unknown>,
  required: string[],
) {
  const token = randomUUID()
  for (const [id, item] of continuations) if (item.expires < Date.now()) continuations.delete(id)
  continuations.set(token, { ...state, expires: Date.now() + 30 * 60_000 })
  return {
    resultType: 'input_required',
    content: [],
    requestState: { token, runId: state.runId },
    inputRequests: {
      form: {
        method: 'elicitation/create',
        params: { mode: 'form', message, requestedSchema: { type: 'object', properties, required } },
      },
    },
  }
}
export async function runFromApp(
  storage: CombinedStorage,
  workflowId: number,
  inputs: Record<string, string>,
  state: unknown,
  responses: unknown,
  settings: { maxConcurrency: number; approvalDefault: 'ask' | 'reject' },
  signal: AbortSignal,
) {
  const workflow = storage.getCanvasWorkflow(workflowId)
  if (!workflow) throw Error('Unknown workflow')
  let runId: number | undefined
  const token = record(state)?.token
  if (state !== undefined) {
    const pending = typeof token === 'string' && continuations.get(token)
    if (!pending || pending.workflowId !== workflowId || pending.expires < Date.now())
      throw Error('Workflow input has expired')
    continuations.delete(token as string)
    const form = record(record(responses)?.form)
    const content = record(form?.content)
    runId = pending.runId
    if (runId && pending.nodeId) {
      if (form?.action !== 'accept') return { run: storage.getCanvasRun(runId) }
      if (!['Approve', 'Reject'].includes(String(content?.decision))) throw Error('Missing approval decision')
      decideApproval(pending.approvalRunId ?? runId, pending.nodeId, {
        approved: content?.decision === 'Approve',
        comment: String(content?.comment ?? ''),
      })
    } else {
      if (form?.action !== 'accept') return { cancelled: true }
      for (const id of pending.fields ?? []) {
        const value = content?.[id]
        if (typeof value !== 'string' || !value.trim()) throw Error('Missing workflow input')
        inputs[id] = value
      }
    }
  }
  if (!runId) {
    const missing = workflow.nodes.filter(
      (n) => n.type === 'input' && !inputs[n.id]?.trim() && !(n.data as CanvasInputNodeData).prompt?.trim(),
    )
    if (missing.length)
      return ask(
        { workflowId, fields: missing.map((n) => n.id) },
        'Enter workflow inputs',
        Object.fromEntries(missing.map((n) => [n.id, { type: 'string', title: n.name }])),
        missing.map((n) => n.id),
      )
    runId = startCanvasWorkflowExecution(storage, workflowId, {
      inputs,
      maxConcurrency: settings.maxConcurrency,
      rejectApprovals: settings.approvalDefault === 'reject',
    }).runId
  }
  const deadline = Date.now() + 15_000
  for (;;) {
    const run = storage.getCanvasRun(runId)
    if (!run) throw Error('Run unavailable')
    const waiting = pendingApprovalForRun(runId, (id) => storage.getCanvasRun(id)?.parentRunId)
    if (waiting)
      return ask(
        { workflowId, runId, approvalRunId: waiting.runId, nodeId: waiting.nodeId },
        waiting.message || 'Review this workflow step',
        {
          decision: { type: 'string', title: 'Decision', enum: ['Approve', 'Reject'] },
          comment: { type: 'string', title: 'Comment (optional)' },
        },
        ['decision'],
      )
    if (!['pending', 'running'].includes(run.status) || Date.now() >= deadline) return { run }
    await delay(200, undefined, { signal })
  }
}
