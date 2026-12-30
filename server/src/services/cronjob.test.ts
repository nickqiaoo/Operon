import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasWorkflow } from '../types/canvas-workflow.js'
import type { CronjobExecutionHistoryItem, CronjobTask, CronjobUpsertInput } from '../types/cronjob.js'

const aiMocks = vi.hoisted(() => ({
  runChatTurn: vi.fn(),
  destroy: vi.fn(async () => undefined),
}))

vi.mock('./ai.js', () => ({
  runChatTurn: aiMocks.runChatTurn,
  getSessionManager: () => ({
    get: () => undefined,
    destroy: aiMocks.destroy,
  }),
}))

const {
  createCronjob,
  executeCronjob,
  getCronjobExecutionHistory,
  getRunningCronjobIds,
  startCronjobExecution,
  subscribeCronjobEvents,
  updateCronjob,
} = await import('./cronjob.js')

type CronjobStorage = Parameters<typeof createCronjob>[0]

const schedule: CronjobUpsertInput['schedule'] = {
  type: 'daily',
  time: '09:00',
  days: [1, 2, 3, 4, 5],
}

const workflow: CanvasWorkflow = {
  id: 7,
  name: 'Workspace workflow',
  workspaceId: 22,
  nodes: [],
  edges: [],
  createdAt: 1,
  updatedAt: 1,
}

const workflowInput: CronjobUpsertInput = {
  name: 'Workflow schedule',
  enabled: true,
  taskType: 'canvas-workflow',
  canvasWorkflowId: workflow.id,
  workspaceId: 11,
  schedule,
}

function createStorage(current?: CronjobTask) {
  let saved: CronjobTask | undefined = current
  const runs: CronjobExecutionHistoryItem[] = []
  const storage = new Proxy({} as CronjobStorage, {
    get: (_target, property) => {
      if (property === 'listCronjobs') return () => (saved ? [saved] : [])
      if (property === 'getCanvasWorkflow') {
        return (id: number) => (id === workflow.id ? workflow : null)
      }
      if (property === 'getCronjobById') {
        return (id: number) => (saved?.id === id ? saved : undefined)
      }
      if (property === 'upsertCronjob') {
        return (job: CronjobTask) => {
          saved = job
        }
      }
      if (property === 'addCronjobRun') {
        return (entry: CronjobExecutionHistoryItem) => {
          const idx = entry.chatId != null ? runs.findIndex((r) => r.chatId === entry.chatId) : -1
          if (idx >= 0) runs[idx] = entry
          else runs.unshift(entry)
        }
      }
      if (property === 'listCronjobRuns') {
        return (jobId: number) => runs.filter((r) => r.jobId === jobId)
      }
      throw new Error(`Unexpected storage call: ${String(property)}`)
    },
  })

  return { storage, getSaved: () => saved, runs }
}

it('leaves the legacy assistant schedule untouched on startup and subsequent ticks', async () => {
  const { startCronjobScheduler } = await import('./cronjob-scheduler.js')
  const legacy: CronjobTask = {
    id: 1,
    enabled: true,
    taskType: 'assistant',
    name: 'Heartbeat',
    providerId: 'fake',
    schedule,
    prompt: 'Check',
    createdAt: 1,
    updatedAt: 1,
    nextRunAt: Date.now() - 1000,
  }
  const { storage, getSaved } = createStorage(legacy)
  vi.useFakeTimers()
  const stop = startCronjobScheduler(storage)
  try {
    await vi.advanceTimersByTimeAsync(30000)
    expect(getSaved()).toBe(legacy)
    expect(getSaved()?.lastRunAt).toBeUndefined()
  } finally {
    stop()
    vi.useRealTimers()
  }
})

describe('canvas workflow cronjob workspace ownership', () => {
  it('uses the selected workflow workspace when creating a schedule', () => {
    const { storage, getSaved } = createStorage()

    const job = createCronjob(storage, workflowInput)

    expect(job.workspaceId).toBe(workflow.workspaceId)
    expect(getSaved()?.workspaceId).toBe(workflow.workspaceId)
  })

  it('repairs a stale workspace when updating an existing schedule', () => {
    const current: CronjobTask = {
      id: 3,
      name: 'Old schedule',
      enabled: true,
      taskType: 'canvas-workflow',
      canvasWorkflowId: workflow.id,
      workspaceId: 11,
      providerId: '',
      prompt: '',
      schedule,
      createdAt: 1,
      updatedAt: 1,
    }
    const { storage, getSaved } = createStorage(current)

    const job = updateCronjob(storage, current.id, workflowInput)

    expect(job?.workspaceId).toBe(workflow.workspaceId)
    expect(getSaved()?.workspaceId).toBe(workflow.workspaceId)
  })

  it('rejects a schedule that references a missing workflow', () => {
    const { storage } = createStorage()

    expect(() =>
      createCronjob(storage, {
        ...workflowInput,
        canvasWorkflowId: 999,
      }),
    ).toThrow('Canvas workflow not found: 999')
  })
})

describe('schedule activation', () => {
  it.each<CronjobUpsertInput>([
    { name: 'Chat', taskType: 'chat', providerId: 'operon', prompt: 'Check status', schedule },
    { name: 'Workflow', taskType: 'canvas-workflow', canvasWorkflowId: workflow.id, schedule },
  ])('preserves a paused $taskType schedule when editing', (input) => {
    const job = createCronjob(createStorage().storage, input)
    expect(job.enabled).toBe(true)

    const { storage } = createStorage({ ...job, enabled: false })
    const edited = updateCronjob(storage, job.id, { ...input, name: 'Renamed' })
    expect(edited?.enabled).toBe(false)
    expect(edited?.nextRunAt).toBeUndefined()
  })
})

