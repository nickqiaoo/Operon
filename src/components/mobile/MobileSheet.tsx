import { useBackHandler } from '@/hooks/useAndroidBackButton'
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useEffectEvent,
  useImperativeHandle,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ChevronLeft, X } from 'lucide-react'
import { useIntl, FormattedMessage } from 'react-intl'
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  usePresence,
  type MotionValue,
  useTransform,
} from 'motion/react'
import { cn } from '@/lib/utils'
import { useNativeShellOverlay } from '@/hooks/useNativeShellOverlay'
import { NativeFeaturesContext } from './useMobileTabs'
import { useLatest } from '@/hooks/useLatest'
import { holdSheet, SHEET_SPRING, slideSheet } from './sheet-slide'

interface MobileSheetProps {
  open: boolean
  onClose: () => void
  /** A nested screen can handle system Back before the sheet closes. */
  onBack?: () => void
  title?: string
  titleAction?: ReactNode
  /** The body renders its own Radix dialog title. */
  titleInBody?: boolean
  children: ReactNode
  expandable?: boolean
  sheetClassName?: string
  bodyClassName?: string
  contentRef?: Ref<HTMLDivElement>
  /** False when the content's own header carries the close button. */
  showClose?: boolean
  testId?: string
}

/** How far past its rest the sheet stretches, at most, when pulled up. */
const STRETCH = 72
/** The installed shell's sheet, opened or closed without a flick. */
const FLOATING_IN = { duration: 280, easing: 'cubic-bezier(0.23, 0.72, 0.22, 1)' }
const FLOATING_OUT = { duration: 230, easing: 'cubic-bezier(0.4, 0, 0.6, 1)' }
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
      if (overflow === 'auto' || overflow === 'scroll') return el
    }
    if (el === root) break
  }
  return null
}

/** Where a touch must not move the sheet: it has its own drag. */
const OWN_GESTURE = 'textarea, [contenteditable="true"], [role="slider"], [data-sheet-no-drag]'

const openSheets = new Set<() => void>()

/** Puts every open sheet away: a link inside one may lead to a page, which opens underneath. */
export function closeMobileSheets(): void {
  for (const close of [...openSheets]) close()
}

