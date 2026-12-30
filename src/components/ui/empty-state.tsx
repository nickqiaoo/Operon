import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * What a list, a tab or a page shows when it has nothing in it. One look everywhere:
 * no box, no dashed outline, no tinted tile around the icon.
 *
 * Say what will show up here or how to start, not that the place is empty. Where a
 * button already says that, leave out the words (DESIGN.md L6).
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  /** `h-full` to sit in the middle of a whole area; the default is a block inside a list. */
  className?: string
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}
    >
      {Icon && <Icon aria-hidden className="mb-3 size-5 shrink-0 text-muted-foreground" strokeWidth={1.6} />}
      <p className="max-w-sm text-sm font-medium text-foreground">{title}</p>
      {description && <p className="mt-1 max-w-72 text-xs leading-relaxed text-muted-foreground">{description}</p>}
      {action && <div className="mt-4 flex items-center gap-2">{action}</div>}
    </div>
  )
}
