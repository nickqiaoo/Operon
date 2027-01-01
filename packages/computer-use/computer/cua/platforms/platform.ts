/**
 * What differs between the cua-driver of one operating system and the next.
 *
 * `CuaDriverBackend` decides what to do: which window or element, whether the
 * user goes first, what the model reads. A platform decides how that reaches the
 * window. One file each, so that a workaround for one driver is not in the way of
 * the others.
 */
import { SkyComputerUseError } from '../../wire.ts'
import type { CuaToolResult } from '../daemon.ts'

export type ToolArgs = Record<string, unknown>

/** Sends one call to the driver. */
export type CallDriver = (name: string, args: ToolArgs) => Promise<CuaToolResult>

export const bringToFront = (
  call: CallDriver,
  window: { pid?: unknown; window_id?: unknown },
): Promise<CuaToolResult> => call('bring_to_front', { pid: window.pid, window_id: window.window_id })

export interface CuaPlatform {
  /** Names the keys: see `keys.ts`. */
  readonly name: NodeJS.Platform
  /** Added to a read that takes a screenshot. */
  readonly screenshotArgs: ToolArgs
  /** An app as Operon names it. Not every driver has an id for each. */
  identify(app: CuaApp): CuaApp
  /** Which of one app's windows an action should address. */
  pickWindow(windows: CuaWindow[]): CuaWindow | undefined
  /**
   * Deliver an action that changes the UI, if possible without disturbing the
   * window the user is in, and otherwise giving it back.
   */
  deliver(call: CallDriver, action: string, args: ToolArgs): Promise<CuaToolResult>
  /** The click that does an action an element lists, or why there is none. */
  elementAction(action: string): { click: ToolArgs } | { refusal: string }
}

export interface CuaApp {
  bundle_id?: string
  name?: string
  launch_path?: string
  active?: boolean
  last_used?: string
  kind?: string
  /** False for an installed-but-not-running app, whose `pid` is then 0. */
  running?: boolean
  pid?: number
}

export interface CuaWindow {
  app_name?: string
  pid: number
  window_id: number
  title?: string
  is_on_screen?: boolean
  layer?: number
  z_index?: number | null
  kind?: string
  bounds?: { x: number; y: number; width: number; height: number }
}

/** Ordinary windows, and the modal panels (alerts, open and save dialogs) an app
 *  puts above them. Menus, tooltips and palettes are on other layers. */
const WINDOW_LAYERS = new Set([0, 8])

/** The window an action should address: frontmost of the ordinary, on-screen
 *  ones, falling back to any window when none is on screen. `z_index` grows
 *  toward the front, and is null when the driver cannot tell the stacking. The
 *  indicator macOS attaches to an app being captured is never a target. */
export function pickWindow(windows: CuaWindow[]): CuaWindow | undefined {
  const own = windows.filter((w) => w.kind !== 'window_sharing_indicator')
  const onScreen = own.filter((w) => w.is_on_screen && WINDOW_LAYERS.has(w.layer ?? 0))
  const pool = onScreen.length > 0 ? onScreen : own
  return [...pool].sort((a, b) => (b.z_index ?? -1) - (a.z_index ?? -1))[0]
}

export async function listWindows(call: CallDriver): Promise<CuaWindow[]> {
  const { structuredContent } = await call('list_windows', {})
  return (structuredContent?.windows ?? []) as CuaWindow[]
}

/** Loose Windows executables and Linux processes without a desktop entry have no
 *  installed identity. Allow session approval by PID only. */
export function identifyByProcess(app: CuaApp): CuaApp {
  return !app.bundle_id && app.pid ? { ...app, bundle_id: `process:${app.pid}:${app.name ?? ''}` } : app
}

/** The driver activates the window, acts, and puts the user's window back. */
export const inFront = (args: ToolArgs): ToolArgs => ({ ...args, delivery_mode: 'foreground' })

/**
 * Act from behind, and where the driver refuses that, `otherwise`.
 *
 * On Windows and Linux it often does: a Chromium window, which is most desktop
 * apps, takes no typing, keys, scrolling or clicks at a point unless it is in
 * front. The driver says so before it sends anything, so nothing happens twice.
 * `refused` tells that from other errors.
 */
export async function fromBehind(
  call: CallDriver,
  action: string,
  args: ToolArgs,
  otherwise: () => Promise<CuaToolResult> = () => call(action, inFront(args)),
  refused: (error: unknown) => boolean = needsForeground,
): Promise<CuaToolResult> {
  try {
    return await call(action, args)
  } catch (error) {
    if (args.delivery_mode != null || !refused(error)) throw error
    return await otherwise()
  }
}

/** Why the driver did not do an action: `code` is one of a fixed list, and
 *  `reason` the finer cause. Undefined for an error that is not the driver's. */
export function driverRefusal(error: unknown): Record<string, unknown> | undefined {
  return error instanceof SkyComputerUseError ? error.details : undefined
}

/** The driver sent nothing, because only a window in front takes this action.
 *  Part of an action may have been sent under any other `effect`, and an app
 *  that runs with more rights than the driver takes no input in front either. */
export function needsForeground(error: unknown): boolean {
  const details = driverRefusal(error)
  if (details == null) return false
  const { code, effect, escalation } = details
  return (
    (effect === 'refused' || effect === 'none') &&
    code !== 'background_uipi_blocked' &&
    (escalation as { recommended?: unknown } | null | undefined)?.recommended === 'foreground'
  )
}

/** Put the user's window back in front when an action leaves `target` there. The
 *  action is told which window that is, unless it is `target` itself. */
export async function givingBackFront<T>(
  call: CallDriver,
  target: unknown,
  action: (users: CuaWindow | undefined) => Promise<T>,
): Promise<T> {
  const front = async () => pickWindow(await listWindows(call))
  const inFrontNow = await front()
  const users = inFrontNow?.window_id === target ? undefined : inFrontNow
  try {
    return await action(users)
  } finally {
    // The action is over either way: what it did or threw is what counts.
    if (users != null) {
      try {
        if ((await front())?.window_id === target) await bringToFront(call, users)
      } catch {
        // The window may have closed meanwhile.
      }
    }
  }
}
