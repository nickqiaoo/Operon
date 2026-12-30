import { useState } from 'react'
import { useQueryClient, useMutation } from '@tanstack/react-query'
import { Check, Loader2, MessageCircleQuestion, X } from 'lucide-react'
import { useChatApi } from '@/lib/chat-api-context'
import { inboxKeys, useInboxChatApprovals, type InboxPendingApproval } from '@/lib/inbox-queries'
import { Button } from '@/components/ui/button'
import {
  AskUserQuestionRenderer,
  type ToolInvocationPart,
} from '@/components/editor/components/AskUserQuestionRenderer'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { approvalButtons, partitionApprovalButtons } from '@/components/editor/components/approval-options'
import { ApprovalRulesHint } from '@/components/editor/components/ApprovalRulesHint'
import { needsConversationToAnswer } from '@shared/pending-input'

type Decide = (
  approvalId: string,
  outcome: 'allow' | 'deny',
  // Answers to an AskUserQuestion ride the same round-trip as a plain approval.
  updatedInput?: Record<string, unknown>,
  optionId?: string,
) => void | Promise<boolean>

type Decision = {
  approvalId: string
  outcome: 'allow' | 'deny'
  updatedInput?: Record<string, unknown>
  optionId?: string
}

/** Tool inputs cross the wire as `unknown`; the renderer needs a plain object. */
function asToolInput(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * What a chat is waiting on, answered right in the inbox row — the one thing the
 * inbox does that jumping to the conversation cannot do as cheaply (approve a
 * tool in another project without leaving this one). Everything else about the
 * chat lives in the chat; clicking the row goes there.
 *
 * A question is answered here too, with the same form the chat shows. A plan to
 * review renders nothing: it reads best in the conversation, which the row click
 * opens.
 */
export function InboxApprovals({ chatId, version }: { chatId: number; version: number }) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  // On failure the list stays empty: the row click still opens the conversation.
  const { data: approvals = [] } = useInboxChatApprovals(chatId, version)

  const decision = useMutation({
    mutationFn: async ({ approvalId, outcome, updatedInput, optionId }: Decision) => {
      const result = await api.aiPermissionResponse({
        id: approvalId,
        outcome:
          updatedInput || optionId
            ? { outcome, ...(updatedInput ? { updatedInput } : {}), ...(optionId ? { optionId } : {}) }
            : outcome,
        chatId,
      })
      // Also when refused: a stale entry (e.g. timed out) drops out of the list.
      await queryClient.invalidateQueries({ queryKey: inboxKeys.chatApprovals(chatId) })
      return result.success
    },
  })
  const busyId = decision.isPending ? decision.variables.approvalId : null
  const decide: Decide = (approvalId, outcome, updatedInput, optionId) =>
    decision.mutateAsync({ approvalId, outcome, updatedInput, optionId })

  const answerable = approvals.filter(
    (a) => (a.toolName === 'AskUserQuestion' && a.toolInput != null) || !needsConversationToAnswer(a),
  )
  if (answerable.length === 0) return null

  return (
    <div className="space-y-1.5">
      {answerable.map((a) =>
        a.toolName === 'AskUserQuestion' ? (
          <QuestionApproval key={a.approvalId} approval={a} busy={busyId === a.approvalId} onDecide={decide} />
        ) : (
          <ToolApproval key={a.approvalId} approval={a} busy={busyId === a.approvalId} onDecide={decide} />
        ),
      )}
    </div>
  )
}

export function ToolApproval({
  approval,
  busy,
  onDecide,
}: {
  approval: InboxPendingApproval
  busy: boolean
  onDecide: Decide
}) {
  const intl = useIntl()
  const { rejects, allows } = partitionApprovalButtons(approvalButtons(approval.options, intl))

  return (
    <div className="space-y-1.5 rounded-lg border border-border/40 bg-background/40 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-xs text-foreground/80">{approval.toolName}</div>
          {approval.inputPreview ? (
            <div className="truncate font-mono text-[11px] text-muted-foreground" title={approval.inputPreview}>
              {approval.inputPreview}
            </div>
          ) : null}
          {/* The chat launched a workflow and is otherwise idle — say which
              sub-agent is blocked, or the request reads as the chat being stuck. */}
          {approval.origin ? (
            <div className="truncate text-[11px] text-muted-foreground">
              <FormattedMessage
                id="inbox.approval.subAgent"
                defaultMessage="Sub-agent {name}"
                values={{ name: <span className="font-mono">{approval.origin}</span> }}
              />
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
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
              onClick={() => onDecide(approval.approvalId, 'deny', opt.updatedInput, opt.optionId)}
            >
              <X className="h-3.5 w-3.5" />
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
                onClick={() => onDecide(approval.approvalId, 'allow', opt.updatedInput, opt.optionId)}
              >
                {primary ? (
                  busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )
                ) : null}
                {opt.label}
              </Button>
            )
          })}
        </div>
      </div>
      <ApprovalRulesHint options={approval.options} />
    </div>
  )
}

/**
 * A question the chat — or a detached workflow sub-agent it launched, which has
 * no chat page of its own — is waiting on, answered here: the same form the chat
 * renders, fed a synthetic tool part built from the question payload. Collapsed
 * until asked for, so one question does not blow the list row up.
 */
export function QuestionApproval({
  approval,
  busy,
  onDecide,
}: {
  approval: InboxPendingApproval
  busy: boolean
  onDecide: Decide
}) {
  const [open, setOpen] = useState(false)
  const toolPart: ToolInvocationPart = {
    type: 'dynamic-tool',
    toolName: 'AskUserQuestion',
    toolCallId: approval.approvalId,
    input: asToolInput(approval.toolInput),
    state: 'approval-requested',
    approval: { id: approval.approvalId },
  }
  return (
    <div className="rounded-lg border border-border/40 bg-background/40 px-2.5 py-1.5">
      <div className="flex items-center gap-2">
        <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {approval.origin ? (
            <FormattedMessage
              id="inbox.approval.subAgentAsked"
              defaultMessage="Sub-agent {name} asked a question"
              values={{ name: <span className="font-mono">{approval.origin}</span> }}
            />
          ) : (
            <FormattedMessage id="inbox.approval.agentAsked" defaultMessage="The agent asked a question" />
          )}
        </span>
        <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => setOpen((v) => !v)}>
          {open ? (
            <FormattedMessage id="inbox.approval.hide" defaultMessage="Hide" />
          ) : (
            <FormattedMessage id="inbox.approval.answer" defaultMessage="Answer" />
          )}
        </Button>
      </div>
      {open ? (
        <div className={cn('mt-2', busy && 'pointer-events-none opacity-60')}>
          <AskUserQuestionRenderer
            toolPart={toolPart}
            messageId={`inbox-${approval.approvalId}`}
            partIndex={0}
            onPermissionDecide={(id, outcome, updatedInput) =>
              onDecide(id, outcome === 'deny' ? 'deny' : 'allow', updatedInput)
            }
          />
        </div>
      ) : null}
    </div>
  )
}
