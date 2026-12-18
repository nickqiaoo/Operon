import { useBackHandler } from "@/hooks/useAndroidBackButton"
import { useEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { useIntl } from "react-intl"
import { AnimatePresence, animate, motion, useMotionValue, type MotionValue } from "motion/react"
import { cn } from "@/lib/utils"
import { useNativeShellOverlay } from "@/hooks/useNativeShellOverlay"

interface MobileSheetProps {
  open: boolean
  onClose: () => void
  title?: string
  /** The body renders its own Radix dialog title. */
  titleInBody?: boolean
  children: ReactNode
  expandable?: boolean
  sheetClassName?: string
  bodyClassName?: string
  contentRef?: Ref<HTMLDivElement>
  /** False when the content's own header carries the close button. */
  showClose?: boolean
}

/**
 * Slightly under-damped (ratio ≈ 0.77), so a release carries a little past
 * its target and settles: the give a UIKit sheet has. Every animation here
 * starts from the finger's release velocity, which is most of why it feels
 * attached to the finger rather than played back.
 */
const SPRING = { type: "spring", stiffness: 380, damping: 30, mass: 1 } as const
/** How far past its rest the sheet stretches, at most, when pulled up. */
const STRETCH = 72
/** The expandable sheet's two heights, as shares of the screen. */
const COLLAPSED_SHARE = 0.58
const EXPANDED_SHARE = 0.88

/** UIKit's rubber band: gives a lot at first, then less and less, never past `STRETCH`. */
function rubberBand(distance: number): number {
  return (1 - 1 / ((distance * 0.55) / STRETCH + 1)) * STRETCH
}

/** The nearest vertically scrollable box between `target` and `root`, if any. */
function scrollerOf(target: Element | null, root: HTMLElement): HTMLElement | null {
  for (let el = target; el && root.contains(el); el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    if (el.scrollHeight > el.clientHeight + 1) {
      const overflow = getComputedStyle(el).overflowY
      if (overflow === "auto" || overflow === "scroll") return el
    }
    if (el === root) break
  }
  return null
}

/** Where a touch must not move the sheet: it has its own drag. */
const OWN_GESTURE = 'textarea, [contenteditable="true"], [role="slider"], [data-sheet-no-drag]'

/** Radix owns modal focus, dismissal and scroll locking; this owns the gesture and the motion. */
export function MobileSheet(props: MobileSheetProps) {
  const { open, onClose } = props
  // The iOS tab bar is a native view above the web page; it must step aside
  // for the sheet or it would float over it.
  useNativeShellOverlay(open)
  useBackHandler(open, onClose)
  // A flick that closes the sheet hands its speed to the exit animation.
  const [exitVelocity, setExitVelocity] = useState(0)

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <DialogPrimitive.Portal forceMount>
    <AnimatePresence custom={exitVelocity} onExitComplete={() => setExitVelocity(0)}>
      {open && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end overflow-hidden">
          <DialogPrimitive.Overlay forceMount asChild>
          <motion.div
            className="absolute inset-0 bg-scrim backdrop-blur-[1px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          />
          </DialogPrimitive.Overlay>
          <SheetPanel
            {...props}
            onFling={(velocity) => {
              setExitVelocity(velocity)
              onClose()
            }}
          />
        </div>
      )}
    </AnimatePresence>
    </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** Mounted while open, so every opening starts from fresh motion values. */
function SheetPanel({
  onFling,
  title,
  titleInBody,
  children,
  expandable = false,
  sheetClassName,
  bodyClassName,
  contentRef,
  showClose = true,
}: Omit<MobileSheetProps, "open" | "onClose"> & { onFling: (velocity: number) => void }) {
  const intl = useIntl()
  const openerRef = useRef<HTMLElement | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)

  const [viewport, setViewport] = useState(() => window.innerHeight)
  useEffect(() => {
    const onResize = () => setViewport(window.innerHeight)
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])
  const collapsed = viewport * COLLAPSED_SHARE
  const extended = viewport * EXPANDED_SHARE

  const [expanded, setExpanded] = useState(false)
  // Starts below the screen and rises in on mount, from the same value a drag moves.
  const y = useMotionValue(viewport)
  const height = useMotionValue(collapsed)
  useEffect(() => {
    void animate(y, 0, SPRING)
  }, [y])
  // Follow the screen (rotation, the browser's bars). Not on `expanded`: a
  // release animates that change itself.
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  useEffect(() => {
    height.set(expandedRef.current ? extended : collapsed)
  }, [collapsed, extended, height])

  useSheetGesture(sheetRef, {
    y,
    height: expandable ? height : null,
    collapsed,
    extended,
    expanded,
    onSettle: (next, velocity) => {
      if (next === "close") {
        onFling(velocity)
        return
      }
      if (expandable) {
        setExpanded(next === "expanded")
        void animate(height, next === "expanded" ? extended : collapsed, { ...SPRING, velocity: -velocity })
      }
      void animate(y, 0, { ...SPRING, velocity })
    },
  })

  return (
    <DialogPrimitive.Content forceMount asChild aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        const active = document.activeElement
        if (active instanceof HTMLElement && !sheetRef.current?.contains(active)) openerRef.current = active
        // Focusing the sheet keeps the mobile keyboard closed until the user chooses an input.
        if (window.matchMedia('(pointer: coarse)').matches && !sheetRef.current?.contains(active)) {
          event.preventDefault()
          sheetRef.current?.focus({ preventScroll: true })
        }
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true })
      }}>
    <motion.div
      ref={(node) => {
        sheetRef.current = node
        if (typeof contentRef === 'function') return contentRef(node)
        if (contentRef) contentRef.current = node
      }}
      data-slot="mobile-sheet-content"
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "relative box-border max-h-[80vh] w-full min-w-0 max-w-[100vw] self-center overflow-hidden rounded-t-2xl border-t border-border/50 bg-background outline-none",
        expandable && "flex max-h-none flex-col",
        sheetClassName
      )}
      style={{
        y,
        height: expandable ? height : undefined,
        // A sheet with an input in it (e.g. "New channel") opens the keyboard
        // right away; pad past it so the field stays visible. The keyboard
        // covers the home-indicator strip, so the insets don't stack.
        paddingBottom: "max(env(safe-area-inset-bottom), var(--keyboard-height))",
        // The bottom-sheet shadow, plus a solid block of the sheet's own colour
        // under it (spread past the sides, offset below the top corners): pulled
        // up past rest, or overshooting on a spring, the sheet leaves the
        // screen's bottom edge, and this is what shows there instead of the page.
        boxShadow: "0 -8px 30px -12px rgba(0,0,0,0.4), 0 92px 0 76px var(--color-background)",
      }}
      variants={{ exit: (velocity: number) => ({ y: viewport, transition: { ...SPRING, velocity } }) }}
      exit="exit"
    >
      {showClose && <DialogPrimitive.Close aria-label={intl.formatMessage({ id: "mobile.sheet.close", defaultMessage: "Close" })}
        className="absolute right-3 top-3 z-10 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring">
        <X className="size-4" />
      </DialogPrimitive.Close>}
      <div className="flex touch-none flex-col items-center pt-2.5">
        <div className="h-1 w-9 rounded-full bg-muted-foreground/25" />
        {title && (
          <div className="w-full px-5 pb-2 pt-3">
            <DialogPrimitive.Title className="text-base font-semibold text-foreground/90">{title}</DialogPrimitive.Title>
          </div>
        )}
      </div>
      {!title && !titleInBody && <DialogPrimitive.Title className="sr-only">Options</DialogPrimitive.Title>}
      <div
        data-slot="mobile-sheet-body"
        className={cn(
          "max-h-[70vh] min-w-0 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-3 [-webkit-overflow-scrolling:touch]",
          bodyClassName
        )}
      >
        {children}
      </div>
    </motion.div>
    </DialogPrimitive.Content>
  )
}

