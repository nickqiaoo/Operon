import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { createHarness, createModelManager, type Harness } from 'operon-agents'
import type { RuntimeStreamPart } from '@operon/agent-runtime'

const captured = vi.hoisted(() => ({
  turns: [] as RuntimeStreamPart[][],
  persisted: [] as UIMessage[],
}))

vi.mock('../ai/state.js', () => ({
  getChatStorage: () => ({ findChatBySessionId: () => ({ id: 42, tp: 'chat', model: 'faux' }) }),
  getNotificationStorage: () => null,
}))
vi.mock('../ai/persistence.js', () => ({
  persistInjectedUserMessage: (_chatId: number, message: UIMessage) => {
    captured.persisted.push(message)
    return { success: true }
  },
}))
vi.mock('../notification-service.js', () => ({ notify: () => undefined }))
vi.mock('../ai/message-utils.js', () => ({ replySnippet: () => undefined }))
vi.mock('../ai/chat-flow.js', () => ({
  runChatTurn: async (_payload: unknown, options: { output: AsyncIterable<RuntimeStreamPart> }) => {
    const parts: RuntimeStreamPart[] = []
    captured.turns.push(parts)
    for await (const part of options.output) parts.push(part)
    return { ended: Promise.resolve({ status: 'completed', message: undefined }) }
  },
}))

const { observeSession, unobserveSession } = await import('./passive-observer.js')
const { OperonRuntimeSession } = await import('./session.js')

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

let harness: Harness | undefined
let workDir: string | undefined

afterEach(async () => {
  captured.turns = []
  captured.persisted = []
  await harness?.close()
  harness = undefined
  if (workDir) {
    await rm(workDir, { recursive: true, force: true })
    workDir = undefined
  }
})

async function openPassiveSession() {
  const handle = fauxProvider()
  const runtime = createModelManager({ builtins: false })
  runtime.models.setProvider(handle.provider)
  const toolStarted = deferred()
  const releaseTool = deferred()
  workDir = mkdtempSync(path.join(tmpdir(), 'operon-passive-steer-'))
  harness = createHarness({
    config: {
      defaults: { model: `${handle.provider.id}/${handle.getModel().id}`, permission: { mode: 'yolo' } },
      workDir,
    },
    modelManager: runtime,
    extensions: [
      {
        id: 'wait-tool',
        session(api) {
          api.registerTool({
            name: 'Wait',
            description: 'Hold the step open until released.',
            parameters: { type: 'object', properties: {} },
            execute: async () => {
              toolStarted.resolve()
              await releaseTool.promise
              return 'tool done'
            },
          })
        },
      },
    ],
  })
  const native = await harness.sessions.create()
  observeSession(native)
  const runtimeSession = new OperonRuntimeSession(native, 'faux', 'yolo')
  return { handle, native, runtimeSession, toolStarted, releaseTool }
}

