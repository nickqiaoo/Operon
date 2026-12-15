import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getChatMeta: vi.fn(), specNotice: vi.fn(), runChatTurn: vi.fn() }))

vi.mock('../ai/chat-flow.js', () => ({ runChatTurn: mocks.runChatTurn }))
vi.mock('../ai/state.js', () => ({
  getChatHistoryService: () => ({ getChatMeta: mocks.getChatMeta }),
  getChatStorage: () => ({ coordinators: {} }),
}))
vi.mock('../coordinator/lifecycle.js', () => ({ coordinatorInbox: () => ({ specNotice: mocks.specNotice }) }))
vi.mock('../ai/chat-turn-lifecycle.js', () => ({ waitForChatTurnIdle: async () => true }))
vi.mock('./store.js', () => ({ readRunResult: vi.fn() }))

import { deliverChatNotice, setAssistantSpecNoticeSink } from './completion.js'

describe('deliverChatNotice', () => {
  afterEach(() => {
    setAssistantSpecNoticeSink(undefined)
    vi.clearAllMocks()
  })

  it("hands a notice for the assistant's spec to the assistant, and runs no turn", async () => {
    mocks.getChatMeta.mockReturnValue({ metadata: { assistantSpec: { projectId: 5 } } })
    const sink = vi.fn()
    setAssistantSpecNoticeSink(sink)
    expect(await deliverChatNotice(40, 'design ready', {}, 'r1')).toBe(true)
    expect(sink).toHaveBeenCalledWith({ projectId: 5, text: 'design ready' })
    expect(mocks.runChatTurn).not.toHaveBeenCalled()
  })

  it('delivers bot spec notices to its durable inbox without falling back to the personal assistant', async () => {
    mocks.getChatMeta.mockReturnValue({ metadata: { assistantSpec: { projectId: 5, botChatId: 23 } } })
    mocks.specNotice.mockReturnValueOnce(true).mockReturnValueOnce(false)
    const sink = vi.fn()
    setAssistantSpecNoticeSink(sink)
    expect(await deliverChatNotice(40, 'design ready', {}, 'r1')).toBe(true)
    expect(mocks.specNotice).toHaveBeenCalledWith(40, 23, 'r1', 'design ready')
    expect(await deliverChatNotice(40, 'question', {}, 'r2')).toBe(false)
    expect(sink).not.toHaveBeenCalled()
    expect(mocks.runChatTurn).not.toHaveBeenCalled()
  })

  it('reports it undelivered when the assistant is not running', async () => {
    mocks.getChatMeta.mockReturnValue({ metadata: { assistantSpec: { projectId: 5 } } })
    expect(await deliverChatNotice(40, 'design ready', {}, 'r1')).toBe(false)
    expect(mocks.runChatTurn).not.toHaveBeenCalled()
  })

  it('still runs a turn in an ordinary conversation', async () => {
    mocks.getChatMeta.mockReturnValue({ providerId: 'codex', metadata: {} })
    mocks.runChatTurn.mockResolvedValue({ chatId: 41, ended: Promise.resolve({ status: 'completed' }) })
    const sink = vi.fn()
    setAssistantSpecNoticeSink(sink)
    expect(await deliverChatNotice(41, 'design ready', {}, 'r1')).toBe(true)
    expect(mocks.runChatTurn).toHaveBeenCalledTimes(1)
    expect(sink).not.toHaveBeenCalled()
  })
})