type Settle = "close" | "collapsed" | "expanded"

interface SheetGestureOptions {
  y: MotionValue<number>
  /** The expandable sheet's height; null when the sheet sizes to its content. */
  height: MotionValue<number> | null
  collapsed: number
  extended: number
  expanded: boolean
  /** Where a release goes, with the finger's speed (px/s, down positive). */
  onSettle: (next: Settle, velocity: number) => void
}

/**
 * The sheet's drag, as a UIKit sheet does it: a pull anywhere moves the sheet,
 * except where the content would scroll — down while scrolled, or up while
 * there is more below. Touch events rather than pointer events, because only
 * a non-passive `touchmove` can stop the page from scrolling once the sheet
 * has taken the gesture.
 */
function useSheetGesture(ref: RefObject<HTMLDivElement | null>, options: SheetGestureOptions) {
  const latest = useRef(options)
  latest.current = options

  useEffect(() => {
    const root = ref.current
    if (!root) return

    let gesture: {
      startX: number
      startY: number
      mode: "pending" | "sheet" | "native"
      scroller: HTMLElement | null
      baseY: number
      baseHeight: number
      samples: { t: number; y: number }[]
    } | null = null

    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      const target = event.target instanceof Element ? event.target : null
      if (event.touches.length !== 1 || !touch || target?.closest(OWN_GESTURE)) {
        gesture = null
        return
      }
      gesture = {
        startX: touch.clientX,
        startY: touch.clientY,
        mode: "pending",
        scroller: scrollerOf(target, root),
        baseY: 0,
        baseHeight: 0,
        samples: [],
      }
    }

    // Where the finger has taken the sheet, `dy` from where the sheet took over.
    const follow = (dy: number) => {
      if (!gesture) return
      const { y, height, collapsed, extended } = latest.current
      if (!height) {
        const next = gesture.baseY + dy
        y.set(next >= 0 ? next : -rubberBand(-next))
        return
      }
      // Up grows the sheet to its full height and stretches past it; down
      // shrinks it to its resting height and then slides it out.
      const wanted = gesture.baseHeight - dy
      if (wanted > extended) {
        height.set(extended)
        y.set(-rubberBand(wanted - extended))
      } else if (wanted >= collapsed) {
        height.set(wanted)
        y.set(0)
      } else {
        height.set(collapsed)
        y.set(collapsed - wanted)
      }
    }

    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!gesture || gesture.mode === "native" || !touch) return
      const dx = touch.clientX - gesture.startX
      const dy = touch.clientY - gesture.startY
      if (gesture.mode === "pending") {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return
        const { expanded, height } = latest.current
        const scroller = gesture.scroller
        const takesSheet =
          Math.abs(dy) > Math.abs(dx) &&
          (
            // Collapsed, a pull up opens the sheet before anything scrolls.
            (height != null && !expanded && dy < 0) ||
            !scroller ||
            (dy > 0 && scroller.scrollTop <= 0)
          )
        if (!takesSheet) {
          gesture.mode = "native"
          return
        }
        gesture.mode = "sheet"
        // Grab it where it is, mid-animation included.
        const { y } = latest.current
        y.stop()
        height?.stop()
        gesture.startY = touch.clientY
        gesture.baseY = y.get()
        gesture.baseHeight = height?.get() ?? 0
      }
      if (event.cancelable) event.preventDefault()
      follow(touch.clientY - gesture.startY)
      gesture.samples.push({ t: event.timeStamp, y: touch.clientY })
      while (gesture.samples.length > 2 && event.timeStamp - gesture.samples[0].t > 80) gesture.samples.shift()
    }

    const onEnd = (event: TouchEvent) => {
      if (!gesture || gesture.mode !== "sheet") {
        gesture = null
        return
      }
      const samples = gesture.samples
      const first = samples[0]
      const last = samples[samples.length - 1]
      // A finger held still before lifting has no speed, however fast it came.
      const stale = !last || event.timeStamp - last.t > 80
      const span = first && last ? last.t - first.t : 0
      const velocity = stale || span <= 0 ? 0 : ((last.y - first.y) / span) * 1000
      const offset = (last?.y ?? gesture.startY) - gesture.startY
      gesture = null

      const { y, height, expanded, onSettle } = latest.current
      const travelled = y.get()
      if (height && (offset < -50 || velocity < -500)) return onSettle("expanded", velocity)
      // Pulled past its resting height and let go far down or still moving: gone.
      if (travelled > 120 || (travelled > 0 && velocity > 600)) return onSettle("close", velocity)
      // From full height, a pull down (even a flick) stops at rest first.
      if (height && expanded && offset > 60) return onSettle("collapsed", velocity)
      onSettle(expanded ? "expanded" : "collapsed", velocity)
    }

    const onCancel = () => {
      if (gesture?.mode === "sheet") {
        const { expanded, onSettle } = latest.current
        onSettle(expanded ? "expanded" : "collapsed", 0)
      }
      gesture = null
    }

    root.addEventListener("touchstart", onStart, { passive: true })
    root.addEventListener("touchmove", onMove, { passive: false })
    root.addEventListener("touchend", onEnd)
    root.addEventListener("touchcancel", onCancel)
    return () => {
      root.removeEventListener("touchstart", onStart)
      root.removeEventListener("touchmove", onMove)
      root.removeEventListener("touchend", onEnd)
      root.removeEventListener("touchcancel", onCancel)
    }
  }, [ref])
}
