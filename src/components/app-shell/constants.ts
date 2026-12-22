import { isMacPlatform } from '@/lib/shortcuts/accelerator'

// Sizes match Codex defaults so the UX feels consistent.
export const RIGHT_PANEL_DEFAULT_WIDTH = 720
export const COORDINATOR_PANEL_DEFAULT_WIDTH = 340
export const BOT_PANEL_DEFAULT_WIDTH = 400
export const RIGHT_PANEL_MIN_WIDTH = 280
// Backstop for very wide displays only. On ordinary window sizes the binding
// limit is `parentWidth - CENTER_CONTENT_MIN_WIDTH` (see RightPanel), so this
// number does nothing until the window is wide enough that letting the panel
// eat everything but the center reserve would leave a 1600px+ diff view. At
// that point the center gets the surplus instead, landing near the `max-w-4xl`
// reading width we use elsewhere.
export const RIGHT_PANEL_MAX_WIDTH = 1440
export const CENTER_CONTENT_MIN_WIDTH = 360
// Below this drag size the panel auto-closes. Same threshold as Codex.
export const RIGHT_PANEL_AUTO_CLOSE_BELOW = 320

// The sidebar toggle is pinned at the window's top-left (AppSidebar.tsx): past
// the macOS traffic lights on desktop, at the corner on web. Back / Forward sit
// at the right end of the sidebar's titlebar cell, in line with the search
// button below them; with the sidebar collapsed they slide in beside the toggle,
// a New chat button joins them on their right, and titlebars beside them start
// their content past all four.
const SIDEBAR_TOGGLE_SIZE = 24
export const SIDEBAR_TOGGLE_LEFT = __APP_TARGET__ !== "web" && isMacPlatform() ? 80 : 12
const HISTORY_BUTTON_SIZE = 24
// Codex's spacing; the sidebar's filter / search buttons below use the same
// gap (ProjectSidebar), so the two pairs line up.
export const HISTORY_BUTTON_GAP = 12
export const HISTORY_BUTTONS_WIDTH = 2 * HISTORY_BUTTON_SIZE + HISTORY_BUTTON_GAP
/** From the sidebar's right edge, as the search button's row (`pr-3`). */
export const HISTORY_BUTTONS_RIGHT_INSET = 12
/** Where Back / Forward start at the least: just past the toggle. */
export const HISTORY_BUTTONS_MIN_LEFT = SIDEBAR_TOGGLE_LEFT + SIDEBAR_TOGGLE_SIZE + 8
const NEW_CHAT_BUTTON_SIZE = 24
/** Collapsed-sidebar New chat sits past Back / Forward, matching the toggle's gap. */
export const NEW_CHAT_BUTTON_LEFT = HISTORY_BUTTONS_MIN_LEFT + HISTORY_BUTTONS_WIDTH + 8
// Titlebar rows beside the sidebar start their content this far from the
// window's left edge at the least.
export const TITLEBAR_TOGGLE_CLEARANCE = NEW_CHAT_BUTTON_LEFT + NEW_CHAT_BUTTON_SIZE + 12

// One column (actions on top, the project tree below) that collapses away
// entirely.
export const LEFT_SIDEBAR_DEFAULT_WIDTH = 260
export const LEFT_SIDEBAR_MIN_WIDTH = 232
export const LEFT_SIDEBAR_MAX_WIDTH = 480
// Below this drag size the sidebar auto-collapses (matches the right panel).
export const LEFT_SIDEBAR_AUTO_CLOSE_BELOW = 160
// Keep a readable center when the project sidebar is the only side panel left.
export const LEFT_SIDEBAR_CENTER_RESERVE = 420

export const SIDE_FILE_TREE_DEFAULT_WIDTH = 260
export const SIDE_FILE_TREE_MIN_WIDTH = 180
export const SIDE_FILE_TREE_MAX_WIDTH = 420

export const clampSideFileTreeWidth = (value: number) =>
  Math.max(
    SIDE_FILE_TREE_MIN_WIDTH,
    Math.min(SIDE_FILE_TREE_MAX_WIDTH, value)
  )

export const BOTTOM_PANEL_DEFAULT_HEIGHT = 280
export const BOTTOM_PANEL_MIN_HEIGHT = 120
export const BOTTOM_PANEL_MAX_HEIGHT = 720
export const BOTTOM_PANEL_AUTO_CLOSE_BELOW = 160

export const PANEL_ANIMATION_DURATION = 0.22

export const STORAGE_KEY = "operon-app-shell"
