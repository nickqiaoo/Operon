import { randomUUID } from 'node:crypto'
import type { UIMessage } from 'ai'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import type { CanvasWorkflowStorageAdapter, ChatStorageAdapter, CronjobStorageAdapter, NotificationStorageAdapter, ProjectStorageAdapter } from '../storage/interface.js'
import type {
  CronjobSchedule,
  CronjobTask,
  CronjobUpsertInput,
  CronjobRunResult,
  CronjobExecutionHistoryItem,
} from '../types/cronjob.js'
import { runChatTurn, getSessionManager, type ChatTurn } from './ai.js'
import { isErrorFinish } from './ai/agent-turn.js'
import { startCanvasWorkflowExecution } from './canvas-workflow/index.js'
import { ChatHistoryService } from './chat-history.js'

const DEFAULT_DAILY_DAYS = [1, 2, 3, 4, 5]
const MAX_OUTPUT_CHARS = 8000
const HISTORY_TITLE_MAX_CHARS = 160
const WORKFLOW_POLL_INTERVAL_MS = 2000
const WORKFLOW_POLL_TIMEOUT_MS = 30 * 60_000 // 30 minutes

/** Live in-progress runs keyed by a per-run token, surfaced at the top of execution history. */
const activeRuns = new Map<string, CronjobExecutionHistoryItem>()

export type CronjobEvent =
  | { type: 'sync'; runningJobIds: number[] }
  | { type: 'changed'; jobId: number; runningJobIds: number[] }

type CronjobEventListener = (event: Extract<CronjobEvent, { type: 'changed' }>) => void
const eventListeners = new Set<CronjobEventListener>()

export function getRunningCronjobIds(): number[] {
  return [...new Set([...activeRuns.values()].map((item) => item.jobId))]
}

export function subscribeCronjobEvents(listener: CronjobEventListener): () => void {
  eventListeners.add(listener)
  return () => {
    eventListeners.delete(listener)
  }
}

function emitCronjobChanged(jobId: number): void {
  if (eventListeners.size === 0) return
  const event: Extract<CronjobEvent, { type: 'changed' }> = {
    type: 'changed',
    jobId,
    runningJobIds: getRunningCronjobIds(),
  }
  for (const listener of eventListeners) {
    try {
      listener(event)
    } catch (err) {
      console.error('[Cronjob] event listener failed:', err)
    }
  }
}
export type CronjobStorage = CronjobStorageAdapter & ChatStorageAdapter & CanvasWorkflowStorageAdapter & ProjectStorageAdapter & NotificationStorageAdapter

const isValidTime = (value: string): boolean => /^([01]\d|2[0-3]):([0-5]\d)$/.test(value)

