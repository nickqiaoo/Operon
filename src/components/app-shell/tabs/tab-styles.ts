import { cn } from '@/lib/utils'

/**
 * The look of a tab that stands for something open: the side panels' tabs, the
 * file browser's open files and the workbench's conversations. One size, type,
 * selected and hover state, so the rows read as one family.
 *
 * Selected is a plain fill, not a raised tab (ring + shadow): two rows can stack
 * right on top of each other, and raised tabs in both read as a pile of outlines.
 */
export function panelTabClass(isActive: boolean) {
  return cn(
    'group inline-flex h-7 max-w-44 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg pl-2.5 pr-1 text-[13px] transition-colors',
    isActive ? 'bg-row-selected text-foreground' : 'text-muted-foreground hover:bg-row-hover hover:text-foreground',
  )
}

/**
 * The title inside a {@link panelTabClass} tab. One that does not fit fades out at
 * its end instead of taking an ellipsis: text is cut at whole characters, so the
 * blank after an ellipsis, and with it the gap to the spinner, changed per title.
 */
export const PANEL_TAB_TITLE_CLASS = 'min-w-0 title-fade'

/**
 * The close button inside a {@link panelTabClass} tab. Its X has blank space
 * around it already, so it takes back most of the gap before it.
 */
export const PANEL_TAB_CLOSE_CLASS =
  '-ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground dark:hover:bg-white/10'

/**
 * The button that opens the tab, inside a {@link panelTabClass} made `relative`.
 * It covers the whole tab, so the close button beside it needs `relative z-10`.
 */
export const PANEL_TAB_BUTTON_CLASS =
  'flex min-w-0 flex-1 items-center gap-1.5 outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset'
