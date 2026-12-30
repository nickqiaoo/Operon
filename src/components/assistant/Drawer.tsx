import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { useEffect, useState } from 'react'
import { usePageVisible } from '@/lib/page-visibility'
import { cn } from '@/lib/utils'

const TRANSITION_MS = 300

/**
 * Two-phase open/close for a drawer that shows `value`: `shown` keeps the last
 * value mounted through the slide-out, `active` flips a frame after mount so
 * the browser animates in from off-screen. Escape closes. On the phone it is a page:
 * `hidden` while a swipe back moves a picture of it off the one underneath.
 */
export function useDrawer<T>(
  value: T | null,
  onClose: () => void,
): { shown: T | null; active: boolean; hidden: boolean } {
  const open = value != null
  const [shown, setShown] = useState<T | null>(value)
  if (open && !Object.is(shown, value)) setShown(() => value)
  const [entered, setEntered] = useState(false)

  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => setEntered(true))
      return () => {
        cancelAnimationFrame(id)
        setEntered(false)
      }
    }
    const id = setTimeout(() => setShown(null), TRANSITION_MS)
    return () => clearTimeout(id)
  }, [open])

  // The page stays mounted while another one is shown: an Escape there isn't for this drawer.
  const pageVisible = usePageVisible()
  const [swiping, setSwiping] = useState(false)
  const back = () => {
    // Already off the screen: no slide-out after it.
    if (swiping) setShown(null)
    onClose()
  }
  useBackHandler(open && pageVisible, back, { preview: { show: setSwiping } })
  useEffect(() => {
    if (!open || !pageVisible) return
    const onKey = (e: KeyboardEvent) => {
      // Already handled (a mention picker closing, a field cancelling): not ours.
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, pageVisible, onClose])

  return { shown, active: open && entered, hidden: open && swiping }
}

/**
 * The panel itself, slid in over the right rail. Non-modal: the wrapper lets
 * clicks through, so the thread stays usable while it is open.
 */
export function DrawerShell({
  active,
  hidden,
  className,
  children,
}: {
  active: boolean
  hidden?: boolean
  /** Overrides, e.g. the width. */
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className="pointer-events-none absolute inset-0 z-30" hidden={hidden}>
      <div
        className={cn(
          'pointer-events-auto absolute right-0 top-0 flex h-full w-[640px] max-w-[92%] flex-col border-l border-border/50 bg-popover shadow-drawer dark:border-border/35',
          'transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform',
          active ? 'translate-x-0' : 'translate-x-full',
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}
