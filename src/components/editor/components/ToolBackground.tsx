import { useEffect, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDownToLineIcon, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { TraceDescription, TraceLine } from '@/components/ui/trace'
import { agentSessionKeys, useOperonTask } from '@/lib/agent-session-queries'
import { useChatRef } from '@/lib/chat-api-context'
import type { ChatRef } from '@/lib/chat-ref'
import * as agent from '../agent/agentControl'
import { useChatDbId, useChatProviderId } from './chat-db-id-context'
import { useToolDetachable } from './tool-detach-context'

/** A program or a sub-agent is offered from its first moment; one that ends at once should not flash a button. */
const SHOW_AFTER_MS = 1_500

/** Beside the row of a running call that can go on in the background; nothing for any other. */
export function MoveToBackground({ toolCallId }: { toolCallId: string | undefined }) {
  const detachable = useToolDetachable(toolCallId)
  const chat = useChatRef(useChatDbId())
  if (!detachable || !toolCallId || !chat) return null
  return <MoveToBackgroundButton chat={chat} toolCallId={toolCallId} />
}

function MoveToBackgroundButton({ chat, toolCallId }: { chat: ChatRef; toolCallId: string }) {
  const intl = useIntl()
  const providerId = useChatProviderId()
  const queryClient = useQueryClient()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  const move = useMutation({
    mutationFn: () => agent.tasksDetach(chat, toolCallId),
    // `moved: false`: the call ended first, and its row is about to say so.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentSessionKeys.section(providerId, chat, 'tasks') }),
    onError: (error) =>
      toast.error(
        intl.formatMessage({
          id: 'editor.tool.moveToBackgroundFailed',
          defaultMessage: 'Could not move it to the background',
        }),
        { description: error.message },
      ),
  })
  if (!shown) return null
  // The call's result, and with it the row's own mark, waits for the calls made alongside it.
  if (move.data) {
    return move.data.moved ? (
      <TraceLine className="shrink-0">
        <BackgroundTail toolCallId={toolCallId} />
      </TraceLine>
    ) : null
  }
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      className="text-muted-foreground"
      disabled={move.isPending}
      onClick={() => move.mutate()}
    >
      {move.isPending ? <Loader2 className="animate-spin" /> : <ArrowDownToLineIcon />}
      <FormattedMessage id="editor.tool.moveToBackground" defaultMessage="Move to background" />
    </Button>
  )
}

/** On the row of a call that went on in the background: whether what it started still runs. */
export function BackgroundTail({ toolCallId }: { toolCallId: string | undefined }) {
  const task = useOperonTask(useChatProviderId(), useChatDbId(), toolCallId)
  return (
    <TraceDescription>
      {task?.status === 'running' ? (
        <FormattedMessage id="editor.tool.runningInBackground" defaultMessage="Running in background" />
      ) : (
        <FormattedMessage id="editor.subagent.background" defaultMessage="Background" />
      )}
    </TraceDescription>
  )
}
