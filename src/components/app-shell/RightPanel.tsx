import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { motion, useMotionValue } from 'motion/react'
import { cn } from '@/lib/utils'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useTabsStore } from '@/stores/tabs-store'
import { ResizeHandle } from './ResizeHandle'
import { usePanelAnimation, usePanelTargetWidth } from './use-panel-animation'
import { rightPanelAnimatedWidth } from './TopBarControlsReserve'
import { leftSidebarAnimatedWidth, leftSidebarGivenWidth, leftSidebarOpenWidth } from './sidebar-motion'
import {
  CENTER_CONTENT_MIN_WIDTH,
  BOT_PANEL_DEFAULT_WIDTH,
  COORDINATOR_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_AUTO_CLOSE_BELOW,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
} from './constants'
import { TabBar } from './tabs/TabBar'
import { TabContent } from './tabs/TabContent'
import { useVisiblePanelTabs } from './tabs/use-visible-tabs'
import { NewTabPage } from './content/NewTabPage'

const defaultWidths = {
  bot: BOT_PANEL_DEFAULT_WIDTH,
  project: COORDINATOR_PANEL_DEFAULT_WIDTH,
  tools: RIGHT_PANEL_DEFAULT_WIDTH,
}

interface RightPanelProps {
  className?: string
}

/**
 * Right side panel.
 *
 * Outer motion.aside animates width 0 → target. Inner absolutely-positioned
 * div is pinned to the full target width so content doesn't squish during the
 * animation — the parent's overflow-hidden clips it. This produces the
 * "push open" feel matching Codex. The target itself widens as the left
 * sidebar closes (see `width` below), keeping the chat column's width.
 *
 * Tabs are read from useTabsStore.right.
 */
