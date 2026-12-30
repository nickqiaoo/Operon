import type { ReactNode } from 'react'
import { CircleAlert, Loader2 } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import type { useRecentDerivedState } from '../hooks/useRecentDerivedState'
import { useChatSession, useChatSessionStore } from './session-store'

const TONES = {
  muted: 'bg-muted/60 text-muted-foreground',
  info: 'bg-status-info/10 text-status-info',
  ok: 'bg-status-ok/10 text-status-ok',
  warn: 'bg-status-warn/10 text-status-warn',
  error: 'bg-destructive/10 text-destructive',
}

/**
 * One line above the composer. On a phone it sits over the transcript, and its
 * 10% tint alone let the messages behind read through it: there the composer's
 * glass goes underneath and the tint stays on top.
 */
function Notice({
  tone,
  glass,
  className,
  children,
}: {
  tone: keyof typeof TONES
  glass: boolean
  className?: string
  children: ReactNode
}) {
  const notice = (
    <div
      className={cn('flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs', TONES[tone], !glass && 'mb-2', className)}
    >
      {children}
    </div>
  )
  return glass ? <div className="mb-2 overflow-hidden rounded-lg liquid-glass">{notice}</div> : notice
}

function DismissButton({ className, onClick }: { className: string; onClick: () => void }) {
  const intl = useIntl()
  return (
    <button
      type="button"
      className={cn('ml-2 shrink-0 rounded px-1.5 py-0.5 transition-colors', className)}
      onClick={onClick}
      aria-label={intl.formatMessage({ id: 'editor.cacheExpiry.dismiss', defaultMessage: 'Dismiss' })}
    >
      &times;
    </button>
  )
}

type Runtime = ReturnType<typeof useChatRuntime>

export interface ConnectionState {
  /** What went wrong with the last request; undefined while nothing is. */
  error: Runtime['chatError']
  reconnecting: boolean
  reconnectFailed: boolean
  retry: () => void
}

/** The stream dropped, or the request failed. */
export function ConnectionNotice({
  connection: { error, reconnecting, reconnectFailed, retry },
  glass,
}: {
  connection: ConnectionState
  glass: boolean
}) {
  if (reconnecting) {
    // A dropped stream (typically the phone coming back from background) that is
    // being resumed: not an error yet, so no red banner with the raw fetch
    // message ("Load failed").
    return (
      <Notice tone="muted" glass={glass}>
        <Loader2 className="size-3.5 shrink-0 animate-spin" />
        <span>
          <FormattedMessage id="editor.chat.reconnecting" defaultMessage="Reconnecting…" />
        </span>
      </Notice>
    )
  }
  if (!error) return null
  return (
    <Notice tone="error" glass={glass} className="items-start py-2">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      {reconnectFailed ? (
        <>
          <span className="flex-1">
            <FormattedMessage
              id="editor.chat.connectionLost"
              defaultMessage="Connection lost. The reply may still be running on your computer."
            />
          </span>
          <button type="button" onClick={retry} className="shrink-0 font-medium underline-offset-2 hover:underline">
            <FormattedMessage id="editor.chat.reconnect" defaultMessage="Retry" />
          </button>
        </>
      ) : (
        <span className="break-all">
          {error.message || <FormattedMessage id="editor.chat.errorOccurred" defaultMessage="An error occurred" />}
        </span>
      )}
    </Notice>
  )
}

/** The conversation is being compacted, or just was: here (`/compact`) or by the agent itself. */
export function CompactionNotice({
  compacting,
  compacted,
  glass,
}: {
  compacting: boolean
  /** What the agent's last reply says about compacting itself. */
  compacted: ReturnType<typeof useRecentDerivedState>['compactedInfo']
  glass: boolean
}) {
  const session = useChatSessionStore()
  const result = useChatSession((state) => state.compactResult)
  const dismissed = useChatSession((state) => state.dismissedCompaction)
  const done = <FormattedMessage id="editor.compact.done" defaultMessage="Context compacted" />

  if (compacting) {
    return (
      <Notice tone="info" glass={glass}>
        <Loader2 className="size-3.5 animate-spin" />
        <span>
          <FormattedMessage id="editor.compact.loading" defaultMessage="Compacting conversation history…" />
        </span>
      </Notice>
    )
  }
  if (result) {
    return (
      <Notice tone="ok" glass={glass} className="justify-between gap-0">
        <span>
          {result.originalMessageCount && result.newMessageCount ? (
            <FormattedMessage
              id="editor.compact.doneMessages"
              defaultMessage="Context compacted ({original} messages → {updated} for model)"
              values={{ original: result.originalMessageCount, updated: result.newMessageCount }}
            />
          ) : (
            done
          )}
        </span>
        <DismissButton className="hover:bg-status-ok/10" onClick={() => session.setState({ compactResult: null })} />
      </Notice>
    )
  }
  if (!compacted || dismissed === JSON.stringify(compacted)) return null
  return (
    <Notice tone="warn" glass={glass} className="justify-between gap-0">
      <span>
        {compacted.originalTokenCount && compacted.newTokenCount ? (
          <FormattedMessage
            id="editor.compact.doneTokens"
            defaultMessage="Context compacted ({original} → {updated} tokens)"
            values={{ original: compacted.originalTokenCount, updated: compacted.newTokenCount }}
          />
        ) : (
          done
        )}
      </span>
      <DismissButton
        className="hover:bg-status-warn/10"
        onClick={() => session.setState({ dismissedCompaction: JSON.stringify(compacted) })}
      />
    </Notice>
  )
}

/** An idle hour empties the agent's prompt cache: the next message costs the whole context again. */
export function CacheExpiredNotice({
  usedTokens,
  onDismiss,
  glass,
}: {
  usedTokens: number | undefined
  onDismiss: () => void
  glass: boolean
}) {
  const command = <code className="rounded bg-status-warn/15 px-1 font-mono">/clear</code>
  return (
    <Notice tone="warn" glass={glass} className="items-start justify-between border border-status-warn/15">
      <span>
        {usedTokens ? (
          <FormattedMessage
            id="editor.cacheExpiry.withTokens"
            defaultMessage="Prompt cache expired after an hour idle — {tokens} tokens are no longer cached and will be re-read on your next message. Use {command} to start fresh."
            values={{ tokens: usedTokens.toLocaleString(), command }}
          />
        ) : (
          <FormattedMessage
            id="editor.cacheExpiry.noTokens"
            defaultMessage="Prompt cache expired after an hour idle — this conversation is no longer cached. Use {command} to start fresh."
            values={{ command }}
          />
        )}
      </span>
      <DismissButton className="hover:bg-status-warn/15" onClick={onDismiss} />
    </Notice>
  )
}
