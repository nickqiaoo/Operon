import { useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { ChevronRight, MessagesSquare, UsersRound } from 'lucide-react'
import type { ThreadMessage } from '@shared/thread-message'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Message, MessageContent, MessageHeader } from '@/components/ui/message'
import { useOpenProjectThread } from '@/hooks/useOpenProjectThread'
import { cn } from '@/lib/utils'
import { UserMessageText } from './UserMessageText'

/**
 * A message another agent sent through the Teams hub, as it lands in this conversation.
 *
 * A teammate's report reaches the lead (and a lead's assignment reaches the teammate) as a
 * user-role message — that is the only way text gets in front of a model. Rendering it as a
 * user bubble would be a lie: nobody typed it, and in a team of several it matters WHICH
 * teammate is talking. So it is a message from the other side: an outline bubble on the
 * agent's side of the column, under a header with the sender's name (shadcn Message).
 *
 * The body goes through `UserMessageText` rather than markdown: this is another agent's text
 * verbatim, and a report that happens to start a line with `#` or `-` should read as it was
 * written, not get re-typeset as a heading or a list.
 */
export function PeerMessage({ from, text }: { from: string; text: string }) {
  return (
    <Message className="mt-1">
      <MessageContent className="gap-1.5">
        <MessageHeader className="gap-1.5 px-0">
          <UsersRound className="size-3.5 shrink-0" />
          <span className="truncate text-foreground">{from}</span>
          <span className="truncate font-normal">
            <FormattedMessage id="editor.peerMessage.label" defaultMessage="teammate message" />
          </span>
        </MessageHeader>
        <Bubble variant="outline" className="max-w-full">
          <BubbleContent>
            <UserMessageText text={text} />
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

/**
 * A message from another thread of the same Project (`project_thread_send`), the same way.
 * Its first line says what it is about, so the rest stays folded: this is two agents
 * talking, and the reader is here for the work.
 */
export function ThreadPeerMessage({ message }: { message: ThreadMessage }) {
  const [open, setOpen] = useState(false)
  const openThread = useOpenProjectThread()
  const text = message.text.trim()
  const firstLine = text.split('\n', 1)[0]
  const more = firstLine.length < text.length
  return (
    <Message className="mt-1" data-testid="thread-message">
      <MessageContent className="gap-1.5">
        <MessageHeader className="gap-1.5 px-0">
          <MessagesSquare className="size-3.5 shrink-0" />
          <button
            type="button"
            className="min-w-0 truncate text-foreground underline-offset-3 hover:underline"
            onClick={() => void openThread(message.threadId)}
          >
            {message.from}
          </button>
          <span className="shrink-0 font-normal">
            <FormattedMessage id="editor.threadMessage.label" defaultMessage="message from another thread" />
          </span>
        </MessageHeader>
        <Bubble variant="outline" className="max-w-full">
          <BubbleContent>
            <UserMessageText text={open ? text : firstLine} />
            {more && (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
                {open ? (
                  <FormattedMessage id="editor.msg.showLess" defaultMessage="Show less" />
                ) : (
                  <FormattedMessage id="editor.msg.showMore" defaultMessage="Show more" />
                )}
              </button>
            )}
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}
