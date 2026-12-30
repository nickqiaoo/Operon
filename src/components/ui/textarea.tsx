import * as React from 'react'

import { cn } from '@/lib/utils'
import { FIELD_SURFACE } from './form-styles'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        FIELD_SURFACE,
        // It grows with its text, so no resize grip. An area this large does not
        // change its fill under the pointer.
        'hover:bg-field focus-visible:bg-field field-sizing-content flex max-h-72 min-h-16 w-full resize-none px-3 py-2 text-base leading-relaxed md:text-sm',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