describe('steering a passive Operon turn', () => {
  it('emits injected-input markers in place and does not duplicate-persist the steers', async () => {
    const { handle, native, runtimeSession, toolStarted, releaseTool } = await openPassiveSession()
    let secondRequest = ''
    handle.setResponses([
      fauxAssistantMessage([fauxText('Checking CI'), fauxToolCall('Wait', {})], { stopReason: 'toolUse' }),
      (context) => {
        secondRequest = JSON.stringify(context.messages)
        return fauxAssistantMessage('Got it, skipping the rest.', { stopReason: 'stop' })
      },
    ])

    // Start a turn directly on the harness (as a monitor/background wake does, without runTurn).
    const run = native.prompt('CI check failed')
    await toolStarted.promise

    await runtimeSession.steer('Skip passing tests', { id: 'client-steer-1' })
    await runtimeSession.steer('Did you get that?', { id: 'client-steer-2' })

    releaseTool.resolve()
    await run
    await new Promise((r) => setTimeout(r, 20))
    unobserveSession(native.id)

    expect(secondRequest).toContain('Skip passing tests')
    expect(secondRequest).toContain('Did you get that?')

    expect(captured.turns).toHaveLength(1)
    const parts = captured.turns[0]!
    const markers = parts.filter((part) => part.type === 'injected-input')
    expect(markers).toEqual([
      { type: 'injected-input', id: 'client-steer-1', text: 'Skip passing tests' },
      { type: 'injected-input', id: 'client-steer-2', text: 'Did you get that?' },
    ])

    const toolResultIndex = parts.findIndex((part) => part.type === 'tool-result')
    const firstMarkerIndex = parts.findIndex((part) => part.type === 'injected-input')
    const replyIndex = parts.findIndex((part) => part.type === 'text-delta' && part.text.includes('Got it'))
    expect(firstMarkerIndex).toBeGreaterThan(toolResultIndex)
    expect(firstMarkerIndex).toBeLessThan(replyIndex)

    // Only the initial prompt that woke the passive turn is persisted by the observer;
    // the two user steers were already persisted by `injectIntoChat`.
    const persistedTexts = captured.persisted.map((m) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''))
    expect(persistedTexts).toEqual(['CI check failed'])
  })

  it('does not duplicate-persist a tracked follow-up that wakes the next passive turn', async () => {
    const { handle, native, runtimeSession, toolStarted, releaseTool } = await openPassiveSession()
    handle.setResponses([
      fauxAssistantMessage([fauxToolCall('Wait', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage('First turn done.', { stopReason: 'stop' }),
      fauxAssistantMessage('Follow-up done.', { stopReason: 'stop' }),
    ])

    const run = native.prompt('Wake up')
    await toolStarted.promise

    await runtimeSession.followup('Run only the failed spec next', { id: 'client-followup-1' })
    releaseTool.resolve()
    await run
    await native.whenIdle()
    await new Promise((r) => setTimeout(r, 20))
    unobserveSession(native.id)

    // Passive observer only persists the untracked wake prompt, never the tracked follow-up.
    const persistedTexts = captured.persisted.map((m) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''))
    expect(persistedTexts).toEqual(['Wake up'])
  })

  it('interrupts a turn the agent started itself', async () => {
    const { handle, native, runtimeSession, toolStarted, releaseTool } = await openPassiveSession()
    let secondRequest = ''
    handle.setResponses([
      fauxAssistantMessage([fauxText('Checking CI'), fauxToolCall('Wait', {})], { stopReason: 'toolUse' }),
      (context) => {
        secondRequest = JSON.stringify(context.messages)
        return fauxAssistantMessage('Switching.', { stopReason: 'stop' })
      },
    ])
    const run = native.prompt('CI check failed')
    await toolStarted.promise
    await runtimeSession.steer('Do this instead', { id: 'client-steer-1' })
    expect(await runtimeSession.sendSteerNow('client-steer-1')).toBe(true)
    releaseTool.resolve()
    await run
    await vi.waitFor(() => expect(captured.turns).toHaveLength(2))
    await native.whenIdle()

    expect(secondRequest).toContain('Do this instead')
    expect(captured.turns[1]).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'Switching.' }))
    // The row it was saved as stands; the wake must not write it again.
    expect(captured.persisted.filter((message) => JSON.stringify(message).includes('Do this instead'))).toEqual([])
    expect(await runtimeSession.sendSteerNow('client-steer-1')).toBe(false)

    unobserveSession(native.id)
  })

  it('does not send later what a stop has dropped', async () => {
    const { handle, native, runtimeSession, toolStarted, releaseTool } = await openPassiveSession()
    handle.setResponses([fauxAssistantMessage([fauxToolCall('Wait', {})], { stopReason: 'toolUse' })])
    const run = native.prompt('CI check failed')
    await toolStarted.promise
    await runtimeSession.steer('Too late', { id: 'client-steer-1' })
    runtimeSession.abort()
    releaseTool.resolve()
    await run
    await native.whenIdle()
    expect(await runtimeSession.sendSteerNow('client-steer-1')).toBe(false)
    unobserveSession(native.id)
  })
})
