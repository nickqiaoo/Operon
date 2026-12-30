import { MobileSheet } from '@/components/mobile/MobileSheet'
import { useRef, useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { MessageCircleQuestion } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { needsConversationToAnswer } from '@shared/pending-input'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { ToolApproval, QuestionApproval } from '@/components/inbox/InboxApprovals'
import { DispatchConfirmRenderer } from '@/components/editor/components/DispatchConfirmRenderer'
import { dispatchConfirmInput } from '@/components/editor/components/dispatch-confirm'
import type { ActiveEntry } from '@/lib/active-conversations'
import { apiOn, ChatApiProvider, onNode } from '@/lib/chat-api-context'
import { inboxKeys } from '@/lib/inbox-queries'

export function FocusApproval({
  entry,
  chatId,
  title,
  onOpen,
  mobile,
}: {
  mobile?: boolean
  entry: ActiveEntry
  chatId: number
  title: string
  onOpen: () => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const label = intl.formatMessage({ id: 'focus.review', defaultMessage: 'Review requests for {title}' }, { title })
  const content = (
    <>
      <ChatApiProvider nodeId={entry.nodeId}>
        <Requests nodeId={entry.nodeId} chatId={chatId} />
      </ChatApiProvider>
      <Button
        variant="ghost"
        size="sm"
        className="justify-self-start"
        onClick={() => {
          setOpen(false)
          onOpen()
        }}
      >
        {entry.notification?.taskId != null ? (
          <FormattedMessage id="focus.openTask" defaultMessage="Open task" />
        ) : (
          <FormattedMessage id="focus.openWork" defaultMessage="Open conversation" />
        )}
      </Button>
    </>
  )
  if (mobile)
    return (
      <>
        <button
          type="button"
          aria-label={label}
          className="min-h-11 px-2 text-sm font-medium text-tint"
          onClick={() => setOpen(true)}
        >
          <FormattedMessage id="focus.reviewApproval" defaultMessage="Review" />
        </button>
        <MobileSheet open={open} onClose={() => setOpen(false)} title={title} expandable>
          <div className="space-y-3 overflow-y-auto px-4 pb-6">
            <p className="text-sm text-muted-foreground">
              {[entry.machine, entry.providerId].filter(Boolean).join(' · ')}
            </p>
            {open && content}
          </div>
        </MobileSheet>
      </>
    )
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-row-hover hover:text-foreground"
        >
          <MessageCircleQuestion className="size-4" />
        </button>
      </DialogTrigger>
      {open && (
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="break-words pr-5">{title}</DialogTitle>
            <DialogDescription>{[entry.machine, entry.providerId].filter(Boolean).join(' · ')}</DialogDescription>
          </DialogHeader>
          {content}
        </DialogContent>
      )}
    </Dialog>
  )
}

function Requests({ nodeId, chatId }: { nodeId?: string; chatId: number }) {
  const api = apiOn(nodeId)
  const client = useQueryClient()
  const sending = useRef(false)
  const queryKey = onNode(['focus', 'approvals', chatId], nodeId)
  const answer = useMutation({
    mutationFn: (input: Parameters<typeof api.aiPermissionResponse>[0]) => api.aiPermissionResponse(input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: onNode(inboxKeys.unread(), nodeId), exact: true })
      return client.invalidateQueries({ queryKey })
    },
    onSettled: () => {
      sending.current = false
    },
  })
  const busy = answer.isPending
  const failed = answer.isError || answer.data?.success === false
  const query = useQuery({
    queryKey,
    queryFn: async () => (await api.aiPendingApprovals(chatId)).approvals,
    retry: false,
    gcTime: 0,
    refetchInterval: busy ? false : 10_000,
  })

  async function decide(
    id: string,
    outcome: 'allow' | 'deny',
    updatedInput?: Record<string, unknown>,
    optionId?: string,
  ) {
    if (sending.current || !query.data?.some((a) => a.approvalId === id)) return false
    sending.current = true
    const sent = answer.mutateAsync({
      id,
      chatId,
      outcome: updatedInput || optionId ? { outcome, updatedInput, optionId } : outcome,
    })
    return sent.then(
      (result) => result.success,
      () => false,
    )
  }

  return (
    <div className="min-w-0 space-y-2">
      {query.isPending && <FormattedMessage id="common.loading" defaultMessage="Loading…" />}
      {(query.isError || failed) && (
        <p role="alert" className="text-sm text-destructive">
          <FormattedMessage
            id="focus.requestFailed"
            defaultMessage="Could not confirm this request. Check the conversation or try again."
          />
        </p>
      )}
      {query.data?.length === 0 && <FormattedMessage id="focus.resolved" defaultMessage="No requests are pending." />}
      {query.data?.map((a) => {
        const dispatch = a.toolName === 'dispatch_confirm' && dispatchConfirmInput(a.toolInput)
        if (dispatch) {
          return (
            <DispatchConfirmRenderer
              key={a.approvalId}
              toolPart={{
                type: 'dynamic-tool',
                toolName: a.toolName,
                toolCallId: a.approvalId,
                state: 'approval-requested',
                input: { ...dispatch },
                approval: { id: a.approvalId },
              }}
              onPermissionDecide={(id, outcome, updatedInput) =>
                decide(id, outcome === 'deny' ? 'deny' : 'allow', updatedInput)
              }
            />
          )
        }
        if (a.toolName === 'AskUserQuestion' && a.toolInput) {
          return <QuestionApproval key={a.approvalId} approval={a} busy={busy} onDecide={decide} />
        }
        if (needsConversationToAnswer(a))
          return (
            <p key={a.approvalId} className="text-sm text-muted-foreground">
              <FormattedMessage id="focus.openChat" defaultMessage="Open the conversation to review this request." />
            </p>
          )
        return <ToolApproval key={a.approvalId} approval={a} busy={busy} onDecide={decide} />
      })}
    </div>
  )
}
