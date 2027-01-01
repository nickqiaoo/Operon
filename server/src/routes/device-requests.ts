import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { DEVICE_REQUEST_ID } from '@shared/e2ee/device-request'
import {
  cancelDeviceRequest,
  deviceRequestProgress,
  replyToDeviceRequest,
  startDeviceRequest,
  type DeviceRequestAsker,
} from '../services/device-requests.js'

const base64 = z.string().regex(/^[A-Za-z0-9+/]+=*$/)
const share = base64.length(44)
const startBody = z.object({ id: z.string().regex(DEVICE_REQUEST_ID), claim: z.string().max(2000), share }).strict()
const attempt = z.number().int().positive()
const replyBody = z.union([
  z.object({ attempt, tag: base64.length(88) }).strict(),
  z.object({ attempt, share }).strict(),
])

/**
 * Where a device (`DEVICE_REQUEST_PATH`) or another computer (`MACHINE_REQUEST_PATH`)
 * of the account asks for access with a number. Answering is under `/e2ee/requests`.
 * `asker` checks the claim against the caller, and throws when it does not hold.
 */
export function deviceRequestRoutes(asker: (c: Context, claim: unknown) => DeviceRequestAsker): Hono {
  const app = new Hono()

  app.post('/', async (c) => {
    const input = startBody.safeParse(await c.req.json().catch(() => null))
    let who: DeviceRequestAsker | undefined
    try {
      if (input.success) who = asker(c, JSON.parse(input.data.claim))
    } catch {
      // Not a claim.
    }
    if (!input.success || !who) return c.json({ error: 'invalid_request' }, 400)
    const refused = startDeviceRequest(input.data, who)
    if (refused) return c.json({ error: refused }, refused === 'requests_unavailable' ? 409 : 429)
    return c.json({ ok: true })
  })

  app.get('/:id', (c) => {
    const progress = deviceRequestProgress(c.req.param('id'))
    return progress ? c.json(progress) : c.json({ error: 'request_gone' }, 404)
  })

  app.post('/:id/reply', async (c) => {
    const input = replyBody.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: 'invalid_request' }, 400)
    const result = replyToDeviceRequest(c.req.param('id'), input.data)
    if (result === 'gone') return c.json({ error: 'request_gone' }, 404)
    return result === 'ok' ? c.json({ ok: true }) : c.json({ error: 'try_over' }, 409)
  })

  app.post('/:id/cancel', (c) => {
    cancelDeviceRequest(c.req.param('id'))
    return c.json({ ok: true })
  })

  return app
}
