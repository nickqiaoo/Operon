import * as React from 'react'

import { cn } from '@/lib/utils'
import { FIELD_LABEL } from './form-styles'

/**
 * A form row: the label above its control. The label is text only: the control
 * carries its own `aria-label`, or passes `htmlFor` with its id.
 */
function Field({
  label,
  htmlFor,
  className,
  children,
}: {
  label: React.ReactNode
  htmlFor?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div data-slot="field" className={cn('min-w-0 space-y-1.5', className)}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className={FIELD_LABEL}>
          {label}
        </label>
      ) : (
        <span className={FIELD_LABEL}>{label}</span>
      )}
      {children}
    </div>
  )
}

/**
 * The choices of a form, gathered on one fill instead of a box each: SelectRow
 * for something picked from a list, FieldRow for a switch or a small input.
 */
function FieldPanel({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-panel" className={cn('rounded-xl bg-field p-1 empty:hidden', className)} {...props} />
}

const ROW_LABEL = 'text-sm text-foreground/85'

/** The control (`variant="row"`, or ROW_SURFACE) covers the whole row, so all of it opens the list. */
function SelectRow({
  label,
  htmlFor,
  className,
  children,
}: {
  label: React.ReactNode
  htmlFor?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div data-slot="select-row" className={cn('relative flex min-h-9 min-w-0 items-center', className)}>
      {children}
      <label
        htmlFor={htmlFor}
        className={cn(ROW_LABEL, 'pointer-events-none absolute left-2.5 max-w-[31%] truncate phone:max-w-[35%]')}
      >
        {label}
      </label>
    </div>
  )
}

function FieldRow({
  label,
  htmlFor,
  className,
  children,
}: {
  label: React.ReactNode
  htmlFor?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      data-slot="field-row"
      className={cn('flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2.5 py-0.5', className)}
    >
      <label htmlFor={htmlFor} className={ROW_LABEL}>
        {label}
      </label>
      {children}
    </div>
  )
}

export { Field, FieldPanel, FieldRow, SelectRow }