/** Radix owns modal focus, dismissal and scroll locking; this owns the gesture and the motion. */
export function MobileSheet(props: MobileSheetProps) {
  const { open, onClose } = props
  const closeFromOutside = useEffectEvent(onClose)
  useEffect(() => {
    if (!open) return
    const close = () => closeFromOutside()
    openSheets.add(close)
    return () => {
      openSheets.delete(close)
    }
  }, [open])
  const { insetSheets } = useContext(NativeFeaturesContext)
  useBackHandler(open, props.onBack ?? onClose)

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogPrimitive.Portal forceMount>
        <AnimatePresence>
          {open && (
            <div className="fixed inset-0 z-50 flex flex-col justify-end overflow-hidden">
              <DialogPrimitive.Overlay forceMount asChild>
                <motion.div
                  // design-ok C1: a floating sheet dims the page less, as on iOS
                  className={cn('absolute inset-0', insetSheets ? 'bg-black/20' : 'bg-scrim backdrop-blur-[1px]')}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                />
              </DialogPrimitive.Overlay>
              <SheetPanel {...props} />
            </div>
          )}
        </AnimatePresence>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** Mounted while open, so every opening starts from fresh motion values. */
function SheetPanel({
  onClose,
  onBack,
  title,
  titleAction,
  titleInBody,
  children,
  expandable = false,
  sheetClassName,
  bodyClassName,
  contentRef,
  showClose = true,
  testId,
}: Omit<MobileSheetProps, 'open'>) {
  const intl = useIntl()
  // Diff, preview and other live web content share the installed shell's
  // presentation. Keep native controls out of the way until the sheet exits.
  const { insetSheets: floating } = useContext(NativeFeaturesContext)
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  useNativeShellOverlay(true)
  const openerRef = useRef<HTMLElement | null>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(contentRef, () => sheetRef.current, [])

  const [viewport, setViewport] = useState(() => window.innerHeight)
  useEffect(() => {
    const onResize = () => setViewport(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const collapsed = viewport * COLLAPSED_SHARE
  const extended = viewport * EXPANDED_SHARE

  const [expanded, setExpanded] = useState(false)
  // Starts below the screen and rises in on mount, from the same value a drag moves.
  const y = useMotionValue(viewport)
  const height = useMotionValue(collapsed)
  // A short inspector should hug its contents. At the large detent keep
  // clear of the native navigation buttons, which sit above the web view.
  const floatingLimit = useTransform(height, (px) => `min(${px}px, 100dvh - env(safe-area-inset-top) - 4.5rem)`)
  // Closed, it stays on the page until it has slid out.
  const [isPresent, safeToRemove] = usePresence()
  // A flick that closes the sheet hands its speed to the way out.
  const flick = useRef(0)
  const rise = useEffectEvent((sheet: HTMLElement) => {
    flick.current = 0
    // A compact sheet should travel its own height and bottom margin.
    // Moving it a screenful makes most of the transition happen offscreen.
    if (floating) y.jump(Math.min(y.get(), sheet.offsetHeight + 8))
    if (reduceMotion) y.jump(0)
    else slideSheet(sheet, y, 0, floating ? FLOATING_IN : { velocity: 0 })
  })
  const leave = useEffectEvent((sheet: HTMLElement) => {
    const away = floating ? Math.max(y.get(), sheet.offsetHeight + 8) : viewport
    const velocity = flick.current
    const out = reduceMotion ? { duration: 0, easing: 'linear' } : floating && !velocity ? FLOATING_OUT : { velocity }
    slideSheet(sheet, y, away, out, () => safeToRemove?.())
  })
  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    // Reopened on its way out, it turns back from where it is.
    holdSheet(sheet, y)
    if (isPresent) rise(sheet)
    else leave(sheet)
  }, [isPresent, y])
  // Follow the screen (rotation, the browser's bars). Not on `expanded`: a
  // release animates that change itself.
  const follow = useEffectEvent(() => height.set(expanded ? extended : collapsed))
  useEffect(() => {
    follow()
  }, [collapsed, extended])

  useSheetGesture(sheetRef, isPresent, {
    y,
    height: expandable ? height : null,
    collapsed,
    extended,
    expanded,
    onSettle: (next, velocity) => {
      if (next === 'close') {
        flick.current = velocity
        onClose()
        return
      }
      if (expandable) {
        setExpanded(next === 'expanded')
        void animate(height, next === 'expanded' ? extended : collapsed, { ...SHEET_SPRING, velocity: -velocity })
      }
      if (sheetRef.current) slideSheet(sheetRef.current, y, 0, { velocity })
    },
  })

  return (
    <DialogPrimitive.Content
      forceMount
      asChild
      aria-describedby={undefined}
      onEscapeKeyDown={
        onBack
          ? (event) => {
              event.preventDefault()
              onBack()
            }
          : undefined
      }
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
      }}
    >
      <motion.div
        ref={sheetRef}
        data-slot="mobile-sheet-content"
        data-testid={testId}
        onClick={(event) => event.stopPropagation()}
        className={cn(
          'relative box-border max-h-[80vh] w-full min-w-0 max-w-[100vw] self-center overflow-hidden rounded-t-xl border-t border-border/50 bg-background outline-none',
          expandable && 'flex max-h-none flex-col',
          floating &&
            // design-ok C4: concentric with the screen's own corners
            'mb-2 flex w-[calc(100%-1rem)] max-w-[540px] flex-col rounded-t-[36px] rounded-b-[46px] border-0 [--sheet-bottom:max(1rem,env(safe-area-inset-bottom)-8px)]',
          sheetClassName,
        )}
        style={{
          y,
          height: expandable && !floating ? height : undefined,
          maxHeight: expandable && floating ? floatingLimit : undefined,
          // Only the keyboard occludes a floating sheet. The home indicator's
          // clearance belongs at the end of the list, inside its scroll range.
          paddingBottom: floating
            ? 'var(--keyboard-height, 0px)'
            : 'max(env(safe-area-inset-bottom), var(--keyboard-height))',
          // The bottom-sheet shadow, plus a solid block of the sheet's own colour
          // under it (spread past the sides, offset below the top corners): pulled
          // up past rest, or overshooting on a spring, the sheet leaves the
          // screen's bottom edge, and this is what shows there instead of the page.
          boxShadow: floating
            ? '0 8px 32px rgba(0,0,0,0.14)'
            : '0 -8px 30px -12px rgba(0,0,0,0.4), 0 92px 0 76px var(--color-background)',
        }}
      >
        {showClose && (
          <DialogPrimitive.Close
            aria-label={intl.formatMessage({ id: 'mobile.sheet.close', defaultMessage: 'Close' })}
            className={cn(
              'absolute right-1 top-1 z-10 flex size-11 items-center justify-center rounded-full text-muted-foreground active:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring',
              (floating || titleAction) && 'right-2.5 top-3.5 text-foreground/70',
            )}
          >
            <X className={floating ? 'size-[18px]' : 'size-4'} />
          </DialogPrimitive.Close>
        )}
        <div className={cn('flex shrink-0 touch-none flex-col items-center pt-2.5', floating && 'pt-1.5')}>
          <div className={cn('h-1 w-9 rounded-full bg-muted-foreground/25', floating && 'w-14 bg-foreground/20')} />
          {title && (
            <div
              className={cn(
                'w-full px-5 pb-2 pt-3',
                showClose && 'pr-14',
                (floating || titleAction || onBack) && 'flex h-[52px] shrink-0 items-center py-0 pr-14',
              )}
            >
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  aria-label={intl.formatMessage({ id: 'common.back', defaultMessage: 'Back' })}
                  className="-ml-3 grid size-11 shrink-0 place-items-center rounded-full active:bg-row-hover"
                >
                  <ChevronLeft className="size-5" />
                </button>
              )}
              <DialogPrimitive.Title
                className={cn(
                  'min-w-0 flex-1 truncate text-base font-semibold text-foreground/90',
                  floating && 'text-xl text-foreground',
                )}
              >
                {title}
              </DialogPrimitive.Title>
              {titleAction}
            </div>
          )}
        </div>
        {!title && !titleInBody && (
          <DialogPrimitive.Title className="sr-only">
            <FormattedMessage id="common.options" defaultMessage="Options" />
          </DialogPrimitive.Title>
        )}
        <div
          data-slot="mobile-sheet-body"
          className={cn(
            'max-h-[70vh] min-w-0 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-3 [-webkit-overflow-scrolling:touch]',
            floating && 'min-h-0 px-4 pb-[var(--sheet-bottom)]',
            bodyClassName,
          )}
        >
          {children}
        </div>
      </motion.div>
    </DialogPrimitive.Content>
  )
}