const normalizeDays = (days: number[]): number[] =>
  Array.from(new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort()

const normalizeDailySchedule = (schedule: CronjobSchedule): CronjobSchedule => {
  const parsedTime = parseTime(schedule.time)
  if (!parsedTime) {
    throw new Error('Start time must be between 00:00 and 23:59')
  }
  const time = schedule.time
  const days = normalizeDays(schedule.days)
  const result: CronjobSchedule = {
    type: 'daily',
    time,
    days: days.length > 0 ? days : [...DEFAULT_DAILY_DAYS],
  }
  if (schedule.intervalMinutes != null && Number.isFinite(schedule.intervalMinutes) && schedule.intervalMinutes > 0) {
    const parsedEndTime = parseTime(schedule.endTime ?? '')
    if (!parsedEndTime) {
      throw new Error('End time must be between 00:00 and 23:59')
    }
    if (toMinutes(parsedEndTime) <= toMinutes(parsedTime)) {
      throw new Error('End time must be later than start time')
    }
    result.intervalMinutes = Math.max(1, Math.floor(schedule.intervalMinutes))
    result.endTime = schedule.endTime
  }
  return result
}

export const normalizeSchedule = (schedule: CronjobSchedule): CronjobSchedule =>
  normalizeDailySchedule(schedule)

const truncateText = (text: string, maxChars = MAX_OUTPUT_CHARS): string =>
  text.length > maxChars ? `${text.slice(0, maxChars)}...` : text

const createUserMessage = (prompt: string): UIMessage => ({
  id: randomUUID(),
  role: 'user',
  parts: [{ type: 'text', text: prompt.trim() }],
})

const createErrorAssistantMessage = (message: string): UIMessage => {
  const trimmed = message.trim()
  return {
    id: randomUUID(),
    role: 'assistant',
    parts: [{ type: 'text', text: `Error: ${trimmed || 'Unknown error'}` }],
  }
}

const extractAssistantText = (messages: UIMessage[]): string => {
  const assistant = [...messages].reverse().find((message) => message.role === 'assistant')
  if (!assistant?.parts) return ''
  return assistant.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
    .trim()
}

/**
 * Create a chat entry in DB for cronjob execution history and return the numeric chatId.
 * Returns undefined if persistence fails.
 */
const persistCronjobChat = (
  storage: CronjobStorage,
  job: CronjobTask,
  messages: UIMessage[],
): { chatId: number } | undefined => {
  try {
    const chatId = new ChatHistoryService(storage).createChat({
      tp: 'cronjob',
      workspaceId: job.workspaceId,
      model: job.modelId,
      providerId: job.providerId,
      messages,
    })
    return { chatId }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error'
    console.error(`[Cronjob] Failed to persist chat history: ${errorMessage}`)
    return undefined
  }
}

const persistCronjobRun = (
  storage: CronjobStorage,
  entry: CronjobExecutionHistoryItem
): void => {
  try {
    storage.addCronjobRun(entry)
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error'
    console.error(`[Cronjob] Failed to persist run history: ${errorMessage}`)
  }
}

const toHistoryTitle = (text: string, fallback: string): string => {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return fallback
  return normalized.slice(0, HISTORY_TITLE_MAX_CHARS)
}

const parseTime = (value: string): { hour: number; minute: number } | null => {
  if (!isValidTime(value)) return null
  const [h, m] = value.split(':')
  return { hour: Number(h), minute: Number(m) }
}

const toMinutes = (value: { hour: number; minute: number }): number =>
  value.hour * 60 + value.minute

const computeNextDailyRun = (
  schedule: CronjobSchedule,
  now: number
): number | undefined => {
  const parsed = parseTime(schedule.time)
  if (!parsed) return undefined
  const days = schedule.days.length > 0 ? schedule.days : DEFAULT_DAILY_DAYS
  const nowDate = new Date(now)
  const hasInterval = schedule.intervalMinutes != null && schedule.intervalMinutes > 0
  const intervalMs = hasInterval ? schedule.intervalMinutes! * 60_000 : 0
  const parsedEnd = hasInterval ? parseTime(schedule.endTime ?? '23:59') : null

  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = new Date(nowDate)
    candidate.setDate(nowDate.getDate() + offset)
    candidate.setHours(parsed.hour, parsed.minute, 0, 0)
    const day = candidate.getDay()
    if (!days.includes(day)) continue

    if (!hasInterval) {
      if (candidate.getTime() >= now) return candidate.getTime()
      continue
    }

    // Interval mode: find the next slot within [startTime, endTime] on this day
    const dayStart = candidate.getTime()
    const dayEnd = new Date(candidate)
    dayEnd.setHours(parsedEnd?.hour ?? 23, parsedEnd?.minute ?? 59, 0, 0)
    const dayEndTs = dayEnd.getTime()

    if (dayEndTs < now && offset === 0) continue // already past end time today

    // Find the next interval slot >= now
    const elapsed = Math.max(0, now - dayStart)
    const steps = elapsed <= 0 ? 0 : Math.ceil(elapsed / intervalMs)
    const next = dayStart + steps * intervalMs
    if (next >= now && next <= dayEndTs) return next
  }

  return undefined
}

export const computeNextRunAtForJob = (
  job: CronjobTask,
  now: number
): number | undefined => {
  if (!job.enabled) return undefined
  return computeNextDailyRun(job.schedule, now)
}

const loadCronjobs = (storage: CronjobStorage): CronjobTask[] => storage.listCronjobs()

