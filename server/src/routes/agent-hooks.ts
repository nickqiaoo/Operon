import { Hono } from 'hono'
import { handleHookCall } from '../services/ai/tool-hooks.js'

/** Where agent CLIs report a tool call before running it (services/ai/tool-hooks.ts). */
export function agentHookRoutes() {
  const router = new Hono()
  router.post('/:provider', async (c) => {
    await handleHookCall(c.req.param('provider'), await c.req.json().catch(() => undefined))
    // An empty answer: no opinion on whether the tool may run.
    return c.json({})
  })
  return router
}
