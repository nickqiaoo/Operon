import type { ComponentProps, ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { useIntl } from 'react-intl'
import { fileCitationsToText } from '@/lib/file-citation'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { cn } from '@/lib/utils'

export function conversationPreview(text: string) {
  return fileCitationsToText(text)
    .replace(/^(?:#{1,6}|[-*])\s+/, '')
    .replace(/\*\*|`/g, '')
    .trim()
}

export function MobileConversationRow({
  icon,
  label,
  subtitle,
  running,
  updatedAt,
  className,
  ...props
}: ComponentProps<'button'> & {
  icon: ReactNode
  label: string
  subtitle?: string
  running?: boolean
  updatedAt?: number
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  return (
    <button
      type="button"
      className={cn(
        'flex min-h-mobile-row min-w-0 items-center gap-3 rounded-xl py-2 text-left active:bg-muted disabled:opacity-60',
        className,
      )}
      {...props}
    >
      <span className="grid size-10 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1">
        {/* Dimmed while it runs: on the near-white title of the dark theme the sweep would not show. */}
        <span
          className={cn(
            'text-[15px] font-medium',
            subtitle ? 'block truncate' : 'line-clamp-2 wrap-anywhere',
            running && 'text-foreground/70 shimmer',
          )}
        >
          {label}
        </span>
        {subtitle && <span className="block truncate text-[13px] text-muted-foreground">{subtitle}</span>}
      </span>
      {running ? (
        <Loader2
          className="size-4 shrink-0 animate-spin text-status-info"
          aria-label={intl.formatMessage({ id: 'task.execution.running', defaultMessage: 'Running' })}
        />
      ) : (
        updatedAt != null && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {relativeTime(updatedAt, { compact: true })}
          </span>
        )
      )}
    </button>
  )
}
