import { z } from 'zod'
import { coordinatorLifecycle } from './lifecycle.js'
import type { BotSchedule } from '@shared/coordinators'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import type { CronjobTask } from '../../types/cronjob.js'
import { computeNextRunAtForJob } from '../cronjob.js'
import { getSessionManager } from '../ai/state.js'
import { isChatTurnBusy } from '../ai/chat-turn-lifecycle.js'
import { startBotWorker, workerModel } from './workers.js'

const id = z.number().int().positive().safe()
const revision = z.number().int().nonnegative().safe()
const input = z
  .object({
    id: id.optional(),
    revision,
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(16000),
    enabled: z.boolean(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    intervalMinutes: z.number().int().min(15).safe().optional(),
    endTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  })
  .strict()
  .refine(
    (s) => (s.intervalMinutes ? (s.endTime ?? '23:59') > s.time : !s.endTime),
    'Repeat windows must end after the start time.',
  )
const change = z.union([
  z.object({ action: z.literal('save'), input }).strict(),
  z.object({ action: z.literal('delete'), id, revision }).strict(),
  z.object({ action: z.literal('run'), id, revision }).strict(),
])

function botFor(store: CoordinatorStore, parent: number) {
  const owner = store.owner(parent)
  if (owner?.kind !== 'bot') throw new CoordinatorError('bot_unavailable', 404)
  return store.bot(owner.botId)
}

function owned(job: CronjobTask | undefined, parent: number): job is CronjobTask {
  return job?.taskType === 'chat' && job.coordinatorChatId === parent
}

function notify(store: CoordinatorStore, parent: number) {
  store.publish({ type: 'schedules-changed', coordinatorChatId: parent })
}

export function listBotSchedules(store: CoordinatorStore, parent: number): BotSchedule[] {
  botFor(store, parent)
  return store.storage
    .listCronjobs()
    .filter((job) => owned(job, parent))
    .map((job) => ({
      id: job.id,
      revision: job.updatedAt,
      name: job.name,
      enabled: job.enabled,
      prompt: job.prompt,
      time: job.schedule.time,
      intervalMinutes: job.schedule.intervalMinutes,
      endTime: job.schedule.endTime,
      days: job.schedule.days,
      nextRunAt: job.nextRunAt,
      lastRunAt: job.lastRunAt,
      error: job.lastResult?.error,
      running: coordinatorLifecycle(store).runningSchedules.has(job.id),
      lastChatId:
        coordinatorLifecycle(store).runningSchedules.get(job.id) || store.storage.listCronjobRuns(job.id)[0]?.chatId,
    }))
}

export async function changeBotSchedule(store: CoordinatorStore, parent: number, payload: unknown) {
  const action = change.parse(payload)
  const job = store.write(() => {
    const bot = botFor(store, parent)
    const target = action.action === 'save' ? action.input : action
    const current = target.id ? store.storage.getCronjobById(target.id) : undefined
    if (target.id && !owned(current, parent)) throw new CoordinatorError('schedule_unavailable', 404)
    if ((current?.updatedAt ?? 0) !== target.revision) throw new CoordinatorError('version_conflict')
    if (action.action === 'run') return current
    if (action.action === 'delete') {
      if (coordinatorLifecycle(store).runningSchedules.has(action.id)) throw new CoordinatorError('chat_busy')
      store.storage.deleteCronjobById(action.id)
      return
    }
    const { name, prompt, time, days, enabled, intervalMinutes, endTime } = action.input
    const now = Date.now()
    const next: CronjobTask = {
      ...current,
      id: current?.id ?? 0,
      createdAt: current?.createdAt ?? now,
      updatedAt: Math.max(now, target.revision + 1),
      coordinatorChatId: parent,
      taskType: 'chat',
      name,
      prompt,
      enabled,
      providerId: bot.provider,
      modelId: workerModel(bot, true),
      schedule: {
        type: 'daily',
        days: [...new Set(days)].sort(),
        time,
        ...(intervalMinutes && { intervalMinutes, endTime: endTime ?? '23:59' }),
      },
    }
    next.nextRunAt = computeNextRunAtForJob(next, now + 1)
    store.storage.upsertCronjob(next)
    return next
  })
  if (job && action.action === 'run') {
    if (coordinatorLifecycle(store).runningSchedules.has(job.id)) throw new CoordinatorError('chat_busy')
    void runBotSchedule(store, job, Date.now(), true).catch((err) => console.error('[BotSchedule]', err))
  }
  notify(store, parent)
  return job?.id
}

// A manual run never moves the next slot. Claim automatic slots before starting
// the worker so a second scheduler tick or restart cannot repeat that slot.
export async function runBotSchedule(store: CoordinatorStore, pending: CronjobTask, now: number, manual = false) {
  const parent = pending.coordinatorChatId
  if (!parent || pending.taskType !== 'chat') return
  const job = store.write(() => {
    const current = store.storage.getCronjobById(pending.id)
    if (!owned(current, parent) || current.updatedAt !== pending.updatedAt) return
    if (!manual) {
      const due = current.nextRunAt
      if (!current.enabled || !due || due !== pending.nextRunAt || due > now) return
      store.storage.upsertCronjob({ ...current, nextRunAt: computeNextRunAtForJob(current, now + 1) })
      if (now - due > 3600000) return
    }
    if (coordinatorLifecycle(store).runningSchedules.has(current.id) || store.owner(parent)?.kind !== 'bot') return
    return current
  })
  if (!job) return
  let chatId: number | undefined
  let error: string | undefined
  coordinatorLifecycle(store).runningSchedules.set(job.id, undefined)
  try {
    const { time, days, intervalMinutes, endTime } = job.schedule
    const cadence = intervalMinutes ? `every ${intervalMinutes} minutes from ${time} to ${endTime}` : `at ${time}`
    const weekdays = days.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')
    const prompt = `Scheduled task ${JSON.stringify(job.name)} ${cadence} local time (${weekdays}). Running on ${new Date(now).toString()}.\n\n${job.prompt}`
    const { turn } = await startBotWorker(store, parent, job.name, prompt, 'scheduled', { scheduleId: job.id })
    chatId = turn.chatId
    coordinatorLifecycle(store).runningSchedules.set(job.id, chatId)
    notify(store, parent)
    const result = await turn.ended
    if (result.status !== 'completed') error = result.error || result.status
    if (!isChatTurnBusy(chatId)) await getSessionManager().destroy(chatId, 'rebuild')
  } catch (err) {
    error = err instanceof Error ? err.message : 'Scheduled task failed'
  } finally {
    coordinatorLifecycle(store).runningSchedules.delete(job.id)
  }
  store.write(() => {
    const current = store.storage.getCronjobById(job.id)
    if (!owned(current, parent)) return
    const finishedAt = Date.now()
    const status = error ? 'error' : 'success'
    store.storage.upsertCronjob({
      ...current,
      lastRunAt: now,
      lastResult: {
        status,
        error,
        finishedAt,
        durationMs: Math.max(0, finishedAt - now),
      },
    })
    store.storage.addCronjobRun({ jobId: job.id, chatId, timestamp: now, title: job.name, status })
  })
  notify(store, parent)
}
