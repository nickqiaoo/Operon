import type { ComponentPropsWithoutRef } from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'

export function ContextAction({
  icon: Icon,
  children,
  ...props
}: ComponentPropsWithoutRef<'button'> & { icon: LucideIcon }) {
  return (
    <button
      type="button"
      {...props}
      className="-mx-2 flex min-h-10 w-[calc(100%+1rem)] items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] font-medium hover:bg-row-hover disabled:opacity-50"
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
      {children}
      <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground/70" />
    </button>
  )
}
