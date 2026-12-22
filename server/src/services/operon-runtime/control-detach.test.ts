import { describe, expect, it, vi } from 'vitest'
import type { HarnessSession } from 'operon-agents'
import { operonAgentControl } from './control.js'

const detach = (background: object, executionId?: string) => operonAgentControl(
  { background } as HarnessSession, 'tasks.detach', { toolCallId: 'call', executionId },
)

describe('moving an Operon tool to the background', () => {
  it('waits for the matching execution and forwards a rejection for retry', async () => {
    const requestDetach = vi.fn().mockResolvedValueOnce({ moved: false, reason: 'capacity' })
      .mockResolvedValueOnce({ moved: true, taskId: 'code-1' })
    await expect(detach({ requestDetach }, 'attempt')).resolves.toEqual({ moved: false, reason: 'capacity' })
    expect(requestDetach).toHaveBeenCalledWith('call', 'attempt')
    await expect(detach({ requestDetach }, 'attempt')).resolves.toEqual({ moved: true, taskId: 'code-1' })
  })

  it('requires the execution id and never issues an unscoped detach', async () => {
    const requestDetach = vi.fn()
    await expect(detach({ requestDetach })).rejects.toThrow('executionId')
    expect(requestDetach).not.toHaveBeenCalled()
  })
})

describe('Operon task output', () => {
  const snapshot = vi.fn(async () => ({ content: 'first', nextCursor: 'r:2:0' }))
  const read = vi.fn(async () => ({ content: 'next', nextCursor: 'r:3:0', followable: true, hasMore: true }))
  const outputSource = vi.fn(async () => ({ snapshot, read }))
  const output = (cursor?: unknown) => operonAgentControl(
    { background: { outputSource } } as unknown as HarnessSession, 'tasks.output', { taskId: 'code-1', cursor },
  )
  it('continues after the snapshot using exactly the saved cursor', async () => {
    await expect(output()).resolves.toEqual({ output: 'first', nextCursor: 'r:2:0', replace: true, hasMore: false })
    await expect(output('r:2:0')).resolves.toEqual({ output: 'next', nextCursor: 'r:3:0', replace: false, hasMore: true })
    expect(snapshot.mock.calls).toEqual([[16384]])
    expect(read.mock.calls).toEqual([['r:2:0', 16384]])
    expect(outputSource).toHaveBeenCalledWith('code-1')
  })
  it('rejects numeric cursors', async () => {
    await expect(output(0)).rejects.toThrow('cursor')
  })
})
