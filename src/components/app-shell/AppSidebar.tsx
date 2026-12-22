import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { motion, useTransform, type MotionValue } from "motion/react"
import { useIntl } from "react-intl"
import { ChevronLeft, ChevronRight, PanelLeft, SquarePen } from "lucide-react"
import { useAppShellStore, useSidebarShown } from "@/stores/app-shell-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { goForward, useNavigationHistory } from "@/stores/navigation-history"
import { startNewChat } from "@/lib/new-chat"
import { navigateBack } from "@/lib/shortcuts/commands"
import { formatAccelerator } from "@/lib/shortcuts/accelerator"
import { useShortcutsStore } from "@/stores/shortcuts-store"
import { ProjectSidebar } from "@/components/project/ProjectSidebar"
import type { Notification } from "@/types/notification"
import type { OpenChat } from "@/lib/active-conversations"
import { cn } from "@/lib/utils"
import { LeftSidebar } from "./LeftSidebar"
import {
  CENTER_CONTENT_MIN_WIDTH,
  HISTORY_BUTTON_GAP,
  HISTORY_BUTTONS_MIN_LEFT,
  HISTORY_BUTTONS_RIGHT_INSET,
  HISTORY_BUTTONS_WIDTH,
  LEFT_SIDEBAR_CENTER_RESERVE,
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH,
  NEW_CHAT_BUTTON_LEFT,
  RIGHT_PANEL_AUTO_CLOSE_BELOW,
  SIDEBAR_TOGGLE_LEFT,
  TITLEBAR_TOGGLE_CLEARANCE,
} from "./constants"
import { TitlebarClearanceContext } from "./TitlebarRow"
import { usePanelAnimation } from "./use-panel-animation"
import { leftSidebarAnimatedWidth, leftSidebarOpenWidth } from "./sidebar-motion"
import { useSidebarAttention } from "./use-sidebar-attention"

/*
 * The sidebar's collapsed flag is read here and in the corner controls only, never
 * in App: App re-rendering on a toggle re-rendered every page it hosts (the
 * right panel, the Assistant's activity, the Inbox list…), a long task that
 * swallowed the first ~160ms of the open animation. Titlebars receive a
 * stable MotionValue so their padding follows the sidebar without React renders.
 */

interface AppSidebarProps {
  onOpenSpec: (taskId: number, projectId: number) => void
  onOpenNotification: (notification: Notification) => void
  onOpenChat: OpenChat
  children: ReactNode
}

