import * as React from 'react'
import { Button } from './button'
import { cn } from '@/lib/utils'

/**
 * A button that is only an icon. `label` is required: it is the tooltip and what a
 * screen reader says (DESIGN.md X2). Never smaller than 24px.
 */
export function IconButton({
  label,
  size = 'icon-xs',
  className,
  ...props
}: {
  label: string
  /** 24px inside a row or a panel header, 32px in a toolbar. */
  size?: 'icon-xs' | 'icon-sm'
} & Omit<React.ComponentProps<typeof Button>, 'size' | 'variant' | 'aria-label' | 'title'>) {
  return (
    <Button
      type="button"
      variant="ghost"
      size={size}
      aria-label={label}
      title={label}
      className={cn('text-muted-foreground hover:text-foreground', className)}
      {...props}
    />
  )
}
