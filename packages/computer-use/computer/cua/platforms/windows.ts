import type { CuaToolResult } from '../daemon.ts'
import {
  bringToFront,
  driverRefusal,
  fromBehind,
  givingBackFront,
  identifyByProcess,
  inFront,
  listWindows,
  pickWindow,
  type CallDriver,
  type CuaPlatform,
  type CuaWindow,
  type ToolArgs,
} from './platform.ts'

/**
 * The driver only posts its input. When the user's window covers a Chromium
 * window again before the page got to it, scrolling is lost: about one in three
 * without a wait, and none in 112 with 50 ms, on a busy machine too.
 */
const HANDLED_MS = 150

export const windows: CuaPlatform = {
  name: 'win32',
  screenshotArgs: {},
  identify: identifyByProcess,

  /** Asked for one app, the driver also lists windows without a title, such as a
   *  shadow or an overlay above the real one. They count only when an app has no
   *  other. */
  pickWindow: (own) => pickWindow(own.filter((w) => w.title)) ?? pickWindow(own),

  async deliver(call, action, args) {
    if (needsMouse(action, args)) return await call(action, inFront(args))
    const raised = (send: () => Promise<CuaToolResult>) =>
      givingBackFront(call, args.window_id, async (users) => {
        await bringToFront(call, args)
        // After a click from behind, a Chromium window that was all covered goes on
        // taking itself for hidden, and drops scrolling. The second time in front it
        // looks again.
        if (users != null) {
          await bringToFront(call, users)
          await bringToFront(call, args)
        }
        const result = await send()
        if (users != null) await new Promise((resolve) => setTimeout(resolve, HANDLED_MS))
        return result
      })
    if (action === 'scroll') return await scroll(call, args, raised)
    try {
      return await fromBehind(call, action, args)
    } catch (error) {
      if (!isRefusedAsCovered(error)) throw error
      return await raised(() => fromBehind(call, action, args))
    }
  },

  elementAction: (action) => ({ click: { action } }),
}

/**
 * What the driver does from behind with a simulated pen or finger. After the pen
 * a Chromium window ignores every ordinary click sent to it from behind, and what
 * the finger does sometimes does not arrive.
 */
function needsMouse(action: string, args: ToolArgs): boolean {
  return (
    action === 'drag' || (action === 'click' && (Number(args.count ?? 1) > 1 || (args.button ?? 'left') !== 'left'))
  )
}

/**
 * Chromium drops scrolling at a point where another window is on top, and the
 * driver notices only when all of its window is covered. In front the driver does
 * not raise the window either: it scrolls whatever is at that place, such as the
 * user's window. So raise it here.
 */
async function scroll(
  call: CallDriver,
  args: ToolArgs,
  raised: (send: () => Promise<CuaToolResult>) => Promise<CuaToolResult>,
): Promise<CuaToolResult> {
  if (args.element_token == null && isOverlapped(await listWindows(call), args.window_id)) {
    return await raised(() => fromBehind(call, 'scroll', args))
  }
  try {
    return await fromBehind(call, 'scroll', args, () => raised(() => call('scroll', inFront(args))))
  } catch (error) {
    if (!isRefusedAsCovered(error)) throw error
    return await raised(() => fromBehind(call, 'scroll', args))
  }
}

/** Whether a window in front of `id` lies over any part of it. */
function isOverlapped(all: CuaWindow[], id: unknown): boolean {
  const target = all.find((w) => w.window_id === id)
  const under = target?.bounds
  return (
    under != null &&
    all.some(
      ({ is_on_screen, z_index, bounds: over }) =>
        is_on_screen &&
        over != null &&
        (z_index ?? -1) > (target?.z_index ?? -1) &&
        over.x < under.x + under.width &&
        under.x < over.x + over.width &&
        over.y < under.y + under.height &&
        under.y < over.y + over.height,
    )
  )
}

/** The driver sent nothing, because other windows cover the window, where Chromium
 *  ignores it, or the point, where a click in front would reach another app. */
function isRefusedAsCovered(error: unknown): boolean {
  const details = driverRefusal(error)
  return details?.code === 'target_occluded' && details.effect === 'refused'
}
