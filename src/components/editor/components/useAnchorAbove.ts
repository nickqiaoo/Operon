import { useEffectEvent, useLayoutEffect, useState, type RefObject } from 'react'

/** Where a popup above `anchorRef` goes, in `position: fixed` coordinates. */
interface AnchorAbove {
  left: number
  bottom: number
  /** The anchor takes up space: it is not in a hidden tab. */
  shown: boolean
}

/** Gap between the popup and what it belongs to. */
const GAP = 4

const samePlace = (a: AnchorAbove | null, b: AnchorAbove | null) =>
  a?.left === b?.left && a?.bottom === b?.bottom && a?.shown === b?.shown

/**
 * Lines a popup up with the left edge of `anchorRef`, just over its top. Null until
 * measured, which is before anything is painted, and while closed. Measured again on
 * every render of the popup, since the composer grows as the user types.
 */
export function useAnchorAbove(anchorRef: RefObject<HTMLElement | null>, isOpen: boolean): AnchorAbove | null {
  const [position, setPosition] = useState<AnchorAbove | null>(null)
  const measure = useEffectEvent(() => {
    const rect = isOpen ? anchorRef.current?.getBoundingClientRect() : undefined
    const next = rect
      ? { left: rect.left, bottom: window.innerHeight - rect.top + GAP, shown: rect.width > 0 || rect.height > 0 }
      : null
    setPosition((now) => (samePlace(now, next) ? now : next))
  })
  useLayoutEffect(() => {
    measure()
  })
  return isOpen ? position : null
}
