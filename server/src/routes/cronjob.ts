import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type {
  CanvasWorkflowStorageAdapter,
  ChatStorageAdapter,
  CronjobStorageAdapter,
  ProjectStorageAdapter,
  NotificationStorageAdapter,
} from '../storage/interface.js'
import type { CronjobUpsertInput } from '../types/cronjob.js'
import {
  createCronjob,
  deleteCronjob,
  getCronjob,
  getCronjobExecutionHistory,
  getRunningCronjobIds,
  listCronjobs,
  startCronjobExecution,
  subscribeCronjobEvents,
  updateCronjob,
} from '../services/cronjob.js'

type CronjobStorage = CronjobStorageAdapter &
  ChatStorageAdapter &
  CanvasWorkflowStorageAdapter &
  ProjectStorageAdapter &
  NotificationStorageAdapter

export function cronjobRoutes(storage: CronjobStorage) {
  const router = new Hono()

  // Registered before `/:id` so `stream` is never parsed as a job id.
  // Served on `/api/events` as channel `cronjobs`.
  router.get('/stream', (c) =>
    streamSSE(c, async (stream) => {
      let finish!: () => void
      const closed = new Promise<void>((resolve) => {
        finish = resolve
      })
      stream.onAbort(finish)
      await stream
        .writeSSE({
          data: JSON.stringify({ type: 'sync', runningJobIds: getRunningCronjobIds() }),
        })
        .catch(finish)
      const off = subscribeCronjobEvents((event) => {
        void stream.writeSSE({ data: JSON.stringify(event) }).catch(finish)
      })
      try {
        await closed
      } finally {
        off()
      }
    }),
  )

  router.get('/', (c) => {
    const cronjobs = listCronjobs(storage)
    return c.json({ cronjobs, runningJobIds: getRunningCronjobIds() })
  })

  router.post('/', async (c) => {
    const payload = await c.req.json<CronjobUpsertInput>()
    try {
      const cronjob = createCronjob(storage, payload)
      return c.json({ cronjob })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid cronjob input'
      return c.json({ error: message }, 400)
    }
  })

  router.put('/:id', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const payload = await c.req.json<CronjobUpsertInput>()
    try {
      const cronjob = updateCronjob(storage, id, payload)
      if (!cronjob) return c.json({ error: 'Cronjob not found' }, 404)
      return c.json({ cronjob })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid cronjob input'
      return c.json({ error: message }, 400)
    }
  })

  router.delete('/:id', (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const success = deleteCronjob(storage, id)
    if (!success) return c.json({ error: 'Cronjob not found' }, 404)
    return c.json({ success: true })
  })

  router.get('/:id/history', (c) => {
    const id = parseInt(c.req.param('id'), 10)
    if (!getCronjob(storage, id)) return c.json({ error: 'Cronjob not found' }, 404)
    const history = getCronjobExecutionHistory(storage, id)
    return c.json({ history })
  })

  router.post('/:id/run', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    if (!getCronjob(storage, id)) return c.json({ error: 'Cronjob not found' }, 404)
    const started = await startCronjobExecution(storage, id)
    if (!started.success) {
      return c.json({ success: false, error: started.error, cronjob: started.cronjob }, 500)
    }
    // Keep the run going in the background instead of holding the HTTP request open for minutes.
    void started.done.catch((err) => console.error(`[Cronjob] background run ${id} failed:`, err))
    return c.json({
      success: true,
      started: true,
      chatId: started.chatId,
      cronjob: started.cronjob,
    })
  })

  return router
}