export const AppSidebar = memo(function AppSidebar({ onOpenSpec, onOpenNotification, onOpenChat, children }: AppSidebarProps) {
  const shown = useSidebarShown()
  const setSidebarCollapsed = useAppShellStore((s) => s.setSidebarCollapsed)
  const [width, setWidth] = useState(LEFT_SIDEBAR_DEFAULT_WIDTH)
  const previousWindowWidth = useRef(Infinity)
  const maxWidth = __APP_TARGET__ === "electron"
    ? `max(${LEFT_SIDEBAR_MIN_WIDTH}px, calc(100vw - ${LEFT_SIDEBAR_CENTER_RESERVE}px))`
    : undefined

  useLayoutEffect(() => {
    if (__APP_TARGET__ !== "electron") return

    const handleWindowResize = () => {
      const windowWidth = window.innerWidth
      const shrinking = windowWidth < previousWindowWidth.current
      previousWindowWidth.current = windowWidth
      if (!shrinking) return

      const shell = useAppShellStore.getState()
      const open = !shell.sidebarCollapsed
      const sidebarWidth = open ? width : 0
      const splitMinWidth = sidebarWidth + CENTER_CONTENT_MIN_WIDTH + RIGHT_PANEL_AUTO_CLOSE_BELOW
      if (shell.rightPanelOpen && !shell.rightPanelExpanded && windowWidth < splitMinWidth) {
        shell.setRightPanelOpen(false)
      }
      if (open && windowWidth < LEFT_SIDEBAR_MIN_WIDTH + LEFT_SIDEBAR_CENTER_RESERVE) {
        shell.setSidebarCollapsed(true)
      }
    }

    handleWindowResize()
    window.addEventListener("resize", handleWindowResize)
    return () => window.removeEventListener("resize", handleWindowResize)
  }, [width])

  const { progress, collapsed: closed } = usePanelAnimation({
    size: width,
    isVisible: shown,
  })
  const animatedWidth = useTransform(progress, (value) => value * width)
  // Published for RightPanel, which takes up the room this gives (see
  // sidebar-motion). One subscription for the component's life, so no frame of
  // the slide can land between an unsubscribe and a resubscribe.
  const widthRef = useRef(width)
  widthRef.current = width
  useLayoutEffect(() => {
    leftSidebarOpenWidth.set(width)
    leftSidebarAnimatedWidth.set(progress.get() * width)
  }, [width, progress])
  useLayoutEffect(
    () => progress.on("change", (value) => leftSidebarAnimatedWidth.set(value * widthRef.current)),
    [progress]
  )
  const titlebarClearance = useTransform(animatedWidth, (value) =>
    Math.max(0, TITLEBAR_TOGGLE_CLEARANCE - value)
  )

  return (
    <TitlebarClearanceContext.Provider value={titlebarClearance}>
      <div className={cn("flex h-full w-full", shown ? "bg-sidebar" : "bg-background")}>
        <LeftSidebar
          isOpen={shown}
          closed={closed}
          animatedWidth={animatedWidth}
          maxWidth={maxWidth}
          progress={progress}
          onWidthChange={setWidth}
          onClose={() => setSidebarCollapsed(true)}
        >
          <ProjectSidebar onOpenSpec={onOpenSpec} onOpenNotification={onOpenNotification} onOpenChat={onOpenChat}
            width={width} maxWidth={maxWidth} />
        </LeftSidebar>
        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background",
            shown &&
              "rounded-l-2xl after:pointer-events-none after:absolute after:inset-0 after:z-30 after:rounded-l-2xl after:border-y after:border-l after:border-border/50 dark:after:border-border/35"
          )}
        >
          {children}
        </div>
      </div>
      {/* After the titlebars: see TitlebarCornerControls. */}
      <TitlebarCornerControls sidebarWidth={animatedWidth} />
    </TitlebarClearanceContext.Provider>
  )
})

const cornerButtonClassName =
  "no-drag pointer-events-auto relative flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40"

/**
 * The sidebar toggle, Back / Forward, and (when collapsed) New chat, rendered
 * after every titlebar: native drag hit-testing follows DOM order, so a
 * `drag-region` placed later would cover their `no-drag`. The toggle stays
 * pinned at the window's top-left; Back / Forward ride the sidebar's right edge.
 */
function TitlebarCornerControls({ sidebarWidth }: { sidebarWidth: MotionValue<number> }) {
  const historyLeft = useTransform(sidebarWidth, (width) =>
    Math.max(HISTORY_BUTTONS_MIN_LEFT, width - HISTORY_BUTTONS_RIGHT_INSET - HISTORY_BUTTONS_WIDTH)
  )
  return (
    <>
      <div className="no-drag absolute top-0 z-50 flex h-10 items-center" style={{ left: SIDEBAR_TOGGLE_LEFT }}>
        <SidebarToggle />
      </div>
      <motion.div
        className="no-drag absolute top-0 z-50 flex h-10 items-center"
        style={{ left: historyLeft, gap: HISTORY_BUTTON_GAP }}
      >
        <HistoryButtons />
      </motion.div>
      <TitlebarNewChatButton sidebarWidth={sidebarWidth} />
    </>
  )
}

