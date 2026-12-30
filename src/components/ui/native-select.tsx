import * as React from 'react'
import { ChevronDownIcon } from 'lucide-react'

import { cn } from '@/lib/utils'
import { FIELD_SURFACE, ROW_SURFACE } from './form-styles'

/** The platform's own select in a field's look: on phones it opens the system picker. `className` sizes the wrapper. */
function NativeSelect({
  className,
  variant = 'field',
  children,
  ...props
}: React.ComponentProps<'select'> & {
  /** `row`: a choice in a FieldPanel, value at the right. */
  variant?: 'field' | 'row'
}) {
  return (
    <span data-slot="native-select" className={cn('relative inline-flex h-9 min-w-0 items-center text-sm', className)}>
      <select
        className={cn(
          'size-full min-w-0 appearance-none truncate text-[length:inherit]',
          variant === 'row' ? [ROW_SURFACE, 'pl-2.5 pr-7 [text-align-last:right]'] : [FIELD_SURFACE, 'pl-2.5 pr-7'],
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDownIcon
        aria-hidden
        className="pointer-events-none absolute right-2.5 size-3.5 text-muted-foreground opacity-60"
      />
    </span>
  )
}

export { NativeSelect }
