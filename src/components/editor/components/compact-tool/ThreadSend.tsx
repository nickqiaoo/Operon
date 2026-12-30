import { ArrowUpRight } from 'lucide-react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { useOpenProjectThread } from '@/hooks/useOpenProjectThread'
import { findResult } from '../ExternalAgentRenderer'
import { displayToolName } from '../toolName'

export interface ThreadSend {
  threadId?: string
  /** The other thread's title, once the message reached it. */
  to?: string
  /** Why it was not taken, in the words the agent was given. */
  refused?: string
}

/** What became of a `project_thread_send` call; undefined for any other tool. */
export function threadSendOf(
  toolName: string,
  input: Record<string, unknown>,
  result: { output?: unknown; errorText?: string; finished: boolean },
): ThreadSend | undefined {
  if (!displayToolName(toolName).endsWith('project_thread_send')) return undefined
  const { output, errorText, finished } = result
  const threadId = typeof input.thread_id === 'string' ? input.thread_id : undefined
  const to = findResult(output, (value) => ('sent' in value && typeof value.to === 'string' ? value.to : undefined))
  if (to || !finished) return { threadId, to }
  const refused =
    errorText ??
    (typeof output === 'string'
      ? output
      : findResult(output, (value) => (typeof value.text === 'string' ? value.text : undefined)))
  return { threadId, refused }
}

/** Beside the row, which is itself the button that unfolds the message. */
export function OpenThreadButton({ threadId }: { threadId: string }) {
  const intl = useIntl()
  const open = useOpenProjectThread()
  const label = intl.formatMessage({ id: 'editor.tool.builtin.chatOpen', defaultMessage: 'Open thread' })
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-6 shrink-0 rounded-md text-muted-foreground"
      title={label}
      aria-label={label}
      onClick={() => void open(threadId)}
    >
      <ArrowUpRight className="size-3.5" />
    </Button>
  )
}
