import { useLayoutEffect, useState, type RefObject } from "react"

/**
 * Whether the element is at least `width` px wide, padding included. Renders only
 * when the answer changes. A hidden element (a background tab) has no width and
 * keeps its last answer.
 */
export function useAtLeastWidth(ref: RefObject<HTMLElement | null>, width: number, enabled = true): boolean {
  const [fits, setFits] = useState(true)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || !enabled) return
    const measure = () => {
      if (element.offsetWidth > 0) setFits(element.offsetWidth >= width)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, width, enabled])
  return fits
}
