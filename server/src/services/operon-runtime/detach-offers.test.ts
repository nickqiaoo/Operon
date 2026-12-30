import { expect, it, vi } from 'vitest'
import type { AgentEvent, HarnessSession } from 'operon-agents'
import { moveToBackground } from './detach-offers.js'
import { OperonStreamMapper } from './message-mapper.js'

const event = (partial: Record<string, unknown>) =>
  ({ address: 'main', eventId: 'e', ...partial }) as unknown as AgentEvent

it('moves the run it was offered, and nothing once the call has answered', async () => {
  const requestDetach = vi.fn(async () => ({ moved: true }))
  const session = { background: { requestDetach } } as unknown as HarnessSession
  const mapper = new OperonStreamMapper(undefined, session)
  const offered = (executionId: string) =>
    mapper.map(event({ type: 'tool.detachable', toolCallId: 'call', toolName: 'Bash', executionId }))

  expect(await moveToBackground(session, 'call')).toBe(false)
  offered('run-1')
  expect(await moveToBackground(session, 'call')).toBe(true)
  // The call paused and ran again under the same id.
  offered('run-2')
  await moveToBackground(session, 'call')
  expect(requestDetach.mock.calls).toEqual([
    ['call', 'run-1'],
    ['call', 'run-2'],
  ])

  mapper.map(
    event({ type: 'tool.result', toolCallId: 'call', toolName: 'Bash', isError: false, result: { content: [] } }),
  )
  expect(await moveToBackground(session, 'call')).toBe(false)
  offered('run-3')
  mapper.map(event({ type: 'turn.ended' }))
  expect(await moveToBackground(session, 'call')).toBe(false)
  expect(requestDetach).toHaveBeenCalledTimes(2)
})
