import type { SVGProps } from "react"
import { cn } from "@/lib/utils"

/**
 * Session panel entry: a gauge redrawn from lucide's `Gauge` to match the
 * panel toggles beside it (`PanelBottom` / `PanelRight` / `Maximize2`).
 *
 * Stock `Gauge` is a shallow dome (r=10, ends 5 below center), only 16.9
 * units of ink tall against the neighbours' 19.9, so at 14px it reads a size
 * smaller, and shifting it down to center it left its top edge visibly lower
 * than theirs. Here the arc keeps r=10 but its center moves to y=13 and its
 * ends drop to y=20 (7 below center): the top edge lands on y=2 like the
 * boxes, the ink spans 2..21, and the total ink is a touch above the
 * `Activity` icon it replaces. Android ships the same paths as `ic_gauge.xml`.
 */
export function SessionPanelIcon({ className, strokeWidth = 2, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("size-6", className)}
      aria-hidden="true"
      {...props}
    >
      <path d="m12 13 4-4" />
      <path d="M4.86 20a10 10 0 1 1 14.28 0" />
    </svg>
  )
}