/** Shown beside Back / Forward once the sidebar is collapsed. */
function TitlebarNewChatButton({ sidebarWidth }: { sidebarWidth: MotionValue<number> }) {
  const intl = useIntl()
  const shown = useSidebarShown()
  const label = intl.formatMessage({ id: "sidebar.newChat", defaultMessage: "New chat" })
  const title = useLabelWithShortcut("newChat", label)
  // Fade in after the sidebar edge clears this slot so it never overlaps the
  // sliding Back / Forward buttons while collapsing.
  const opacity = useTransform(sidebarWidth, [0, NEW_CHAT_BUTTON_LEFT], [1, 0])

  if (shown) return null

  return (
    <motion.div
      className="no-drag absolute top-0 z-50 flex h-10 items-center"
      style={{ left: NEW_CHAT_BUTTON_LEFT, opacity }}
    >
      <button
        type="button"
        data-testid="titlebar-new-chat"
        aria-label={label}
        title={title}
        onClick={() => void startNewChat()}
        className={cornerButtonClassName}
      >
        <SquarePen className="size-4" />
      </button>
    </motion.div>
  )
}

/** "Back (⌘[)": the label, with the key bound to it now, if any. */
function useLabelWithShortcut(commandId: string, label: string): string {
  const key = useShortcutsStore((s) => s.keysFor(commandId)[0])
  const shortcut = key ? formatAccelerator(key) : ""
  return shortcut ? `${label} (${shortcut})` : label
}

function HistoryButtons() {
  const intl = useIntl()
  const canGoBack = useNavigationHistory((s) => s.canGoBack)
  const canGoForward = useNavigationHistory((s) => s.canGoForward)
  // Back from Settings closes it, though the buttons are hidden under it.
  const pageOpen = useNavigationStore((s) => s.pages.length > 0)
  const backLabel = intl.formatMessage({ id: "titlebar.back", defaultMessage: "Back" })
  const forwardLabel = intl.formatMessage({ id: "titlebar.forward", defaultMessage: "Forward" })
  const backTitle = useLabelWithShortcut("navigateBack", backLabel)
  const forwardTitle = useLabelWithShortcut("navigateForward", forwardLabel)

  return (
    <>
      <button
        type="button"
        data-testid="navigate-back"
        aria-label={backLabel}
        title={backTitle}
        disabled={!canGoBack && !pageOpen}
        onClick={navigateBack}
        className={cornerButtonClassName}
      >
        <ChevronLeft className="size-4" />
      </button>
      <button
        type="button"
        data-testid="navigate-forward"
        aria-label={forwardLabel}
        title={forwardTitle}
        disabled={!canGoForward || pageOpen}
        onClick={goForward}
        className={cornerButtonClassName}
      >
        <ChevronRight className="size-4" />
      </button>
    </>
  )
}

/** With the sidebar collapsed it carries a dot when something in the sidebar wants the user. */
function SidebarToggle() {
  const intl = useIntl()
  const shown = useSidebarShown()
  const toggleSidebar = useAppShellStore((s) => s.toggleSidebar)
  const label = !shown
    ? intl.formatMessage({ id: "app.expandSidebar", defaultMessage: "Expand sidebar" })
    : intl.formatMessage({ id: "sidebar.collapse", defaultMessage: "Collapse sidebar" })

  return (
    <button
      type="button"
      data-testid="toggle-sidebar"
      aria-label={label}
      aria-expanded={shown}
      title={label}
      onClick={toggleSidebar}
      className={cornerButtonClassName}
    >
      <PanelLeft aria-hidden className="size-4 -translate-y-px">
        {!shown && <SidebarAttentionDot />}
      </PanelLeft>
    </button>
  )
}

/** Its own component: the counts behind it follow every turn and inbox event. */
function SidebarAttentionDot() {
  const attention = useSidebarAttention()
  if (!attention) return null
  // Center the dot between PanelLeft's divider (x=9) and right edge (x=21).
  return (
    <circle
      data-testid="sidebar-attention-dot"
      cx="15"
      cy="12"
      r="3"
      stroke="none"
      className={cn(
        "animate-in fade-in duration-150",
        attention === "action" ? "fill-accent-warm" : "fill-brand",
      )}
    />
  )
}