type Settle = 'close' | 'collapsed' | 'expanded'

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
function useSheetGesture(ref: RefObject<HTMLDivElement | null>, enabled: boolean, options: SheetGestureOptions) {
  const latestRef = useLatest(options)

  useEffect(() => {
    const root = ref.current
    // On its way out the sheet no longer answers: a grab would leave it there, closed but on screen.
    if (!root || !enabled) return

    let gesture: {
      startX: number
      startY: number
      mode: 'pending' | 'sheet' | 'native'
      scroller: HTMLElement | null
      height: MotionValue<number> | null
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
      const { height, collapsed } = latestRef.current
      gesture = {
        startX: touch.clientX,
        startY: touch.clientY,
        mode: 'pending',
        scroller: scrollerOf(target, root),
        // When all rows fit below the first detent, an upward pull should
        // stretch and return. There is no taller state to collapse on the
        // next downward swipe.
        height: height && root.offsetHeight >= collapsed - 1 ? height : null,
        baseY: 0,
        baseHeight: 0,
        samples: [],
      }
    }

    // Where the finger has taken the sheet, `dy` from where the sheet took over.
    const follow = (dy: number) => {
      if (!gesture) return
      const { y, collapsed, extended } = latestRef.current
      const { height } = gesture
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
      if (!gesture || gesture.mode === 'native' || !touch) return
      const dx = touch.clientX - gesture.startX
      const dy = touch.clientY - gesture.startY
      if (gesture.mode === 'pending') {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return
        const { expanded } = latestRef.current
        const { scroller, height } = gesture
        const takesSheet =
          Math.abs(dy) > Math.abs(dx) &&
          // Collapsed, a pull up opens the sheet before anything scrolls.
          ((height != null && !expanded && dy < 0) || !scroller || (dy > 0 && scroller.scrollTop <= 0))
        if (!takesSheet) {
          gesture.mode = 'native'
          return
        }
        gesture.mode = 'sheet'
        // Grab it where it is, mid-animation included.
        const { y } = latestRef.current
        holdSheet(root, y)
        height?.stop()
        gesture.startY = touch.clientY
        gesture.baseY = y.get()
        // A fitted list can end between detents. Start dragging at its
        // visible edge, even when the upper limit is taller than the list.
        gesture.baseHeight = height ? Math.min(height.get(), root.offsetHeight) : 0
      }
      if (event.cancelable) event.preventDefault()
      follow(touch.clientY - gesture.startY)
      gesture.samples.push({ t: event.timeStamp, y: touch.clientY })
      while (gesture.samples.length > 2 && event.timeStamp - gesture.samples[0].t > 80) gesture.samples.shift()
    }

    const onEnd = (event: TouchEvent) => {
      if (!gesture || gesture.mode !== 'sheet') {
        gesture = null
        return
      }
      const { samples, height } = gesture
      const first = samples[0]
      const last = samples[samples.length - 1]
      // A finger held still before lifting has no speed, however fast it came.
      const stale = !last || event.timeStamp - last.t > 80
      const span = first && last ? last.t - first.t : 0
      const velocity = stale || span <= 0 ? 0 : ((last.y - first.y) / span) * 1000
      const offset = (last?.y ?? gesture.startY) - gesture.startY
      gesture = null

      const { y, expanded, onSettle } = latestRef.current
      const travelled = y.get()
      if (height && (offset < -50 || velocity < -500)) return onSettle('expanded', velocity)
      // Pulled past its resting height and let go far down or still moving: gone.
      if (travelled > 120 || (travelled > 0 && velocity > 600)) return onSettle('close', velocity)
      // From full height, a pull down (even a flick) stops at rest first.
      if (height && expanded && offset > 60) return onSettle('collapsed', velocity)
      onSettle(height && expanded ? 'expanded' : 'collapsed', velocity)
    }

    const onCancel = () => {
      if (gesture?.mode === 'sheet') {
        const { expanded, onSettle } = latestRef.current
        onSettle(expanded ? 'expanded' : 'collapsed', 0)
      }
      gesture = null
    }

    root.addEventListener('touchstart', onStart, { passive: true })
    root.addEventListener('touchmove', onMove, { passive: false })
    root.addEventListener('touchend', onEnd)
    root.addEventListener('touchcancel', onCancel)
    return () => {
      root.removeEventListener('touchstart', onStart)
      root.removeEventListener('touchmove', onMove)
      root.removeEventListener('touchend', onEnd)
      root.removeEventListener('touchcancel', onCancel)
    }
  }, [latestRef, ref, enabled])
}