const replaceCronjob = (storage: CronjobStorage, job: CronjobTask): CronjobTask => {
  storage.upsertCronjob(job)
  return job
}

const sanitizeText = (value: string | undefined): string => (value ?? '').trim()

const getCanvasWorkflowWorkspaceId = (
  storage: CronjobStorage,
  canvasWorkflowId: number
): number | undefined => {
  const workflow = storage.getCanvasWorkflow(canvasWorkflowId)
  if (!workflow) {
    throw new Error(`Canvas workflow not found: ${canvasWorkflowId}`)
  }
  return workflow.workspaceId
}

/**
 * What the Schedule page and the coding chats' schedule tools see. The personal assistant's own
 * jobs (`assistant`) are left out: it creates, edits and shows them itself.
 */
export const listCronjobs = (storage: CronjobStorage): CronjobTask[] =>
  loadCronjobs(storage).filter((job) => job.taskType !== 'assistant')

/** Every job, the assistant's included — for the scheduler. */
export const listAllCronjobs = (storage: CronjobStorage): CronjobTask[] => loadCronjobs(storage)

/** A job outside the assistant's own, which only the assistant may change. */
const getEditableCronjob = (storage: CronjobStorage, id: number): CronjobTask | undefined => {
  const job = storage.getCronjobById(id)
  return job && job.taskType !== 'assistant' ? job : undefined
}

export const getCronjob = (storage: CronjobStorage, id: number): CronjobTask | undefined =>
  storage.getCronjobById(id)

export const createCronjob = (storage: CronjobStorage, input: CronjobUpsertInput): CronjobTask => {
  const now = Date.now()
  const schedule = normalizeSchedule(input.schedule)
  const name = sanitizeText(input.name) || 'New Cronjob'
  const taskType = input.taskType ?? 'chat'

  if (taskType === 'canvas-workflow') {
    const canvasWorkflowId = input.canvasWorkflowId
    if (canvasWorkflowId === undefined) {
      throw new Error('canvasWorkflowId is required for canvas-workflow task type')
    }
    const workspaceId = getCanvasWorkflowWorkspaceId(storage, canvasWorkflowId)

    const job: CronjobTask = {
      id: 0,
      name,
      enabled: input.enabled ?? true,
      taskType,
      canvasWorkflowId,
      workspaceId,
      providerId: sanitizeText(input.providerId) || '',
      prompt: sanitizeText(input.prompt) || '',
      schedule,
      createdAt: now,
      updatedAt: now,
    }

    job.nextRunAt = computeNextRunAtForJob(job, now)
    storage.upsertCronjob(job)
    emitCronjobChanged(job.id)
    return job
  }

  const prompt = sanitizeText(input.prompt)
  if (!prompt) {
    throw new Error('prompt is required')
  }
  if (!sanitizeText(input.providerId)) {
    throw new Error('providerId is required')
  }

  const job: CronjobTask = {
    id: 0,
    name,
    enabled: input.enabled ?? true,
    taskType: 'chat',
    workspaceId: input.workspaceId,
    providerId: sanitizeText(input.providerId)!,
    modelId: sanitizeText(input.modelId) || undefined,
    modeId: sanitizeText(input.modeId) || undefined,
    thinkingLevel: sanitizeText(input.thinkingLevel) || undefined,
    prompt,
    schedule,
    createdAt: now,
    updatedAt: now,
  }

  job.nextRunAt = computeNextRunAtForJob(job, now)
  storage.upsertCronjob(job)
  emitCronjobChanged(job.id)
  return job
}

