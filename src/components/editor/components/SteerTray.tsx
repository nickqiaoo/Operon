import { memo, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { AlertCircle, Check, LoaderCircle, RotateCcw, TextQuote, X } from 'lucide-react'
import {
  Queue,
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemContent,
  QueueItemDescription,
  QueueItemIndicator,
} from '@/components/ai-elements/queue'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { LiveSteerItem, SteerControl } from './steer-message'

type SteerTrayProps = {
  children?: ReactNode
  items: readonly LiveSteerItem[]
  canRetry: boolean
  /** What this agent can still do with a message it has not read. */
  canWithdraw: boolean
  canSendNow: boolean
  onControl: (localId: string, action: SteerControl) => void
  onRetry: (localId: string) => void
  onDismiss: (localId: string) => void
}

function SteerControlButton({
  action,
  item,
  children,
  onControl,
}: {
  action: SteerControl
  item: LiveSteerItem
  children: ReactNode
  onControl: SteerTrayProps['onControl']
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      className="text-muted-foreground hover:text-foreground"
      data-testid={`steer-${action}`}
      disabled={item.control !== undefined}
      onClick={() => onControl(item.localId, action)}
    >
      {children}
    </Button>
  )
}

export const SteerTray = memo(function SteerTray({
  children,
  items,
  canRetry,
  canWithdraw,
  canSendNow,
  onControl,
  onRetry,
  onDismiss,
}: SteerTrayProps) {
  const intl = useIntl()
  if (!children && items.length === 0) return null

  return (
    // A strip tucked onto the composer's top edge, a little narrower than it:
    // open at the bottom so it reads as part of the composer, not another card.
    <Queue
      data-testid={items.length ? 'steer-tray' : 'scheduled-tray'}
      className="empty:hidden mx-4 w-auto max-h-28 gap-0 overflow-y-auto rounded-t-xl border border-b-0 border-border/50 bg-muted/30 px-3 py-1 code-scrollbar dark:border-border/35"
    >
      {children}
      {items.map((item) => (
        <QueueItem
          key={item.localId}
          data-testid="steer-tray-item"
          data-status={item.status}
          status={item.status === 'sending' ? 'running' : item.status === 'failed' ? 'error' : undefined}
          className="h-7 w-full"
        >
          <QueueItemIndicator>
            {item.status === 'sending' || item.control ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : item.status === 'sent' ? (
              <Check className="size-3.5" />
            ) : (
              <AlertCircle className="size-3.5" />
            )}
          </QueueItemIndicator>
          <QueueItemContent title={item.text} className="text-foreground">
            {!!item.quotes?.length && (
              <span className="mr-1.5 inline-flex items-center gap-1 text-sm text-muted-foreground">
                <TextQuote className="size-3.5 self-center" />
                <FormattedMessage id="editor.selectedText.quoteChip" defaultMessage="Quote" />
              </span>
            )}
            {item.text ||
              (!item.quotes?.length && (
                <FormattedMessage
                  id="editor.steer.attachmentsOnly"
                  defaultMessage="{count, plural, one {# attachment} other {# attachments}}"
                  values={{ count: (item.files?.length ?? 0) + (item.textFiles?.length ?? 0) }}
                />
              ))}
          </QueueItemContent>
          <QueueItemDescription
            className={cn('ml-auto shrink-0 text-xs', item.status === 'failed' && 'text-status-error')}
          >
            {item.status === 'sending' ? (
              <FormattedMessage id="editor.steer.sending" defaultMessage="Sending…" />
            ) : item.status === 'sent' ? (
              // Next to "Send now" it would contradict itself; the check mark says it.
              canWithdraw || canSendNow ? null : (
                <FormattedMessage id="editor.steer.sent" defaultMessage="Sent" />
              )
            ) : item.status === 'unknown' ? (
              <FormattedMessage id="editor.steer.unknown" defaultMessage="Delivery unknown" />
            ) : (
              <FormattedMessage id="editor.steer.failed" defaultMessage="Couldn't send" />
            )}
          </QueueItemDescription>
          {item.status === 'sent' && (canWithdraw || canSendNow) ? (
            <QueueItemActions className="-mr-1">
              {canSendNow ? (
                <SteerControlButton action="send-now" item={item} onControl={onControl}>
                  <FormattedMessage id="editor.steer.sendNow" defaultMessage="Send now" />
                </SteerControlButton>
              ) : null}
              {canWithdraw ? (
                <SteerControlButton action="withdraw" item={item} onControl={onControl}>
                  <FormattedMessage id="editor.steer.withdraw" defaultMessage="Withdraw" />
                </SteerControlButton>
              ) : null}
            </QueueItemActions>
          ) : null}
          {item.status === 'failed' || item.status === 'unknown' ? (
            <QueueItemActions className="-mr-1">
              {canRetry && item.status === 'failed' ? (
                <QueueItemAction
                  data-testid="steer-retry"
                  onClick={() => onRetry(item.localId)}
                  aria-label={intl.formatMessage({ id: 'editor.steer.retry', defaultMessage: 'Retry' })}
                >
                  <RotateCcw />
                </QueueItemAction>
              ) : null}
              <QueueItemAction
                data-testid="steer-dismiss"
                onClick={() => onDismiss(item.localId)}
                aria-label={intl.formatMessage({ id: 'editor.steer.dismiss', defaultMessage: 'Dismiss' })}
              >
                <X />
              </QueueItemAction>
            </QueueItemActions>
          ) : null}
        </QueueItem>
      ))}
    </Queue>
  )
})
