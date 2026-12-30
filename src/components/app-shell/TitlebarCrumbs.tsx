import { createContext, useContext, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/** A top-level page's name. The page's body does not repeat it. */
export function TitlebarTitle({ className, ...props }: ComponentProps<'h1'>) {
  return <h1 {...props} className={cn('min-w-0 truncate text-[13px] font-medium text-foreground', className)} />
}

/** The page a detail belongs to, and the way back to it: "Bots ›". */
export function TitlebarCrumb({ className, ...props }: ComponentProps<'button'>) {
  return (
    <>
      <button
        type="button"
        {...props}
        className={cn(
          'no-drag -mx-1 min-w-0 shrink-0 truncate rounded-md px-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          className,
        )}
      />
      <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
    </>
  )
}

/** The detail that is open: the last crumb. */
export function TitlebarCurrent({ className, ...props }: ComponentProps<'span'>) {
  return <span {...props} className={cn('min-w-0 truncate text-[13px] font-medium text-foreground', className)} />
}

/** Where a detail inside the page puts its crumbs and actions, in place of the page's own. */
export const TitlebarSlot = createContext<HTMLElement | null>(null)

/** A detail's crumbs and actions: in the page's titlebar, or on a row of their own where there is none. */
export function TitlebarDetail({ children }: { children: ReactNode }) {
  const slot = useContext(TitlebarSlot)
  return slot ? (
    createPortal(children, slot)
  ) : (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/40 px-4">{children}</div>
  )
}
