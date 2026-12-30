import { Loader2, ShieldQuestion } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { type PermissionOutcome } from '@/lib/api'
import { useChatApi } from '@/lib/chat-api-context'
import { Button } from '@/components/ui/button'
import {
  AskUserQuestionRenderer,
  type ToolInvocationPart,
} from '@/components/editor/components/AskUserQuestionRenderer'
import { PlanRenderer } from '@/components/editor/components/PlanRenderer'
import { approvalButtons, partitionApprovalButtons } from '@/components/editor/components/approval-options'
import { ApprovalRulesHint } from '@/components/editor/components/ApprovalRulesHint'
import { DispatchConfirmRenderer } from '@/components/editor/components/DispatchConfirmRenderer'
import { isDispatchConfirmForm, needsDispatchForm } from '@/components/editor/components/dispatch-confirm'
import { cn } from '@/lib/utils'
import type { CodingPendingInput } from '@shared/assistant'
import { useMutation } from '@tanstack/react-query'

/** Tool inputs cross the wire as `unknown`; the renderers want a plain object. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

const isPlan = (p: CodingPendingInput) => p.toolName === 'ExitPlanMode' || p.approvalId.startsWith('plan-approval-')

/**
 * What a coding agent's conversation is waiting on, answered right on its card in the assistant
 * thread — the same forms its conversation shows (a question, a plan to review) or a plain
 * allow / deny, through the same permission response. Once answered the server clears it and the
 * card goes back to running.
 */
export function CodingPendingInputs({ chatId, pending }: { chatId: number; pending: CodingPendingInput[] }) {
  const api = useChatApi()
  const intl = useIntl()

  const answer = useMutation({
    mutationFn: (input: Parameters<typeof api.aiPermissionResponse>[0]) => api.aiPermissionResponse(input),
    onSuccess: (result) => {
      if (result.success) return
      toast.error(
        intl.formatMessage({
          id: 'assistant.coding.answerStale',
          defaultMessage: 'That request is no longer waiting.',
        }),
      )
    },
    onError: (error) => toast.error(error.message),
  })
  const busy = answer.isPending ? answer.variables.id : null
  const decide = (
    approvalId: string,
    outcome: PermissionOutcome,
    updatedInput?: Record<string, unknown>,
    optionId?: string,
  ) => {
    const kind = typeof outcome === 'string' ? outcome : outcome.outcome
    const sent = answer.mutateAsync({
      id: approvalId,
      outcome:
        updatedInput || optionId
          ? { outcome: kind, ...(updatedInput ? { updatedInput } : {}), ...(optionId ? { optionId } : {}) }
          : outcome,
      chatId,
    })
    return sent.then(
      (result) => result.success,
      () => false,
    )
  }

  return (
    <div className="space-y-2">
      {pending.map((p) => {
        const input = asRecord(p.input)
        const part: ToolInvocationPart = {
          type: 'dynamic-tool',
          toolName: p.toolName,
          toolCallId: p.approvalId,
          input,
          state: 'approval-requested',
          approval: { id: p.approvalId },
        }
        const formBusy = cn(busy === p.approvalId && 'pointer-events-none opacity-60')

        if (p.toolName === 'AskUserQuestion' && input) {
          return (
            <div key={p.approvalId} className={formBusy}>
              <AskUserQuestionRenderer
                toolPart={part}
                messageId={`assistant-coding-${p.approvalId}`}
                partIndex={0}
                onPermissionDecide={(id, outcome, updatedInput) => void decide(id, outcome, updatedInput)}
              />
            </div>
          )
        }
        if (needsDispatchForm(p.toolName)) {
          // Only its own form answers it: never a plain Allow.
          return isDispatchConfirmForm(part) ? (
            <div key={p.approvalId}>
              <DispatchConfirmRenderer
                toolPart={part}
                onPermissionDecide={(id, outcome, updatedInput) => decide(id, outcome, updatedInput)}
              />
            </div>
          ) : (
            <div
              key={p.approvalId}
              className="rounded-lg border border-border/40 bg-background/40 p-3 text-xs text-muted-foreground"
            >
              <FormattedMessage
                id="dispatch.confirm.pending"
                defaultMessage="Waiting for you to choose who runs the threads"
              />
            </div>
          )
        }
        if (isPlan(p) && input) {
          const planMarkdown = typeof input.plan === 'string' ? input.plan : undefined
          const planPath = typeof input.plan_path === 'string' ? input.plan_path : undefined
          return (
            <div key={p.approvalId} className={formBusy}>
              <PlanRenderer
                toolPart={part}
                planMarkdown={planMarkdown}
                planPath={planPath}
                messageId={`assistant-coding-${p.approvalId}`}
                partIndex={0}
                isGemini={!!planPath && !planMarkdown}
                onPermissionDecide={(id, outcome, updatedInput) => void decide(id, outcome, updatedInput)}
              />
            </div>
          )
        }
        const { rejects, allows } = partitionApprovalButtons(approvalButtons(p.options, intl))
        return (
          <div key={p.approvalId} className="space-y-2 rounded-lg border border-border/40 bg-background/40 p-3">
            <div className="flex flex-wrap items-center gap-3">
              <ShieldQuestion className="h-4 w-4 shrink-0 text-status-warn" />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium">
                  <FormattedMessage
                    id="assistant.coding.wantsTo"
                    defaultMessage="Wants to use {tool}"
                    values={{ tool: <span className="font-mono">{p.toolName}</span> }}
                  />
                </div>
                {p.preview && (
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={p.preview}>
                    {p.preview}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {rejects.map((opt, i) => (
                  <Button
                    key={opt.optionId ?? `reject-${i}`}
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs"
                    disabled={busy === p.approvalId}
                    onClick={() => void decide(p.approvalId, opt.outcome, opt.updatedInput, opt.optionId)}
                  >
                    {opt.label}
                  </Button>
                ))}
                {allows.map((opt, i, arr) => {
                  const primary = i === arr.length - 1
                  return (
                    <Button
                      key={opt.optionId ?? `allow-${i}`}
                      size="sm"
                      variant={primary ? 'default' : 'secondary'}
                      className="h-8 gap-1.5 text-xs"
                      disabled={busy === p.approvalId}
                      onClick={() => void decide(p.approvalId, opt.outcome, opt.updatedInput, opt.optionId)}
                    >
                      {primary && busy === p.approvalId && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {opt.label}
                    </Button>
                  )
                })}
              </div>
            </div>
            <ApprovalRulesHint options={p.options} />
          </div>
        )
      })}
    </div>
  )
}
