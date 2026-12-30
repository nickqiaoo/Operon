/**
 * Blocked sub-agents, surfaced where the user already is.
 *
 * - `WorkflowApprovalPrompt` — one blocked sub-agent, answerable in place. Also
 *   used by the panel's run detail (`WorkflowRunDetail`).
 * - `WorkflowApprovalsBar` — this conversation's blocked sub-agents, above the
 *   composer.
 *
 * Subscriptions live in `WorkflowRunsSync` (global, mounted once); run detail
 * lives in the workflow panel tab. This file only renders the interruption.
 */

import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Loader2, CheckIcon, XIcon, ChevronDownIcon, CircleAlert as CircleAlertIcon } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { type WorkflowPendingApprovalView } from '@/lib/api'
import { useChatApi, useChatRef } from '@/lib/chat-api-context'
import { useWorkflowRunsStore, selectBlockedRuns } from '@/stores/workflow-runs-store'
import { AskUserQuestionRenderer, type ToolInvocationPart } from './AskUserQuestionRenderer'
import { approvalButtons, partitionApprovalButtons } from './approval-options'
import { ApprovalRulesHint } from './ApprovalRulesHint'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'

// ---------------------------------------------------------------------------
// Blocked sub-agent — answered here, on the run the user is watching
// ---------------------------------------------------------------------------

