import { timingSafeEqual } from 'node:crypto'
import type { Context, MiddlewareHandler } from 'hono'
import { REMOTE_TUNNEL_HEADER, WINDOW_KEY_HEADER } from '@shared/e2ee/protocol'

/**
 * This computer's own Operon window, as opposed to any other program on it.
 *
 * The api token (api-token.ts) keeps web pages out, but lies in a file that
 * everything this user runs can read. That will do for what such a program could
 * read or run by itself anyway. It will not do for letting another device in:
 * that grants access from the internet, and outlives the program that asked.
 * So the desktop app makes a key at startup, keeps it in memory and gives it to
 * its window over Electron IPC, which no other program can call.
 */
let windowKey: Buffer | null = null

/** `key`: absent on a server without a window. */
export function initOwnWindow(key: string | undefined): void {
  windowKey = key ? Buffer.from(key) : null
}

export function hasOwnWindow(): boolean {
  return windowKey !== null
}

export function fromOwnWindow(c: Context): boolean {
  const sent = Buffer.from(c.req.header(WINDOW_KEY_HEADER) ?? '')
  return windowKey !== null && sent.length === windowKey.length && timingSafeEqual(sent, windowKey)
}

/**
 * For every call that connects another device or computer to this one. A server
 * without a window has nothing better than the api token, which `operon` in its
 * terminal uses.
 */
export const ownWindowOnly: MiddlewareHandler = async (c, next) => {
  if (c.req.header(REMOTE_TUNNEL_HEADER) === '1') {
    return c.json({ error: 'local_only', message: 'Open Remote settings on this machine' }, 403)
  }
  if (hasOwnWindow() && !fromOwnWindow(c)) {
    return c.json({ error: 'window_only', message: 'Do this in the Operon window: Settings → Remote' }, 403)
  }
  await next()
}
