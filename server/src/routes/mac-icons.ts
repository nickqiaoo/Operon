import { Hono } from 'hono'
import { MAC_FAMILIES } from '@shared/mac-family'
import { macIcon } from '../services/mac-icons.js'

/** `GET /api/mac-icons/:family` — the picture of a kind of Mac, from this machine's OS. */
export function macIconRoutes() {
  const app = new Hono()
  app.get('/:family', async (c) => {
    const family = MAC_FAMILIES.find((known) => known === c.req.param('family'))
    if (!family) return c.json({ error: 'Unknown Mac' }, 400)
    return c.json({ icon: await macIcon(family) })
  })
  return app
}