export const updateCronjob = (
  storage: CronjobStorage,
  id: number,
  input: CronjobUpsertInput
): CronjobTask | undefined => {
  const current = getEditableCronjob(storage, id)
  if (!current) return undefined

  const now = Date.now()
  const schedule = normalizeSchedule(input.schedule)
  const name = sanitizeText(input.name) || current.name
  const taskType = input.taskType ?? current.taskType

  if (taskType === 'canvas-workflow') {
    const canvasWorkflowId = input.canvasWorkflowId
    if (canvasWorkflowId === undefined) {
      throw new Error('canvasWorkflowId is required for canvas-workflow task type')
    }
    const workspaceId = getCanvasWorkflowWorkspaceId(storage, canvasWorkflowId)

    const nextJob: CronjobTask = {
      ...current,
      name,
      enabled: input.enabled ?? current.enabled,
      taskType,
      canvasWorkflowId,
      workspaceId,
      providerId: sanitizeText(input.providerId) || '',
      prompt: sanitizeText(input.prompt) || '',
      schedule,
      updatedAt: now,
    }

    nextJob.nextRunAt = computeNextRunAtForJob(nextJob, now)
    storage.upsertCronjob(nextJob)
    emitCronjobChanged(nextJob.id)
    return nextJob
  }

  const prompt = sanitizeText(input.prompt)
  if (!prompt) {
    throw new Error('prompt is required')
  }
  if (!sanitizeText(input.providerId)) {
    throw new Error('providerId is required')
  }

  const nextJob: CronjobTask = {
    ...current,
    name,
    enabled: input.enabled ?? current.enabled,
    taskType: 'chat',
    canvasWorkflowId: undefined,
    workspaceId: input.workspaceId,
    providerId: sanitizeText(input.providerId)!,
    modelId: sanitizeText(input.modelId) || undefined,
    modeId: sanitizeText(input.modeId) || undefined,
    thinkingLevel: sanitizeText(input.thinkingLevel) || undefined,
    prompt,
    schedule,
    updatedAt: now,
  }

  nextJob.nextRunAt = computeNextRunAtForJob(nextJob, now)
  storage.upsertCronjob(nextJob)
  emitCronjobChanged(nextJob.id)
  return nextJob
}

export const deleteCronjob = (storage: CronjobStorage, id: number): boolean => {
  if (!getEditableCronjob(storage, id)) return false
  const deleted = storage.deleteCronjobById(id)
  if (deleted) emitCronjobChanged(id)
  return deleted
}

/** Runs an `assistant` job; registered by the assistant runtime's host at startup. */
export type AssistantCronRunner = (job: CronjobTask) => Promise<{ status: 'success' | 'error'; output?: string; error?: string }>

let assistantCronRunner: AssistantCronRunner | undefined

export function setAssistantCronRunner(runner: AssistantCronRunner | undefined): void {
  assistantCronRunner = runner
}

const executeAssistantCronjob = async (
  storage: CronjobStorage,
  job: CronjobTask
): Promise<{ success: boolean; cronjob?: CronjobTask; error?: string }> => {
  const startedAt = Date.now()
  let result: Awaited<ReturnType<AssistantCronRunner>>
  try {
    result = assistantCronRunner ? await assistantCronRunner(job) : { status: 'error', error: 'The assistant is not running' }
  } catch (err) {
    result = { status: 'error', error: err instanceof Error ? err.message : 'Assistant run failed' }
  }
  const finishedAt = Date.now()
  // Re-read: the assistant may have edited the job (or its next run) while this ran.
  const current = storage.getCronjobById(job.id) ?? job
  const updated: CronjobTask = {
    ...current,
    lastRunAt: startedAt,
    lastResult: {
      status: result.status,
      ...(result.output ? { output: truncateText(result.output) } : {}),
      ...(result.error ? { error: result.error } : {}),
      finishedAt,
      durationMs: finishedAt - startedAt,
    },
    updatedAt: finishedAt,
  }
  updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
  replaceCronjob(storage, updated)
  return result.status === 'success' ? { success: true, cronjob: updated } : { success: false, cronjob: updated, error: result.error }
}

export const setCronjobNextRunAt = (
  storage: CronjobStorage,
  id: number,
  nextRunAt: number | undefined
): CronjobTask | undefined => {
  const job = getCronjob(storage, id)
  if (!job) return undefined
  const updated: CronjobTask = {
    ...job,
    nextRunAt,
  }
  return replaceCronjob(storage, updated)
}

