import * as React from 'react'

import { cn } from '@/lib/utils'
import { FIELD_SURFACE } from './form-styles'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        FIELD_SURFACE,
        'h-9 w-full min-w-0 px-3 py-1 text-base selection:bg-tint/20 selection:text-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground disabled:pointer-events-none md:text-sm',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
