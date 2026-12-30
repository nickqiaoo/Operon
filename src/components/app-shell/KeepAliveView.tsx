import { memo, Suspense, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { PageVisibleContext } from '@/lib/page-visibility'

interface KeepAliveViewProps {
  /** Opened at least once. Until then nothing is rendered. */
  mounted: boolean
  /** The view on screen. Inactive views are kept with `display: none`. */
  active: boolean
  /** On screen and not covered by a full-screen page; read below via `usePageVisible()`. */
  visible: boolean
  /** Keep passing `children` down while hidden: what it shows can change from outside (a chat opened in the background). */
  live?: boolean
  children: ReactNode
}

/**
 * One of the main views (Assistant, Inbox, Board, the workbench). It mounts the first time it is
 * opened and then stays mounted while another is up, so coming back finds it as it was left
 * (selected channel, scroll, filters, a chat still streaming).
 *
 * Not React's `<Activity>`: a hidden Activity tears down its effects, which would drop the live
 * subscriptions these views keep running in the background (chat streams, the assistant thread).
 *
 * While a view stays hidden, `App` rendering again does not reach it; its own state and
 * subscriptions still do. Otherwise every page opened so far renders again on each switch. It is
 * handed the current `children` when it is shown, and once more as it is hidden (`active` props).
 */
export const KeepAliveView = memo(
  function KeepAliveView({ mounted, active, visible, children }: KeepAliveViewProps) {
    if (!mounted) return null
    return (
      <div className={cn('flex min-h-0 flex-1 flex-col', !active && 'hidden')}>
        {/* A page's code may still be on its way (lazy-page.ts). */}
        <PageVisibleContext value={visible}>
          <Suspense>{children}</Suspense>
        </PageVisibleContext>
      </div>
    )
  },
  (prev, next) =>
    !next.live && !prev.active && !next.active && prev.mounted === next.mounted && prev.visible === next.visible,
)
