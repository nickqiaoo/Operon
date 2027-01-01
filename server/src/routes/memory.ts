/**
 * Memory REST route for the settings panel. Reads and deletes go through the shared
 * MemoryEngine, so the panel sees the same data as the agents do over MCP.
 */

import { Hono } from 'hono'
import type { MemoryEngine } from '../services/memory/engine.js'
import { MemoryService, memorySearch } from '../services/memory/index.js'

/** Most facts a search in the panel shows. A person can skim more than an agent should be given. */
const PANEL_RESULTS = 20

export function memoryRoutes() {
  const router = new Hono<{ Variables: { engine: MemoryEngine } }>()

  router.use(async (c, next) => {
    try {
      c.set('engine', MemoryService.getInstance().getEngine())
    } catch {
      return c.json({ error: 'Memory service not available' }, 503)
    }
    return next()
  })

  router.get('/facts', (c) => c.json(c.get('engine').listFactHistories()))

  router.delete('/facts/:id', (c) => {
    if (!c.get('engine').deleteFact(Number(c.req.param('id')))) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true })
  })

  router.post('/search', async (c) => {
    const { query } = await c.req.json<{ query?: string }>()
    if (!query?.trim()) return c.json({ error: 'query is required' }, 400)
    const engine = c.get('engine')
    const hits = await memorySearch(engine, query, { limit: PANEL_RESULTS })
    return c.json(hits.map((hit) => ({ ...hit.fact, past: engine.getPast(hit.fact.id), score: hit.score })))
  })

  return router
}
