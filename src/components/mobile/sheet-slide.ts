import { spring, type MotionValue } from 'motion/react'

/**
 * Slightly under-damped (ratio ≈ 0.77), so a release carries a little past
 * its target and settles: the give a UIKit sheet has. Every animation here
 * starts from the finger's release velocity, which is most of why it feels
 * attached to the finger rather than played back.
 */
export const SHEET_SPRING = { type: 'spring', stiffness: 380, damping: 30, mass: 1 } as const

/** Tells the slide apart from anything else animating the element. */
const SLIDE_ID = 'mobile-sheet-slide'
/** Fine enough to give a 120Hz screen a position of its own on every frame. */
const SAMPLE_MS = 8

type SlideMotion = { velocity: number } | { duration: number; easing: string }

function springPositions(from: number, to: number, velocity: number): number[] {
  const curve = spring({ ...SHEET_SPRING, keyframes: [from, to], velocity })
  const positions = [from]
  for (let t = SAMPLE_MS; ; t += SAMPLE_MS) {
    const { value, done } = curve.next(t)
    positions.push(value)
    if (done) return positions
  }
}

/**
 * Slides the sheet to `to` as a browser animation, which keeps moving while the
 * main thread is busy (a reply streaming in underneath). `y` holds where a
 * finger puts the sheet; it takes the final value at once and the animation
 * covers it until it ends.
 *
 * The spring goes in as positions rather than a `linear()` easing: WebKit won't
 * hand an animation with one of those to Core Animation.
 */
export function slideSheet(
  sheet: HTMLElement,
  y: MotionValue<number>,
  to: number,
  motion: SlideMotion,
  onDone?: () => void,
) {
  holdSheet(sheet, y)
  const from = y.get()
  y.jump(to)
  // jsdom has no Web Animations.
  if (!sheet.animate) return onDone?.()
  const positions = 'velocity' in motion ? springPositions(from, to, motion.velocity) : [from, to]
  const timing = 'velocity' in motion ? { duration: (positions.length - 1) * SAMPLE_MS } : motion
  const slide = sheet.animate(
    positions.map((position) => ({ transform: `translateY(${position}px)` })),
    { id: SLIDE_ID, ...timing },
  )
  slide.onfinish = () => onDone?.()
}

/** Stops a running slide where the sheet is on screen, and puts that in `y`. Its `onDone` is not called. */
export function holdSheet(sheet: HTMLElement, y: MotionValue<number>) {
  const slide = sheet.getAnimations?.().find((animation) => animation.id === SLIDE_ID)
  if (!slide) return
  y.jump(new DOMMatrixReadOnly(getComputedStyle(sheet).transform).m42)
  slide.cancel()
}
