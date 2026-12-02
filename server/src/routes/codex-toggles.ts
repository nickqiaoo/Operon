import { Hono } from 'hono'
import type { CodexToggles } from '../../../shared/codex-toggles.js'
import { getCodexToggles, setCodexToggles } from '../services/codex-toggles.js'

export function codexTogglesRoutes() {
  const router = new Hono()

  router.get('/', (c) => c.json(getCodexToggles()))

  router.put('/', async (c) => {
    const body = await c.req.json<Partial<CodexToggles>>()
    return c.json(setCodexToggles(body))
  })

  return router
}