export function RightPanel({ className }: RightPanelProps) {
  const containerRef = useRef<HTMLElement | null>(null)
  const ownerKey = useTabsStore((s) => s.coordinator?.key)
  const isOpen = useAppShellStore((s) => s.rightPanelOpen)
  // A tool tab (browser, terminal, files...) opened beside a bot's or project's own
  // tabs gets the tools width; the owner's tabs keep the narrower one.
  const toolTabActive = useTabsStore((s) => {
    const active = s.right.tabs.find((t) => t.tabId === s.right.activeTabId)
    return active != null && active.payload.type !== 'coordinator'
  })
  const layout = !ownerKey || toolTabActive ? 'tools' : ownerKey.startsWith('coordinator/bot/') ? 'bot' : 'project'
  const preferredWidth = useAppShellStore((s) => {
    if (layout === 'tools') return s.rightPanelWidth
    return layout === 'bot' ? s.botPanelWidth : s.coordinatorPanelWidth
  })
  const setOpen = useAppShellStore((s) => s.setRightPanelOpen)
  const setWidth = useAppShellStore((s) => {
    if (layout === 'tools') return s.setRightPanelWidth
    return layout === 'bot' ? s.setBotPanelWidth : s.setCoordinatorPanelWidth
  })
  const expanded = useAppShellStore((s) => s.rightPanelExpanded)
  const panel = useTabsStore((s) => s.right)

  // `rightPanelWidth` is the panel's width with the left sidebar open. Whatever
  // room the sidebar gives up (all of it when closed, part of it mid-slide)
  // goes to this panel, so the chat column between them keeps the width the
  // user set instead of widening.
  //
  // The cap — the center keeps CENTER_CONTENT_MIN_WIDTH — comes from the parent
  // width, measured on resize together with the sidebar width at that moment.
  // The parent is the window minus the sidebar, so mid-slide its width follows
  // from the sidebar's live width without waiting for a measurement: the panel
  // is exact in the same frame as the sidebar, and the slide re-renders nothing.
  const measuredParentWidth = useMotionValue(Number.POSITIVE_INFINITY)
  const sidebarAtMeasure = useMotionValue(0)
  const { hasOpened, collapsed, opacity, progress } = usePanelAnimation({
    size: preferredWidth,
    isVisible: isOpen,
    ownerKey,
  })
  const width = useMotionValue(preferredWidth)
  const animatedSize = useMotionValue(0)
  const targetWidth = usePanelTargetWidth(preferredWidth, layout, isOpen && !expanded ? ownerKey : undefined)
  // Computed by hand on every input change rather than with useTransform:
  // that re-subscribes on each render, and a value set in between (the new
  // preferred width, from a layout effect) was dropped until the next change.
  const recomputeWidth = useCallback(() => {
    const sidebarNow = leftSidebarAnimatedWidth.get()
    const room = roomBesideCenter(measuredParentWidth.get() + sidebarAtMeasure.get() - sidebarNow)
    const wanted = targetWidth.get() + leftSidebarGivenWidth(leftSidebarOpenWidth.get(), sidebarNow)
    const next = Math.min(room, Math.max(RIGHT_PANEL_MIN_WIDTH, wanted))
    const shown = Math.max(0, Math.min(1, progress.get())) * next
    width.set(next)
    animatedSize.set(shown)
    // Headers size their reserve for the window's panel controls from this, frame by frame.
    rightPanelAnimatedWidth.set(shown)
  }, [width, animatedSize, progress, measuredParentWidth, sidebarAtMeasure, targetWidth])
  useLayoutEffect(() => {
    const inputs = [
      targetWidth,
      progress,
      measuredParentWidth,
      sidebarAtMeasure,
      leftSidebarOpenWidth,
      leftSidebarAnimatedWidth,
    ]
    const unsubscribe = inputs.map((value) => value.on('change', recomputeWidth))
    recomputeWidth()
    return () => unsubscribe.forEach((stop) => stop())
  }, [recomputeWidth, targetWidth, progress, measuredParentWidth, sidebarAtMeasure])

  // When the user closes the last tab, also collapse the panel itself.
  // Only fires on the > 0 → 0 transition so opening an empty panel stays open.
  const workspaceId = useTabsStore((state) => state.currentWorkspaceId)
  const previousPanel = useRef({ workspaceId, count: panel.tabs.length })
  useEffect(() => {
    if (
      previousPanel.current.workspaceId === workspaceId &&
      previousPanel.current.count > 0 &&
      panel.tabs.length === 0 &&
      isOpen
    ) {
      setOpen(false)
    }
    previousPanel.current = { workspaceId, count: panel.tabs.length }
  }, [workspaceId, panel.tabs.length, isOpen, setOpen])

  const handleResize = useCallback(
    (next: number) => {
      if (next < RIGHT_PANEL_AUTO_CLOSE_BELOW) {
        setOpen(false)
        return
      }
      const sidebarNow = leftSidebarAnimatedWidth.get()
      const room = roomBesideCenter(measuredParentWidth.get() + sidebarAtMeasure.get() - sidebarNow)
      // Stored as the width with the sidebar open: a drag while it's closed
      // shouldn't make the panel jump by the sidebar's width when it reopens.
      const given = leftSidebarGivenWidth(leftSidebarOpenWidth.get(), sidebarNow)
      setWidth(Math.max(RIGHT_PANEL_AUTO_CLOSE_BELOW, Math.min(room, next)) - given)
    },
    [setOpen, setWidth, measuredParentWidth, sidebarAtMeasure],
  )

  useLayoutEffect(() => {
    if (!isOpen || expanded) return

    const parent = containerRef.current?.parentElement
    if (parent == null) return

    const measure = () => {
      const parentWidth = parent.getBoundingClientRect().width
      // Assistant / Inbox / Board hide the mounted editor with display:none.
      // A hidden layout has no usable measurement, not a new preferred width.
      if (parentWidth <= 0) return
      sidebarAtMeasure.set(leftSidebarAnimatedWidth.get())
      measuredParentWidth.set(parentWidth)
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [expanded, isOpen, measuredParentWidth, sidebarAtMeasure])

  if (!hasOpened) return null

  return (
    <motion.aside
      ref={containerRef}
      data-app-shell-focus-area="right-panel"
      // Kept mounted while closed: inert drops focus out of it and blocks the
      // resize handle; visibility skips painting the zero-width content.
      inert={collapsed}
      aria-hidden={collapsed}
      className={cn(
        'relative ml-auto h-full min-h-0 min-w-0 overflow-visible',
        expanded ? 'w-full flex-1' : 'shrink-0',
        collapsed && 'invisible',
        className,
      )}
      style={
        expanded
          ? { opacity }
          : {
              opacity,
              width: animatedSize,
              // The width above renders a frame after the sidebar's, and on
              // that frame a greedy width would stick out past the window
              // edge. Capping against the center's CSS reserve (AppShell) holds
              // the invariant on every frame.
              maxWidth: 'calc(100% - var(--app-shell-center-min, 0px))',
            }
      }
    >
      {!expanded && (
        <ResizeHandle
          edge="left"
          defaultSize={defaultWidths[layout]}
          getSizeFromPointer={({ x }) => {
            const right = containerRef.current?.getBoundingClientRect().right ?? window.innerWidth
            return right - x
          }}
          setSize={handleResize}
        />
      )}
      <div className="absolute inset-0 min-h-0 min-w-0 overflow-hidden">
        <motion.div
          className="absolute top-0 bottom-0 left-0 flex min-w-0 flex-col border-l border-border/50 bg-background"
          style={expanded ? { width: '100%', minWidth: 0, right: 0 } : { width, minWidth: 0 }}
        >
          <RightPanelBody expanded={expanded} collapsed={collapsed} />
        </motion.div>
      </div>
    </motion.aside>
  )
}

/** Widest the panel may be in a parent this wide: the center keeps its minimum. */
function roomBesideCenter(parentWidth: number): number {
  // Match the center's minimum in AppShell, including manual splits in compact windows.
  const centerWidth = Math.min(CENTER_CONTENT_MIN_WIDTH, Math.max(parentWidth / 2, parentWidth - RIGHT_PANEL_MIN_WIDTH))
  return Math.min(RIGHT_PANEL_MAX_WIDTH, Math.floor(parentWidth - centerWidth))
}

/**
 * The tab strip and tab contents. Memoized apart from the shell: the shell
 * re-renders on every width change (a resize drag, each frame of the left
 * sidebar's animation while the panel is clamped), and none of that reaches
 * the tabs.
 */
const RightPanelBody = memo(function RightPanelBody({
  expanded,
  collapsed,
}: {
  expanded: boolean
  collapsed: boolean
}) {
  // Render from the *visible* list: browser tabs are filtered by the active
  // conversation (see use-visible-tabs.ts). RightPanel's `panel` still drives
  // "collapse once the last tab closes", which has to read the real count:
  // the filtered one would make the whole panel vanish the moment you switch
  // to a conversation that has no browser tabs.
  const rightTabs = useTabsStore((s) => s.right.tabs)
  const { tabs: visibleTabs, activeTabId: visibleActiveTabId } = useVisiblePanelTabs('right')

  return (
    <>
      {/* pr: room for App's fixed panel controls at the window's top-right.
          Expanded, the strip also starts at the sidebar's edge. */}
      <TabBar
        panelId="right"
        dragRegion
        titlebarInset={expanded}
        // No bottom line, like every other titlebar now: the strip and the
        // window's top band read as one piece.
        className="border-b-0 pr-[84px]"
      />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {rightTabs
          .filter((tab) => tab.payload.type === 'mcp-app' || visibleTabs.includes(tab))
          .map((tab) => {
            const isActive = tab.tabId === visibleActiveTabId
            return (
              <div
                key={tab.tabId}
                className="absolute inset-0 overflow-hidden"
                style={{
                  visibility: isActive ? 'visible' : 'hidden',
                  contentVisibility: !isActive && tab.payload.type === 'coordinator' ? 'hidden' : undefined,
                  opacity: isActive ? 1 : 0,
                  zIndex: isActive ? 1 : 0,
                  pointerEvents: isActive ? 'auto' : 'none',
                }}
                inert={!isActive}
                aria-hidden={!isActive}
              >
                {/* Browser / terminal overlays hide on !isActive, which is
                  what unmounting used to do for them on close. */}
                <TabContent panelId="right" tab={tab} isActive={isActive && !collapsed} />
              </div>
            )
          })}
        {/* Nothing open: the new-tab page itself, so the panel is never blank.
            Without a tab to replace, whatever it opens is a new tab. */}
        {visibleTabs.length === 0 && <NewTabPage panelId="right" isActive={!collapsed} />}
      </div>
    </>
  )
})
