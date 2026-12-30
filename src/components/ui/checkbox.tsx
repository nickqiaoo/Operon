import { Check, Minus } from 'lucide-react'
import { cn } from '@/lib/utils'

/** A checkbox. Inside a `<label>`, the whole label toggles it. `mixed`: some of what it stands for is checked. */
export function Checkbox({
  checked,
  onCheckedChange,
  className,
  ...props
}: {
  checked: boolean | 'mixed'
  onCheckedChange: (checked: boolean) => void
} & Omit<React.ComponentProps<'button'>, 'type' | 'role' | 'onClick' | 'children'>) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={() => onCheckedChange(checked !== true)}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
        checked ? 'border-transparent bg-brand-fill text-white' : 'border-border/60 bg-field hover:bg-field-hover',
        className,
      )}
      {...props}
    >
      {checked === 'mixed' ? (
        <Minus className="size-3" strokeWidth={3} />
      ) : checked ? (
        <Check className="size-3" strokeWidth={3} />
      ) : null}
    </button>
  )
}
