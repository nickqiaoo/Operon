import { useCallback, type ReactNode } from "react"
import { motion, useTransform, type MotionValue } from "motion/react"
import { cn } from "@/lib/utils"
import { ResizeHandle } from "./ResizeHandle"
import {
  LEFT_SIDEBAR_AUTO_CLOSE_BELOW,
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  LEFT_SIDEBAR_MAX_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH,
} from "./constants"
import { useIntl } from "react-intl"

interface LeftSidebarProps {
  children: ReactNode
  /** Whether the sidebar should currently be open. */
  isOpen: boolean
  /** It has finished closing: nothing of it is drawn. */
  closed: boolean
  animatedWidth: MotionValue<number>
  maxWidth?: string
  progress: MotionValue<number>
  onWidthChange: (width: number) => void
  /** Called when a resize drag shrinks the sidebar past the auto-close size. */
  onClose: () => void
  className?: string
}

const clampWidth = (value: number) =>
  Math.max(LEFT_SIDEBAR_MIN_WIDTH, Math.min(LEFT_SIDEBAR_MAX_WIDTH, value))

// Labels are gone well before the edge reaches them, and come in once the
// sidebar is mostly open, so no half-clipped text lingers in the slow tail.
const labelOpacity = (progress: number) =>
  Math.max(0, Math.min(1, (progress - 0.25) / 0.75))

/**
 * The sidebar column. Its content keeps its full width and is clipped while
 * `animatedWidth` runs: reflowing the tree every frame would cost a layout.
 */
export function LeftSidebar({
  children,
  isOpen,
  closed,
  animatedWidth,
  maxWidth,
  progress,
  onWidthChange,
  onClose,
  className,
}: LeftSidebarProps) {
  const intl = useIntl()
  const animatedLabelOpacity = useTransform(progress, labelOpacity)
  const style = {
    width: animatedWidth,
    maxWidth,
    "--sidebar-label-opacity": animatedLabelOpacity,
  }

  const handleResize = useCallback(
    (next: number) => {
      if (next < LEFT_SIDEBAR_AUTO_CLOSE_BELOW) {
        onClose()
        return
      }
      onWidthChange(clampWidth(next))
    },
    [onClose, onWidthChange]
  )

  return (
    <motion.aside
      aria-label={intl.formatMessage({ id: "sidebar.mainNavigation", defaultMessage: "Main navigation" })}
      data-testid="left-sidebar"
      // Closed, it is out of the tab order and the accessibility tree.
      inert={closed}
      aria-hidden={closed || undefined}
      className={cn(
        "relative h-full min-h-0 min-w-0 shrink-0",
        closed && "invisible",
        className
      )}
      style={style}
    >
      <div className="absolute inset-y-0 left-0 flex w-full min-w-0 flex-col overflow-hidden bg-sidebar">
        {children}
      </div>
      {isOpen && (
        <ResizeHandle
          edge="right"
          defaultSize={LEFT_SIDEBAR_DEFAULT_WIDTH}
          // Docked at the viewport's left edge.
          getSizeFromPointer={({ x }) => x}
          setSize={handleResize}
        />
      )}
    </motion.aside>
  )
}
