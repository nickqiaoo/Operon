import { Hono } from 'hono'
import { antigravityAuth, antigravityAuthStatus } from '../services/antigravity-auth.js'

export function acpAgentRoutes() {
  const router = new Hono()

  router.get('/antigravity/auth', async (c) => {
    try {
      return c.json(await antigravityAuthStatus())
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
    }
  })

  router.post('/antigravity/auth', async (c) => {
    const body = await c.req.json<{ action?: string; methodId?: string }>()
    const { action, methodId } = body
    if (action !== 'login' && action !== 'logout' && action !== 'switch') {
      return c.json({ error: 'Unknown account action.' }, 400)
    }
    try {
      await antigravityAuth(action, methodId)
      return c.json({ success: true })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
    }
  })

  return router
}
