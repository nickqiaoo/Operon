import type { ComponentType, ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { SEGMENT, SEGMENT_TRACK } from './form-styles'

export interface SegmentOption<T extends string> {
  value: T
  label: ReactNode
  icon?: ComponentType<{ className?: string }>
  testId?: string
}

/**
 * One choice out of two to four short ones, all in view, applied on click: a color
 * mode, List / Board. More options, long labels or a list that may grow: `Select`.
 * Several at once (weekdays) is not this. When the choice switches a panel in the
 * same place, `Tabs` has the same look and wires up the panels.
 *
 * As wide as its labels; pass `w-full` to fill the row with equal segments.
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  disabled,
  className,
  'aria-label': ariaLabel,
}: {
  value: T
  onValueChange: (value: T) => void
  options: readonly SegmentOption<T>[]
  disabled?: boolean
  className?: string
  'aria-label': string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-slot="segmented-control"
      className={cn(SEGMENT_TRACK, 'phone:h-10', className)}
    >
      {options.map(({ value: id, label, icon: Icon, testId }) => (
        <button
          key={id}
          type="button"
          data-testid={testId}
          data-state={value === id ? 'active' : 'inactive'}
          aria-pressed={value === id}
          disabled={disabled}
          onClick={() => onValueChange(id)}
          className={cn(SEGMENT, 'phone:text-sm')}
        >
          {Icon && <Icon className="size-3.5 shrink-0" />}
          {label}
        </button>
      ))}
    </div>
  )
}
