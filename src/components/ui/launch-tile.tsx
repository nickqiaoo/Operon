import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * A tile that opens or starts something: a kind of tab, an app, a schedule template.
 * One filled surface, no outline and no shadow. `stacked` puts the icon over the title
 * (short names in a grid); otherwise they sit side by side, with room for a description.
 */
export function LaunchTile({
  icon,
  title,
  description,
  meta,
  stacked,
  className,
  ...props
}: {
  icon: ReactNode
  title: string
  description?: ReactNode
  /** Small text at the right end of the title line. */
  meta?: ReactNode
  stacked?: boolean
} & Omit<React.ComponentProps<'button'>, 'title' | 'children'>) {
  return (
    <button
      type="button"
      title={title}
      className={cn(
        'flex min-w-0 rounded-xl bg-secondary text-left outline-none transition-colors hover:bg-secondary-hover focus-visible:ring-[3px] focus-visible:ring-ring/50 active:bg-secondary-active disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-secondary',
        stacked ? 'min-h-22 flex-col items-start justify-center gap-3 px-4 @md:px-5' : 'gap-3 px-4 py-3.5',
        !stacked && !description && 'items-center',
        className,
      )}
      {...props}
    >
      {icon}
      <span className={cn('min-w-0', stacked ? 'max-w-full' : 'flex-1')}>
        <span className="flex items-baseline justify-between gap-2">
          <span className={cn('truncate text-sm text-foreground', !stacked && 'font-medium')}>{title}</span>
          {meta && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{meta}</span>}
        </span>
        {description && <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{description}</span>}
      </span>
    </button>
  )
}
