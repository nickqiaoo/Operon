import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './dropdown-menu'

/**
 * The right-click menu of one row: wrap the row, pass `DropdownMenuItem`s as
 * `menu`. It opens at the pointer, and the row keeps its hover fill meanwhile so
 * it is clear what the menu is about. `menu` is only mounted while open, so it
 * can read what it needs with hooks of its own.
 */
export function ContextMenu({
  menu,
  children,
  className,
}: {
  menu: ReactNode
  children: ReactNode
  className?: string
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const row = useRef<HTMLElement | null>(null)

  const open = (event: MouseEvent<HTMLDivElement>) => {
    // React bubbles through portals: a right-click in a dialog this row opened is not on the row.
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    row.current = event.target.closest<HTMLElement>('button, a, [tabindex]')
    setPoint({ x: event.clientX, y: event.clientY })
  }

  return (
    <div
      className={cn('contents data-open:*:bg-row-hover', className)}
      data-open={point ? '' : undefined}
      onContextMenu={open}
    >
      {children}
      {point && (
        <DropdownMenu
          open
          onOpenChange={(next) => {
            if (!next) setPoint(null)
          }}
        >
          {/* In the body: a transformed ancestor would move a fixed element with it. */}
          {createPortal(
            <DropdownMenuTrigger asChild>
              <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: point.x, top: point.y }} />
            </DropdownMenuTrigger>,
            document.body,
          )}
          <DropdownMenuContent
            align="start"
            sideOffset={2}
            className="min-w-44"
            onCloseAutoFocus={(event) => {
              // The anchor is gone by now: focus goes back to the row.
              event.preventDefault()
              row.current?.focus({ preventScroll: true })
            }}
          >
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
