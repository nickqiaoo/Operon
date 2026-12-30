import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginChatTurn, emitChatTurnFinished, type ChatTurnFinished } from './chat-turn-lifecycle.js'
import { startCodexPromptSuggestions } from './codex-prompt-suggestions.js'

let stop = () => {}
afterEach(() => stop())

function fixture(options: { enabled?: boolean; viewers?: boolean; kind?: string; providerId?: string } = {}) {
  const state = { enabled: options.enabled ?? true }
  const suggestPrompt = vi.fn(async (_signal?: AbortSignal): Promise<string | null> => 'run the tests')
  const publish = vi.fn()
  stop = startCodexPromptSuggestions({
    enabled: () => state.enabled,
    hasViewers: () => options.viewers ?? true,
    chatKind: () => options.kind ?? 'chat',
    session: () => ({ providerId: options.providerId ?? 'codex', runtime: { suggestPrompt } }),
    publish,
  })
  return { state, suggestPrompt, publish }
}

function runTurn(chatId: number, turnId = 't1', status: ChatTurnFinished['status'] = 'completed') {
  beginChatTurn(chatId, turnId)
  emitChatTurnFinished({ chatId, turnId, status })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Codex prompt suggestions', () => {
  it('publishes a guess after a completed reply', async () => {
    const { publish } = fixture()
    runTurn(901)
    await settle()
    expect(publish).toHaveBeenCalledWith(901, 'run the tests')
  })

  it.each([
    ['the switch is off', { enabled: false }],
    ['no client is connected', { viewers: false }],
    ['the chat is a scheduled run', { kind: 'cronjob' }],
    ['the chat is a sub-agent', { kind: 'subagent' }],
    ['the chat is another provider', { providerId: 'claude-code' }],
  ])('asks nothing when %s', async (_case, options) => {
    const { suggestPrompt } = fixture(options)
    runTurn(902)
    await settle()
    expect(suggestPrompt).not.toHaveBeenCalled()
  })

  it.each(['failed', 'cancelled'] as const)('asks nothing after a %s reply', async (status) => {
    const { suggestPrompt } = fixture()
    runTurn(903, 't1', status)
    await settle()
    expect(suggestPrompt).not.toHaveBeenCalled()
  })

  it('cancels a guess when the next turn starts', async () => {
    const { suggestPrompt, publish } = fixture()
    let release = (_text: string) => {}
    suggestPrompt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    runTurn(904)
    beginChatTurn(904, 't2')
    expect(suggestPrompt.mock.calls[0][0]?.aborted).toBe(true)
    release('stale')
    await settle()
    expect(publish).not.toHaveBeenCalled()
    emitChatTurnFinished({ chatId: 904, turnId: 't2', status: 'failed' })
  })

  it('drops a guess the user switched off while it was being made', async () => {
    const { state, suggestPrompt, publish } = fixture()
    suggestPrompt.mockImplementationOnce(async () => {
      state.enabled = false
      return 'unwanted'
    })
    runTurn(905)
    await settle()
    expect(publish).not.toHaveBeenCalled()
  })
})
