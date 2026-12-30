import { useLayoutEffect, useRef, useState } from 'react'
import {
  cubicBezier,
  motionValue,
  useMotionValue,
  useMotionValueEvent,
  useTransform,
  type MotionValue,
} from 'motion/react'
import { PANEL_ANIMATION_DURATION } from './constants'

interface PanelAnimationOptions {
  /** Target size in px when fully open (width for right panel, height for bottom). */
  size: number
  /** Whether the panel should currently be open. */
  isVisible: boolean
  /** Restore the destination layout immediately when navigating between panel owners. */
  ownerKey?: string
}

interface PanelAnimationResult {
  /**
   * Whether the panel DOM should be rendered. True while open OR while closing
   * animation is in flight (so we can animate to 0 before unmounting).
   */
  isMounted: boolean
  /**
   * Whether the panel has ever been open. Panels render from first open on and
   * stay mounted while closed — unmounting threw away their content (file
   * tree, loaded preview, rendered markdown, terminals…), so every reopen
   * re-fetched and re-rendered it.
   */
  hasOpened: boolean
  /**
   * Fully closed (close animation finished) — what used to mean "unmounted".
   * Bind to `inert` / `invisible` on the panel root, and treat tabs as inactive.
   */
  collapsed: boolean
  /** 0..1 opacity tied to progress; bind to style.opacity. */
  opacity: MotionValue<number>
  /** 0..size px; bind to style.width or style.height. */
  animatedSize: MotionValue<number>
  /** Raw 0..1 progress value. Subscribe via useMotionValueEvent to trigger layout work. */
  progress: MotionValue<number>
}

const panelEase = cubicBezier(0.22, 1, 0.36, 1)
// The leading edge is already visible when changing layouts. Ease in too,
// otherwise the first painted step jumps by a third of the width difference.
const resizeEase = cubicBezier(0.32, 0, 0.22, 1)
/** Longest step one frame may take: a 60Hz frame plus slack, so normal frames keep real time. */
const MAX_FRAME_STEP_MS = 20

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

/**
 * Drives the open/close animation of a panel.
 *
 * Mirrors Codex's `Ie()` hook: a single MotionValue (`progress`) drives both
 * opacity and animated size. Component stays mounted until progress returns
 * to 0 so the closing animation completes before unmount.
 */
export function usePanelAnimation({ size, isVisible, ownerKey }: PanelAnimationOptions): PanelAnimationResult {
  const progress = useMotionValue(isVisible ? 1 : 0)
  const animatedSize = useTransform(progress, (p) => clamp01(p) * size)

  const [isMounted, setIsMounted] = useState(() => isVisible || progress.get() > 0)
  const previousOwner = useRef(ownerKey)
  useLayoutEffect(() => {
    const to = isVisible ? 1 : 0
    if (previousOwner.current !== ownerKey) {
      previousOwner.current = ownerKey
      progress.set(to)
      // Navigation can interrupt an opening before its first frame.
      setIsMounted(isVisible)
      return
    }
    return tweenPanelValue(progress, to)
  }, [isVisible, ownerKey, progress])

  // Opening mounts right away, in the render that opened it. Left to the
  // progress listener below, it re-rendered on the first frame of the slide:
  // a long task, and one that committed this panel's new size a frame ahead of
  // everything moving with it (the right panel taking up the left sidebar's room).
  if (isVisible && !isMounted) setIsMounted(true)

  useMotionValueEvent(progress, 'change', (value) => {
    const nextMounted = isVisible || value > 0
    setIsMounted((prev) => (prev === nextMounted ? prev : nextMounted))
  })

  const [hasOpened, setHasOpened] = useState(isVisible)
  if (isVisible && !hasOpened) setHasOpened(true)

  return {
    isMounted,
    hasOpened,
    collapsed: !isVisible && !isMounted,
    opacity: progress,
    animatedSize,
    progress,
  }
}

// The panel and its portalled content live in different React subtrees.
export const rightPanelResizing = motionValue(false)

function tweenPanelValue(value: MotionValue<number>, to: number, resizing?: MotionValue<boolean>) {
  const from = value.get()
  if (from === to) return
  // Our own frame loop instead of motion's `animate`, which is time-based: a
  // toggle that also mounts a page (Board: ~100ms of render, then a ~30ms
  // frame) dropped every frame of the 220ms tween, so it painted the start
  // and then ~70% of the way in one step — the Board "lurched" left as the
  // panel made way. Each frame here advances at most one frame's worth of
  // time, so a blocked main thread stretches the animation instead of
  // skipping it.
  const ease = resizing ? resizeEase : panelEase
  resizing?.set(true)
  let elapsed = 0
  let last: number | null = null
  let frame = requestAnimationFrame(function step(now) {
    if (last != null) elapsed += Math.min(now - last, MAX_FRAME_STEP_MS)
    last = now
    const t = Math.min(1, elapsed / (PANEL_ANIMATION_DURATION * 1000))
    value.set(from + (to - from) * ease(t))
    if (t < 1) frame = requestAnimationFrame(step)
    else resizing?.set(false)
  })
  return () => {
    cancelAnimationFrame(frame)
    resizing?.set(false)
  }
}

/** Animate changes between tab layouts. Drags and workspace navigation stay immediate. */
export function usePanelTargetWidth(width: number, layout: string, ownerKey?: string) {
  const target = useMotionValue(width)
  const previous = useRef({ layout, ownerKey })
  useLayoutEffect(() => {
    const from = previous.current
    previous.current = { layout, ownerKey }
    if (
      ownerKey &&
      ownerKey === from.ownerKey &&
      layout !== from.layout &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return tweenPanelValue(target, width, rightPanelResizing)
    }
    target.set(width)
  }, [width, layout, ownerKey, target])
  return target
}