describe('cronjob execution lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('passes the configured modeId verbatim, supports concurrent runs, and marks failed turns as error', async () => {
    const job: CronjobTask = {
      id: 42,
      name: 'Daily test patrol',
      enabled: false,
      taskType: 'chat',
      workspaceId: 11,
      providerId: 'custom',
      modelId: 'custom-qwencloud/qwen4-max-preview',
      modeId: 'manual',
      prompt: 'Run pnpm test',
      schedule,
      createdAt: 1,
      updatedAt: 1,
    }
    let resolveFirst!: (value: { status: 'failed'; error: string; message: undefined }) => void
    const firstEnded = new Promise<{ status: 'failed'; error: string; message: undefined }>((resolve) => {
      resolveFirst = resolve
    })
    let resolveSecond!: (value: {
      status: 'completed'
      message: { id: string; role: 'assistant'; parts: Array<{ type: 'text'; text: string }> }
    }) => void
    const secondEnded = new Promise<{
      status: 'completed'
      message: { id: string; role: 'assistant'; parts: Array<{ type: 'text'; text: string }> }
    }>((resolve) => {
      resolveSecond = resolve
    })
    aiMocks.runChatTurn
      .mockResolvedValueOnce({ chatId: 901, ended: firstEnded })
      .mockResolvedValueOnce({ chatId: 902, ended: secondEnded })

    const { storage, getSaved, runs } = createStorage(job)
    const events: Array<{ jobId: number; runningJobIds: number[] }> = []
    const unsub = subscribeCronjobEvents((ev) => events.push({ jobId: ev.jobId, runningJobIds: [...ev.runningJobIds] }))
    try {
      const first = await startCronjobExecution(storage, job.id)
      const second = await startCronjobExecution(storage, job.id)

      expect(first.success).toBe(true)
      expect(first.chatId).toBe(901)
      expect(second.success).toBe(true)
      expect(second.chatId).toBe(902)
      expect(getRunningCronjobIds()).toEqual([42])
      expect(events.some((ev) => ev.jobId === 42 && ev.runningJobIds.includes(42))).toBe(true)
      expect(aiMocks.runChatTurn).toHaveBeenCalledTimes(2)
      expect(aiMocks.runChatTurn).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ providerId: 'custom', modeId: 'manual' }),
        expect.objectContaining({ notifyInbox: true }),
      )

      // Both concurrent background runs appear live in execution history.
      const liveHistory = getCronjobExecutionHistory(storage, job.id)
      expect(liveHistory.map((item) => ({ chatId: item.chatId, status: item.status }))).toEqual(
        expect.arrayContaining([
          { chatId: 901, status: 'running' },
          { chatId: 902, status: 'running' },
        ]),
      )

      resolveFirst({ status: 'failed', error: '404 model not found', message: undefined })
      const firstResult = await first.done
      expect(firstResult.success).toBe(false)
      expect(firstResult.error).toBe('404 model not found')
      expect(getSaved()?.lastResult?.status).toBe('error')
      expect(getSaved()?.lastResult?.error).toBe('404 model not found')
      expect(runs.find((r) => r.chatId === 901)).toMatchObject({
        chatId: 901,
        status: 'error',
        title: 'Error: 404 model not found',
      })
      expect(aiMocks.destroy).toHaveBeenCalledWith(901)

      // Second run is still visible as running until it settles.
      expect(getRunningCronjobIds()).toEqual([42])
      expect(getCronjobExecutionHistory(storage, job.id).some((r) => r.chatId === 902 && r.status === 'running')).toBe(
        true,
      )

      resolveSecond({
        status: 'completed',
        message: { id: 'a2', role: 'assistant', parts: [{ type: 'text', text: 'Second run ok' }] },
      })
      const secondResult = await second.done
      expect(secondResult.success).toBe(true)
      expect(runs.find((r) => r.chatId === 902)).toMatchObject({
        chatId: 902,
        status: 'success',
        title: 'Second run ok',
      })
      expect(getRunningCronjobIds()).toEqual([])
      expect(events.at(-1)).toEqual({ jobId: 42, runningJobIds: [] })
      expect(aiMocks.destroy).toHaveBeenCalledWith(902)
    } finally {
      unsub()
    }
  })

  it('records successful assistant output when executeCronjob completes', async () => {
    const job: CronjobTask = {
      id: 43,
      name: 'Health check',
      enabled: true,
      taskType: 'chat',
      workspaceId: 11,
      providerId: 'custom',
      modelId: 'openai/gpt-5',
      modeId: 'auto',
      prompt: 'Check status',
      schedule,
      createdAt: 1,
      updatedAt: 1,
    }
    aiMocks.runChatTurn.mockResolvedValueOnce({
      chatId: 902,
      ended: Promise.resolve({
        status: 'completed',
        message: { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'All tests passed.' }] },
      }),
    })

    const { storage, getSaved, runs } = createStorage(job)
    const result = await executeCronjob(storage, job.id)

    expect(result.success).toBe(true)
    expect(getSaved()?.lastResult?.status).toBe('success')
    expect(getSaved()?.lastResult?.output).toBe('All tests passed.')
    expect(runs[0]).toMatchObject({
      chatId: 902,
      status: 'success',
      title: 'All tests passed.',
      model: 'openai/gpt-5',
    })
  })
})
