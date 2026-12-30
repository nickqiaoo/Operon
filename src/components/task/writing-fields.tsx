import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/**
 * A new task is written, not filled in: its title and description go straight
 * on the dialog with no box, and what little else it needs sits under them as
 * a row of small selects ({@link TASK_PILL}). Every other form uses ui/ fields.
 */
export function TaskTitleField({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'w-full bg-transparent text-base font-semibold outline-none placeholder:text-muted-foreground/70',
        className,
      )}
      {...props}
    />
  )
}

export function TaskBodyField({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'field-sizing-content block max-h-80 min-h-28 w-full resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground/70',
        className,
      )}
      {...props}
    />
  )
}

/** A select trigger in the row under the text: just its icon and value, no chevron. */
export const TASK_PILL = 'h-7 max-w-full min-w-0 gap-1.5 px-2.5 text-xs [&>svg:last-child]:hidden'
