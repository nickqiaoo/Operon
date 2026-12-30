import { CircleAlert, ExternalLinkIcon, Loader2 } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { needsConversationToAnswer, type PendingInputSummary } from '@shared/pending-input'
import { Button } from '@/components/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { useChatApi, useChatRef } from '@/lib/chat-api-context'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { approvalButtons, partitionApprovalButtons } from './approval-options'
import { ApprovalRulesHint } from './ApprovalRulesHint'
import { needsDispatchForm } from './dispatch-confirm'
import { useMutation } from '@tanstack/react-query'

/**
 * What the child chat is blocked on, answerable from the parent (its card in the
 * thread, and its row in the Session panel's Agents).
 *
 * The child runs in a conversation of its own that is usually not on screen, so
 * without this the parent just shows "running" while nothing happens. A plain approval is answered here, with
 * the request's own preview so it is not approved blind; a question or a plan
 * needs the child's own UI, so those only offer to open it. Answers go through
 * the same permission response as the child tab and the inbox, and the
 * chat status stream clears every surface once one of them answers.
 */
export function ChildPendingInput({
  childChatId,
  pending,
  onOpen,
}: {
  childChatId: number
  pending: PendingInputSummary[]
  onOpen: () => void
}) {
  const api = useChatApi()
  const intl = useIntl()
  // The child lives on the same machine as the chat showing it.
  const childChat = useChatRef(childChatId)

  const answer = useMutation({
    mutationFn: (input: Parameters<typeof api.aiPermissionResponse>[0]) => api.aiPermissionResponse(input),
    onSuccess: async (res) => {
      if (res.success) return
      // Stale (answered elsewhere, or timed out): take the server's word for what is left.
      const fresh = await api.aiPendingApprovals(childChatId)
      if (childChat)
        useChatPendingInputStore.getState().set(
          childChat,
          (fresh.approvals ?? []).map((a) => ({ userFacing: true, ...a })),
        )
    },
    onError: (error) => console.warn('[external-agent] permission response failed', error),
  })
  const busyId = answer.isPending ? answer.variables.id : null

  const decide = (
    approvalId: string,
    outcome: 'allow' | 'deny',
    updatedInput?: Record<string, unknown>,
    optionId?: string,
  ) =>
    answer.mutate({
      id: approvalId,
      outcome:
        updatedInput || optionId
          ? { outcome, ...(updatedInput ? { updatedInput } : {}), ...(optionId ? { optionId } : {}) }
          : outcome,
      chatId: childChatId,
    })

  return (
    <ItemGroup className="gap-2" onClick={(event) => event.stopPropagation()}>
      {pending.map((item) => {
        const needsOpen = needsConversationToAnswer(item)
        const { rejects, allows } = needsOpen
          ? { rejects: [], allows: [] }
          : partitionApprovalButtons(approvalButtons(item.options, intl))
        return (
          <Item key={item.approvalId} variant="outline" size="sm" className="bg-background">
            <ItemMedia variant="icon">
              <CircleAlert className="text-status-warn" />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="font-normal">
                {item.toolName === 'AskUserQuestion' ? (
                  <FormattedMessage
                    id="editor.external.pendingQuestion"
                    defaultMessage="The agent asked you a question"
                  />
                ) : needsDispatchForm(item.toolName) ? (
                  <FormattedMessage
                    id="dispatch.confirm.pending"
                    defaultMessage="Waiting for you to choose who runs the threads"
                  />
                ) : needsOpen ? (
                  <FormattedMessage
                    id="editor.external.pendingPlan"
                    defaultMessage="The agent proposed a plan for review"
                  />
                ) : (
                  <FormattedMessage
                    id="editor.external.pendingApproval"
                    defaultMessage="Approval requested · {tool}"
                    values={{ tool: <span className="font-mono text-muted-foreground">{item.toolName}</span> }}
                  />
                )}
              </ItemTitle>
              {item.inputPreview && !needsOpen ? (
                <ItemDescription className="truncate font-mono text-xs" title={item.inputPreview}>
                  {item.inputPreview}
                </ItemDescription>
              ) : null}
              {!needsOpen ? <ApprovalRulesHint options={item.options} className="mt-0.5" /> : null}
            </ItemContent>
            <ItemActions className="flex-wrap justify-end">
              {needsOpen ? (
                <Button size="sm" variant="secondary" className="h-8 gap-1.5" onClick={onOpen}>
                  <ExternalLinkIcon className="h-3.5 w-3.5" />
                  <FormattedMessage id="editor.external.openToAnswer" defaultMessage="Open" />
                </Button>
              ) : (
                <>
                  {rejects.map((opt, i) => (
                    <Button
                      key={opt.optionId ?? `reject-${i}`}
                      size="sm"
                      variant="ghost"
                      className="h-8 text-xs"
                      disabled={busyId === item.approvalId}
                      onClick={() => decide(item.approvalId, 'deny', opt.updatedInput, opt.optionId)}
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
                        disabled={busyId === item.approvalId}
                        onClick={() => decide(item.approvalId, 'allow', opt.updatedInput, opt.optionId)}
                      >
                        {primary && busyId === item.approvalId ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : null}
                        {opt.label}
                      </Button>
                    )
                  })}
                </>
              )}
            </ItemActions>
          </Item>
        )
      })}
    </ItemGroup>
  )
}