export const getCronjobExecutionHistory = (
  storage: CronjobStorage,
  jobId: number
): CronjobExecutionHistoryItem[] => {
  const persisted = storage.listCronjobRuns(jobId)
  const active = [...activeRuns.values()]
    .filter((item) => item.jobId === jobId)
    .sort((a, b) => b.timestamp - a.timestamp)
  if (active.length === 0) return persisted
  const activeChatIds = new Set(active.map((item) => item.chatId).filter((chatId): chatId is number => chatId != null))
  const filtered = activeChatIds.size > 0
    ? persisted.filter((item) => item.chatId == null || !activeChatIds.has(item.chatId))
    : persisted
  return [...active, ...filtered]
}

const pollWorkflowRun = async (
  storage: CronjobStorage,
  runId: number
): Promise<{ status: 'success' | 'error'; outputs?: Record<string, string>; error?: string }> => {
  const deadline = Date.now() + WORKFLOW_POLL_TIMEOUT_MS
  while (Date.now() < deadline) {
    const run = storage.getCanvasRun(runId)
    if (!run) return { status: 'error', error: 'Workflow run not found' }
    if (run.status === 'success') return { status: 'success', outputs: run.outputs ?? undefined }
    if (run.status === 'error') return { status: 'error', error: run.error ?? 'Workflow execution failed' }
    await new Promise((resolve) => setTimeout(resolve, WORKFLOW_POLL_INTERVAL_MS))
  }
  return { status: 'error', error: 'Workflow execution timed out' }
}

const executeCanvasWorkflowCronjob = async (
  storage: CronjobStorage,
  job: CronjobTask
): Promise<{ success: boolean; cronjob?: CronjobTask; error?: string }> => {
  const startedAt = Date.now()
  const workflowId = job.canvasWorkflowId

  if (workflowId === undefined) {
    return { success: false, error: 'canvasWorkflowId is missing' }
  }

  const workflow = storage.getCanvasWorkflow(workflowId)
  if (!workflow) {
    return { success: false, error: `Canvas workflow not found: ${workflowId}` }
  }
  const executionJob = job.workspaceId === workflow.workspaceId
    ? job
    : { ...job, workspaceId: workflow.workspaceId }

  try {
    const { runId } = startCanvasWorkflowExecution(storage, workflowId, { trigger: 'cron' })
    const result = await pollWorkflowRun(storage, runId)

    const finishedAt = Date.now()
    const outputText = result.outputs
      ? truncateText(Object.entries(result.outputs).map(([k, v]) => `[${k}]: ${v}`).join('\n\n'))
      : ''

    const lastResult: CronjobRunResult = {
      status: result.status,
      output: result.status === 'success' ? outputText : undefined,
      error: result.error,
      finishedAt,
      durationMs: finishedAt - startedAt,
    }

    const updated: CronjobTask = {
      ...executionJob,
      lastRunAt: startedAt,
      lastResult,
      updatedAt: finishedAt,
    }
    updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
    replaceCronjob(storage, updated)

    // Create a chat entry for the workflow run history
    const chatMessages: UIMessage[] = [
      createUserMessage(`Canvas workflow execution (run ${runId})`),
      ...(result.status === 'success'
        ? [{ id: randomUUID(), role: 'assistant' as const, parts: [{ type: 'text' as const, text: outputText || 'Workflow completed' }] }]
        : [createErrorAssistantMessage(result.error ?? 'Unknown error')]),
    ]
    const persisted = persistCronjobChat(storage, executionJob, chatMessages)
    if (persisted) {
      persistCronjobRun(storage, {
        chatId: persisted.chatId,
        jobId: job.id,
        timestamp: startedAt,
        title: toHistoryTitle(
          result.status === 'success' ? (outputText || 'Workflow completed') : `Error: ${result.error ?? 'Unknown'}`,
          result.status === 'success' ? 'Workflow completed' : 'Error'
        ),
        status: result.status,
      })
    }

    return result.status === 'success'
      ? { success: true, cronjob: updated }
      : { success: false, cronjob: updated, error: result.error }
  } catch (err) {
    const finishedAt = Date.now()
    const message = err instanceof Error ? err.message : 'Canvas workflow execution failed'
    const lastResult: CronjobRunResult = {
      status: 'error',
      error: message,
      finishedAt,
      durationMs: finishedAt - startedAt,
    }
    const updated: CronjobTask = {
      ...executionJob,
      lastRunAt: startedAt,
      lastResult,
      updatedAt: finishedAt,
    }
    updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
    replaceCronjob(storage, updated)

    const chatMessages: UIMessage[] = [
      createUserMessage(`Canvas workflow execution`),
      createErrorAssistantMessage(message),
    ]
    const persisted = persistCronjobChat(storage, executionJob, chatMessages)
    if (persisted) {
      persistCronjobRun(storage, {
        chatId: persisted.chatId,
        jobId: job.id,
        timestamp: startedAt,
        title: toHistoryTitle(`Error: ${message}`, 'Error'),
        status: 'error',
      })
    }

    return { success: false, cronjob: updated, error: message }
  }
}

