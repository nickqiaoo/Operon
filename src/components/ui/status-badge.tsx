import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

export type StatusTone = 'ok' | 'warn' | 'error' | 'info' | 'neutral'

/** The one tint per state: also for the small icon tiles that lead a row. */
export const STATUS_TONE: Record<StatusTone, string> = {
  ok: 'bg-status-ok/10 text-status-ok',
  warn: 'bg-status-warn/10 text-status-warn',
  error: 'bg-status-error/10 text-status-error',
  info: 'bg-status-info/10 text-status-info',
  neutral: 'bg-muted text-muted-foreground',
}

/** A state in a word or two, beside the thing it describes. */
export function StatusBadge({
  tone,
  busy,
  className,
  children,
  ...props
}: {
  tone: StatusTone
  /** Turns a spinner in front: something is working on it right now. */
  busy?: boolean
  children: ReactNode
} & React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="status-badge"
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium leading-4 [&>svg]:size-3 [&>svg]:shrink-0',
        STATUS_TONE[tone],
        className,
      )}
      {...props}
    >
      {busy && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
      {children}
    </span>
  )
}
