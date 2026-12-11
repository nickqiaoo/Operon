import { motionValue } from "motion/react"

/**
 * The left sidebar's width as it slides, and its width when open. Written by
 * AppSidebar. RightPanel reads both: as the sidebar gives up room the right
 * panel takes it (and hands it back as the sidebar returns), so the chat
 * column between them keeps the width the user gave it.
 */
export const leftSidebarAnimatedWidth = motionValue(0)
export const leftSidebarOpenWidth = motionValue(0)

/** Room the sidebar has given up right now: 0 when open, its full width when closed. */
export function leftSidebarGivenWidth(openWidth: number, animatedWidth: number): number {
  return Math.max(0, openWidth - animatedWidth)
}