/** Tool inputs cross the wire as `unknown`; the question renderer needs an object. */
function asToolInput(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * A sub-agent waiting on a human, rendered inside its own run.
 *
 * A sub-agent's session is detached — it has no chat page of its own to open —
 * so the request has to be answerable from the surfaces that DO exist. This is
 * the primary one: the user launched this run and is watching this card. The
 * approval inbox carries the same request for when the app isn't in front of
 * them; either one answers, and the other clears.
 *
 * `chatId` is the launching conversation, which is what the server checks the
 * decision against — a run with no launching chat can only time out.
 */
export function WorkflowApprovalPrompt({
  approval,
  chatId,
}: {
  approval: WorkflowPendingApprovalView
  chatId?: number | null
}) {
  const api = useChatApi()
  const intl = useIntl()
  // No local dismissal: the server answers the sub-agent and publishes
  // `approval-resolved`, which removes this card from every surface at once.
  const { mutate: answer, isPending: busy } = useMutation({
    mutationFn: (input: Parameters<typeof api.aiPermissionResponse>[0]) => api.aiPermissionResponse(input),
    onError: (error) => toast.error(error.message),
  })
  const decide = (outcome: 'allow' | 'deny', updatedInput?: Record<string, unknown>, optionId?: string) => {
    if (chatId == null) return
    answer({
      id: approval.approvalId,
      outcome:
        updatedInput || optionId
          ? { outcome, ...(updatedInput ? { updatedInput } : {}), ...(optionId ? { optionId } : {}) }
          : outcome,
      chatId,
    })
  }

  const questionInput = approval.toolName === 'AskUserQuestion' ? asToolInput(approval.toolInput) : undefined
  const { rejects, allows } = partitionApprovalButtons(approvalButtons(approval.options, intl))

  return (
    <div className="space-y-2 rounded-lg border border-status-warn/25 bg-status-warn/10 p-2.5">
      <div className="flex items-center gap-2 text-xs text-status-warn">
        <CircleAlertIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="font-mono">{approval.agentId}</span>
        <span className="text-muted-foreground">
          {questionInput ? 'asked you a question' : `needs approval · ${approval.toolName}`}
        </span>
      </div>

      {chatId == null ? (
        // Nothing to answer against: the decision is checked against the chat
        // that launched the run, and this one has none. Say so rather than
        // showing buttons that would silently do nothing.
        <div className="text-xs text-muted-foreground">
          <FormattedMessage
            id="editor.workflow.noConversation"
            defaultMessage="This run has no launching conversation, so it can't be answered here."
          />
        </div>
      ) : questionInput ? (
        <div className={cn(busy && 'pointer-events-none opacity-60')}>
          <AskUserQuestionRenderer
            toolPart={
              {
                type: 'dynamic-tool',
                toolName: 'AskUserQuestion',
                toolCallId: approval.approvalId,
                input: questionInput,
                state: 'approval-requested',
                approval: { id: approval.approvalId },
              } satisfies ToolInvocationPart
            }
            messageId={`workflow-${approval.approvalId}`}
            partIndex={0}
            onPermissionDecide={(_id, outcome, updatedInput) =>
              decide(outcome === 'deny' ? 'deny' : 'allow', updatedInput)
            }
          />
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {rejects.map((opt, i) => (
              <Button
                key={opt.optionId ?? `reject-${i}`}
                size="sm"
                variant="outline"
                className={cn(
                  'h-7 gap-1.5 border-status-error/25 bg-status-error/10 text-xs text-status-error shadow-none',
                  'hover:border-status-error/45 hover:bg-status-error/20 hover:text-status-error',
                )}
                disabled={busy}
                onClick={() => decide('deny', opt.updatedInput, opt.optionId)}
              >
                <XIcon className="h-3 w-3" />
                {opt.label}
              </Button>
            ))}
            {allows.map((opt, i, arr) => {
              const primary = i === arr.length - 1
              return (
                <Button
                  key={opt.optionId ?? `allow-${i}`}
                  size="sm"
                  variant={primary ? 'outline' : 'secondary'}
                  className={cn(
                    'h-7 gap-1.5 text-xs shadow-none',
                    primary &&
                      'border-status-ok/25 bg-status-ok/10 text-status-ok hover:border-status-ok/45 hover:bg-status-ok/20 hover:text-status-ok',
                  )}
                  disabled={busy}
                  onClick={() => decide('allow', opt.updatedInput, opt.optionId)}
                >
                  {primary ? (
                    busy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <CheckIcon className="h-3 w-3" />
                    )
                  ) : null}
                  {opt.label}
                </Button>
              )
            })}
          </div>
          <ApprovalRulesHint options={approval.options} />
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Watcher — owns the streams, renders only the blocking approvals
// ---------------------------------------------------------------------------

/** Live snapshot of one run, as lifted out of its stream subscriber. */
/**
 * The one workflow thing that must interrupt: a sub-agent blocked on a human.
 *
 * Everything else about a run is shown in the workflow panel tab — a run's detail
 * is a sub-agent's full stream, which has no business stacked on top of the input
 * box. But a blocked sub-agent stops the run and is auto-denied after a timeout,
 * so it has to appear where the user already is, without them opening anything.
 *
 * Reads the global store; it neither subscribes nor polls. `WorkflowRunsSync`
 * owns every subscription, once, for the whole app — and the node delivers a
 * finished run's result to its conversation on its own
 * (`services/workflow/completion.ts`), so nothing here has to stay mounted for a
 * run to complete correctly.
 */
export function WorkflowApprovalsBar({ chatId }: { chatId?: number | null }) {
  // On the machine this tab's chat lives on: that machine's runs, answered there.
  const chat = useChatRef(chatId)
  // `useShallow`: the selector derives a fresh array every call, and zustand v5
  // compares snapshots by reference — without it React sees a new value on every
  // render and loops until it throws "Maximum update depth exceeded".
  const blocked = useWorkflowRunsStore(useShallow((s) => selectBlockedRuns(s, chat)))
  const [expanded, setExpanded] = useState(false)
  const items = blocked.flatMap((run) =>
    (run.pendingApprovals ?? []).map((approval) => ({ approval, chatId: run.chatId })),
  )
  if (items.length === 0) return null

  // One request at a time by default: a sub-agent that asks again and again
  // (a read per file) would otherwise stack full cards up the conversation.
  // The rest sit as edges behind the first and open into a capped, scrolling list.
  const [first, ...rest] = items
  const showAll = expanded && rest.length > 0
  return (
    <div className="mb-2">
      {showAll ? (
        <div className="scroll-fade-y max-h-72 space-y-2 overflow-y-auto">
          {items.map(({ approval, chatId: runChatId }) => (
            <WorkflowApprovalPrompt key={approval.approvalId} approval={approval} chatId={runChatId} />
          ))}
        </div>
      ) : (
        <div className={cn('relative', rest.length > 0 && 'mb-3')}>
          {rest.length > 1 && (
            <div
              aria-hidden
              className="absolute inset-x-6 -bottom-3 h-full rounded-lg border border-status-warn/15 bg-status-warn/5"
            />
          )}
          {rest.length > 0 && (
            <div
              aria-hidden
              className="absolute inset-x-3 -bottom-1.5 h-full rounded-lg border border-status-warn/20 bg-status-warn/10"
            />
          )}
          <div className="relative bg-background rounded-lg">
            <WorkflowApprovalPrompt approval={first.approval} chatId={first.chatId} />
          </div>
        </div>
      )}
      {rest.length > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
        >
          <ChevronDownIcon className={cn('h-3.5 w-3.5 transition-transform', showAll && 'rotate-180')} />
          {showAll ? (
            <FormattedMessage id="workflow.approvals.collapse" defaultMessage="Show one at a time" />
          ) : (
            <FormattedMessage
              id="workflow.approvals.more"
              defaultMessage="{count, plural, one {# more request} other {# more requests}}"
              values={{ count: rest.length }}
            />
          )}
        </button>
      )}
    </div>
  )
}
