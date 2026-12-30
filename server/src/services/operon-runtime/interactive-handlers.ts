import { randomUUID } from 'crypto'
import type { ApprovalHandler, ApprovalRequest, ApprovalResponse, QuestionHandler, QuestionResult } from 'operon-agents'
import {
  chooseApprovalOption,
  type ApprovalOption,
  type PermissionDecision,
  type RuntimeStreamPart,
} from '@operon/agent-runtime'
import { type OperonStreamMapper, planReviewToolCallPart } from './message-mapper.js'

/**
 * Where a run's "the agent is waiting for you" requests go, and where their answers wait.
 *
 * The harness asks a LIVE handler (`setApprovalHandler` / `setQuestionHandler`) when one is
 * registered; with none it persists the run as interrupted (`turn.paused`) and refuses every
 * later prompt until `respond()` resumes it. So any run the UI is showing needs one: the turn
 * operon drove (`OperonRuntimeSession.runTurn`) and the turn the harness started on its own,
 * e.g. woken by a finished background task (`passive-observer`). Both build theirs here.
 */
export interface InteractiveSink {
  /** The run's UI stream: the request part goes here. */
  push(part: RuntimeStreamPart): void
  mapper: OperonStreamMapper
  /** Answers awaiting `answerPending`, by approvalId. */
  approvals: Map<string, (response: ApprovalResponse) => void>
  questions: Map<string, (result: QuestionResult) => void>
  /** Cancels a waiting request when the harness passes no signal of its own. */
  signal?: AbortSignal
}

/**
 * Register a waiter under a fresh approvalId and announce it. Settles with the answer, or
 * with `cancelled` when the run is aborted first.
 */
function waitForAnswer<T>(
  pending: Map<string, (value: T) => void>,
  signal: AbortSignal | undefined,
  cancelled: T,
  announce: (approvalId: string) => void,
): Promise<T> {
  return new Promise<T>((resolve) => {
    if (signal?.aborted) {
      resolve(cancelled)
      return
    }
    const approvalId = randomUUID()
    let onAbort: (() => void) | undefined
    const settle = (value: T): void => {
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    onAbort = () => {
      const waiter = pending.get(approvalId)
      if (!waiter) return
      pending.delete(approvalId)
      waiter(cancelled)
    }
    pending.set(approvalId, settle)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    announce(approvalId)
  })
}

export function interactiveHandlers(sink: InteractiveSink): { approval: ApprovalHandler; question: QuestionHandler } {
  // Tool approvals: surface a request part, then block until `answerPending`.
  const approval: ApprovalHandler = (request, options) =>
    waitForAnswer<ApprovalResponse>(
      sink.approvals,
      options?.signal ?? sink.signal,
      { decision: 'cancelled' },
      (approvalId) => {
        // Plan review: re-emit the ExitPlanMode tool-call carrying the plan markdown
        // (it lives in the approval's display, not the tool args) so PlanRenderer shows it.
        const planPart = planReviewToolCallPart(request)
        if (planPart) sink.push(planPart)
        if (request.environment) {
          for (const part of sink.mapper.mapApprovalTarget(request)) sink.push(part)
        }
        sink.push({
          type: 'tool-approval-request',
          approvalId,
          toolCall: {
            type: 'tool-call',
            toolCallId: request.toolCallId,
            toolName: request.toolName,
            input: sink.mapper.toolInput(request.toolCallId) ?? {},
            dynamic: true,
          },
          options: operonApprovalOptions(request),
        } as unknown as RuntimeStreamPart)
      },
    )

  const question: QuestionHandler = (request, options) =>
    waitForAnswer<QuestionResult>(sink.questions, options?.signal ?? sink.signal, null, (approvalId) => {
      for (const part of sink.mapper.mapQuestion(request, approvalId)) sink.push(part)
    })

  return { approval, question }
}

/**
 * Settle a waiting request with the person's decision. AskUserQuestion answers arrive on the
 * same channel (`updatedInput.answers`). False when the id is not waiting here.
 */
export function answerPending(
  sink: Pick<InteractiveSink, 'approvals' | 'questions'>,
  approvalId: string,
  decision: PermissionDecision,
): boolean {
  const resolveQuestion = sink.questions.get(approvalId)
  if (resolveQuestion) {
    sink.questions.delete(approvalId)
    resolveQuestion(toQuestionResult(decision))
    return true
  }
  const resolve = sink.approvals.get(approvalId)
  if (!resolve) return false
  sink.approvals.delete(approvalId)
  resolve(toApprovalResponse(decision))
  return true
}

/** Settle everything still waiting as cancelled (the run ended or was aborted). */
export function cancelPending(sink: Pick<InteractiveSink, 'approvals' | 'questions'>): void {
  for (const resolve of sink.approvals.values()) resolve({ decision: 'cancelled' })
  sink.approvals.clear()
  for (const resolve of sink.questions.values()) resolve(null)
  sink.questions.clear()
}

const ALLOW_ONCE = 'allow-once'
const ALLOW_SESSION = 'allow-session'
const REJECT = 'reject'

/**
 * What the operon runtime offers: once, the rest of the session (the framework
 * keeps the approval's rule — `approvalRule` — for the session), and reject.
 */
export function operonApprovalOptions(request: Pick<ApprovalRequest, 'approvalRule'>): ApprovalOption[] {
  return [
    { id: ALLOW_ONCE, tone: 'allow', scope: 'once' },
    {
      id: ALLOW_SESSION,
      tone: 'allow',
      scope: 'session',
      ...(request.approvalRule ? { rule: request.approvalRule } : {}),
    },
    { id: REJECT, tone: 'reject' },
  ]
}

function toApprovalResponse(decision: PermissionDecision): ApprovalResponse {
  if (decision.type === 'deny') return { decision: 'rejected', feedback: decision.reason }
  const option = chooseApprovalOption(operonApprovalOptions({ approvalRule: '' }), decision)
  return option?.id === ALLOW_SESSION ? { decision: 'approved', scope: 'session' } : { decision: 'approved' }
}

function toQuestionResult(decision: PermissionDecision): QuestionResult {
  if (decision.type === 'deny') return null
  const answers = (decision.updatedInput?.answers ?? {}) as Record<string, string | string[]>
  return { answers }
}