export interface CronjobExecutionResult {
  success: boolean
  cronjob?: CronjobTask
  error?: string
  chatId?: number
}

export interface StartedCronjobExecution extends CronjobExecutionResult {
  done: Promise<CronjobExecutionResult>
}

export const startCronjobExecution = async (
  storage: CronjobStorage,
  id: number
): Promise<StartedCronjobExecution> => {
  const job = getCronjob(storage, id)
  if (!job) {
    const res: CronjobExecutionResult = { success: false, error: 'Cronjob not found' }
    return { ...res, done: Promise.resolve(res) }
  }

  const runKey = randomUUID()

  if (job.taskType === 'canvas-workflow') {
    const startedAt = Date.now()
    activeRuns.set(runKey, {
      jobId: id,
      timestamp: startedAt,
      title: 'Running…',
      status: 'running',
    })
    emitCronjobChanged(id)
    const done = executeCanvasWorkflowCronjob(storage, job).finally(() => {
      activeRuns.delete(runKey)
      emitCronjobChanged(id)
    })
    return { success: true, cronjob: job, done }
  }

  if (job.taskType === 'assistant') {
    const done = executeAssistantCronjob(storage, job)
    return { success: true, cronjob: job, done }
  }

  if (!job.prompt.trim()) {
    const res: CronjobExecutionResult = { success: false, error: 'Cronjob prompt is empty' }
    return { ...res, done: Promise.resolve(res) }
  }

  const startedAt = Date.now()
  const userMessage = createUserMessage(job.prompt)
  let chatCtx: ChatTurn | undefined
  let finishedWithError = false
  let streamError: string | undefined

  const onPart = (part: RuntimeStreamPart): void => {
    if (part.type === 'finish' && isErrorFinish((part as { finishReason?: unknown }).finishReason)) {
      finishedWithError = true
    }
    if (part.type === 'error') {
      const err = (part as { error?: unknown }).error
      streamError = err instanceof Error ? err.message : String(err ?? 'Agent execution failed')
    }
  }

  try {
    chatCtx = await runChatTurn({
      requestId: `cronjob-${job.id}-${runKey}`,
      messages: [userMessage],
      providerId: job.providerId,
      modelId: job.modelId,
      modeId: job.modeId,
      thinkingLevel: job.thinkingLevel,
      workspaceId: job.workspaceId,
      tp: 'cronjob',
      skipSnapshot: true,
    }, {
      onPart,
      notifyInbox: true,
    })
  } catch (err) {
    const finishedAt = Date.now()
    const message = err instanceof Error ? err.message : 'Cronjob execution failed'
    const lastResult: CronjobRunResult = {
      status: 'error',
      error: message,
      finishedAt,
      durationMs: finishedAt - startedAt,
    }
    const current = storage.getCronjobById(job.id) ?? job
    const updated: CronjobTask = {
      ...current,
      lastRunAt: startedAt,
      lastResult,
      updatedAt: finishedAt,
    }
    updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
    replaceCronjob(storage, updated)
    persistCronjobRun(storage, {
      jobId: job.id,
      timestamp: startedAt,
      title: toHistoryTitle(`Error: ${message}`, 'Error'),
      status: 'error',
      providerId: job.providerId,
      model: job.modelId,
    })
    emitCronjobChanged(job.id)
    const res: CronjobExecutionResult = { success: false, cronjob: updated, error: message }
    return { ...res, done: Promise.resolve(res) }
  }

  const startedChat = chatCtx
  activeRuns.set(runKey, {
    chatId: startedChat.chatId,
    jobId: job.id,
    timestamp: startedAt,
    title: 'Running…',
    status: 'running',
    providerId: job.providerId,
    model: job.modelId,
  })
  emitCronjobChanged(job.id)

  const done = (async (): Promise<CronjobExecutionResult> => {
    try {
      const completion = await startedChat.ended
      const messages = completion.message ? [userMessage, completion.message] : [userMessage]
      const output = truncateText(extractAssistantText(messages))
      const failed =
        completion.status === 'failed'
        || completion.status === 'cancelled'
        || Boolean(streamError)
        || finishedWithError
      const finishedAt = Date.now()
      const current = storage.getCronjobById(job.id) ?? job

      if (failed) {
        const errorMessage =
          completion.error
          ?? streamError
          ?? (completion.status === 'cancelled' ? 'Execution cancelled' : output || 'Cronjob execution failed')
        const lastResult: CronjobRunResult = {
          status: 'error',
          error: errorMessage,
          finishedAt,
          durationMs: finishedAt - startedAt,
        }
        const updated: CronjobTask = {
          ...current,
          lastRunAt: startedAt,
          lastResult,
          updatedAt: finishedAt,
        }
        updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
        replaceCronjob(storage, updated)
        persistCronjobRun(storage, {
          chatId: startedChat.chatId,
          jobId: job.id,
          timestamp: startedAt,
          title: toHistoryTitle(`Error: ${errorMessage}`, 'Error'),
          status: 'error',
          providerId: job.providerId,
          model: job.modelId,
        })
        return { success: false, cronjob: updated, error: errorMessage, chatId: startedChat.chatId }
      }

      const lastResult: CronjobRunResult = {
        status: 'success',
        output,
        finishedAt,
        durationMs: finishedAt - startedAt,
      }
      const updated: CronjobTask = {
        ...current,
        lastRunAt: startedAt,
        lastResult,
        updatedAt: finishedAt,
      }
      updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
      replaceCronjob(storage, updated)
      persistCronjobRun(storage, {
        chatId: startedChat.chatId,
        jobId: job.id,
        timestamp: startedAt,
        title: toHistoryTitle(output, 'Execution'),
        status: 'success',
        providerId: job.providerId,
        model: job.modelId,
      })
      return { success: true, cronjob: updated, chatId: startedChat.chatId }
    } catch (err) {
      const finishedAt = Date.now()
      const message = err instanceof Error ? err.message : 'Cronjob execution failed'
      const lastResult: CronjobRunResult = {
        status: 'error',
        error: message,
        finishedAt,
        durationMs: finishedAt - startedAt,
      }
      const current = storage.getCronjobById(job.id) ?? job
      const updated: CronjobTask = {
        ...current,
        lastRunAt: startedAt,
        lastResult,
        updatedAt: finishedAt,
      }
      updated.nextRunAt = computeNextRunAtForJob(updated, finishedAt)
      replaceCronjob(storage, updated)
      persistCronjobRun(storage, {
        chatId: startedChat.chatId,
        jobId: job.id,
        timestamp: startedAt,
        title: toHistoryTitle(`Error: ${message}`, 'Error'),
        status: 'error',
        providerId: job.providerId,
        model: job.modelId,
      })
      return { success: false, cronjob: updated, error: message, chatId: startedChat.chatId }
    } finally {
      activeRuns.delete(runKey)
      emitCronjobChanged(job.id)
      await getSessionManager().destroy(startedChat.chatId)
    }
  })()

  return { success: true, cronjob: job, chatId: startedChat.chatId, done }
}

export const executeCronjob = async (
  storage: CronjobStorage,
  id: number
): Promise<CronjobExecutionResult> => {
  const started = await startCronjobExecution(storage, id)
  if (!started.success) return { success: false, cronjob: started.cronjob, error: started.error }
  return started.done
}
