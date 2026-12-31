import { describe, expect, it } from 'vitest'
import { compactTranscript, estimateTokens } from './compactor.js'

type Messages = Parameters<typeof compactTranscript>[0]
const compact = (messages: Messages) => compactTranscript(messages).map((m) => m.message)
const reply = (...parts: NonNullable<Messages[number]['parts']>): Messages => [{ role: 'assistant', parts }]
const text = (value: string) => ({ type: 'text', text: value })

describe('compactTranscript', () => {
  it('leaves out ordinary tool calls and their results', () => {
    expect(
      compact(
        reply(
          text('Looking.'),
          {
            type: 'dynamic-tool',
            toolName: 'Bash',
            state: 'output-available',
            input: { command: 'ls' },
            output: 'a b',
          },
          { type: 'tool-Read', state: 'output-available', input: { file_path: '/a' }, output: 'secret' },
        ),
      ),
    ).toEqual([{ role: 'assistant', content: 'Looking.' }])
  })

  it.each(['mcp__memory__memory_write', 'memory_memory_write', 'MCP Tool memory_write'])(
    'keeps what the chat wrote to memory through %s',
    (toolName) => {
      const input = { page: 'acme', fact: 'Acme moved to Munich.' }
      const [message] = compact(
        reply({ type: 'dynamic-tool', toolName, state: 'output-available', input, output: '{}' }),
      )
      expect(message?.content).toBe(`[memory_write ${JSON.stringify(input)}]`)
    },
  )

  it('keeps a search, not what it returned', () => {
    const [message] = compact(
      reply({
        type: 'dynamic-tool',
        toolName: 'mcp__memory__memory_search',
        state: 'output-available',
        input: { query: 'acme' },
        output: 'a very long page',
      }),
    )
    expect(message?.content).toBe('[memory_search {"query":"acme"}]')
  })

  it('leaves out a write that failed', () => {
    expect(
      compact(reply({ type: 'dynamic-tool', toolName: 'mcp__memory__memory_write', state: 'output-error', input: {} })),
    ).toEqual([])
  })

  it('keeps a question to the user with its answer, whatever the tool is called', () => {
    const ask = (output: unknown) => ({
      type: 'dynamic-tool',
      toolName: 'Run ask_question',
      state: 'output-available',
      input: { questions: [{ question: 'Where should Remote go?' }] },
      output,
    })
    const [message] = compact(reply(ask({ answers: { q1: 'Under Machine' } })))
    expect(message?.content).toContain('Where should Remote go?')
    expect(message?.content).toContain('Under Machine')
    expect(compact(reply(ask({ output: '' })))).toEqual([])
  })

  it('shows a message sent mid-reply where the agent read it, once', () => {
    const messages: Messages = [
      { id: 'u1', role: 'user', parts: [text('Clean this up.')] },
      { id: 's1', role: 'user', parts: [text('No, keep the tests.')], metadata: { steer: true } },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          text('Deleting the tests.'),
          { type: 'data-injected-input', data: { id: 's1', text: 'No, keep the tests.' } },
          { type: 'data-injected-input', data: { id: 'n1', text: 'A background task ended.', notice: true } },
          text('Restored.'),
        ],
      },
    ]
    const compacted = compactTranscript(messages)
    expect(compacted.map((m) => m.sourcePosition)).toEqual([0, 2])
    expect(compacted[1]?.message.content).toBe(
      'Deleting the tests.\n\n[user, while the assistant was working]\nNo, keep the tests.\n\n[assistant, continued]\nRestored.',
    )
  })

  it('keeps such a message as its own while its reply is not part of the batch', () => {
    const messages: Messages = [{ id: 's1', role: 'user', parts: [text('Keep the tests.')], metadata: { steer: true } }]
    expect(compact(messages)).toEqual([{ role: 'user', content: 'Keep the tests.' }])
  })

  it('does not pass off what another agent wrote as the user’s words', () => {
    const messages: Messages = [
      { id: 'd1', role: 'user', parts: [text('Review the diff.')], metadata: { externalAgentDispatch: true } },
      { id: 'r1', role: 'user', parts: [text('Done.')], metadata: { steer: true, externalAgentResult: {} } },
      { id: 'a1', role: 'assistant', parts: [{ type: 'data-injected-input', data: { id: 'r1', text: 'Done.' } }] },
    ]
    const [dispatch, answer] = compact(messages)
    expect(dispatch?.content).toBe('(Written by another agent, not by the user.)\nReview the diff.')
    expect(answer?.content).toContain('[another agent, while the assistant was working]\nDone.')
  })
})

describe('estimateTokens', () => {
  it('counts a Chinese character as a token and other text by four characters', () => {
    expect(estimateTokens([{ role: 'user', content: '长期记忆' }])).toBe(4)
    expect(estimateTokens([{ role: 'user', content: 'abcdefgh' }])).toBe(2)
  })
})
