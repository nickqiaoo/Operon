/**
 * The records of the retired Spec workflow (replaced by the operon-spec skill).
 * They can be read, and one still running can be stopped. Nothing starts or
 * continues one.
 */

import { Hono } from 'hono'
import { SpecError, getSpecView, stopSpec } from '../services/spec/spec-service.js'
import type { BuildStorage } from '../services/spec/build-run.js'
import { SPEC_STAGES } from '../types/spec.js'

export function specRoutes(storage: BuildStorage) {
  const router = new Hono()

  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    return { message, status: error instanceof SpecError ? (400 as const) : (500 as const) }
  }

  // The specs a chat started that are not done yet, newest first, for older apps that still ask.
  router.get('/by-chat/:chatId', (c) => {
    const chatId = Number(c.req.param('chatId'))
    const specs = storage
      .specRunList(SPEC_STAGES.filter((stage) => stage !== 'done'))
      .map((run) => ({ run, task: storage.taskGet(run.taskId) }))
      .filter(({ task }) => task != null && task.sourceChatId === chatId)
      .sort((a, b) => b.run.createdAt - a.run.createdAt)
      .map(({ run, task }) => ({ taskId: run.taskId, taskNumber: task!.number, title: task!.title, stage: run.stage }))
    return c.json({ specs })
  })

  router.get('/:taskId', async (c) => {
    try {
      return c.json({ spec: await getSpecView(storage, Number(c.req.param('taskId'))) })
    } catch (error) {
      const { message, status } = fail(error)
      return c.json({ error: message }, status)
    }
  })

  router.post('/:taskId/stop', (c) => {
    try {
      return c.json({ stopped: stopSpec(storage, Number(c.req.param('taskId'))) })
    } catch (error) {
      const { message, status } = fail(error)
      return c.json({ error: message }, status)
    }
  })

  return router
}
