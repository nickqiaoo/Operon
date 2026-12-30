import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import { backgroundRunFolds, isAutomatedUserMessage } from './automated-turn'

const user = (text: string, metadata?: Record<string, unknown>): UIMessage => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text }],
  ...(metadata ? { metadata } : {}),
})

describe('isAutomatedUserMessage', () => {
  it('flags a background task settling', () => {
    const text =
      '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "build" completed (exit code 0)</summary>\n</task-notification>'
    expect(isAutomatedUserMessage(user(text))).toBe(true)
  })

  it('flags a Monitor event', () => {
    const text =
      '<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "ci"</summary>\n<event>Vitest (App): failure</event>\n</task-notification>'
    expect(isAutomatedUserMessage(user(text))).toBe(true)
  })

  it('leaves what the user typed alone', () => {
    expect(isAutomatedUserMessage(user('ship it'))).toBe(false)
  })

  it('flags a runtime steer notice', () => {
    const text =
      '<background-task-done taskId="b1" toolCallId="c1">\n[system: automated event, NOT a message from the user.]\nbash: build completed (exit code 0).\n</background-task-done>'
    expect(isAutomatedUserMessage(user(text))).toBe(true)
  })

  it('leaves a prompt that only mentions a steer tag alone', () => {
    // An external agent's task brief: it talks about the markers, it is not one.
    const text =
      'Strip system-injected messages that start with `<task-notification>` or `<background-task-done` before indexing.\nAlso check `<extension-message` and `<external-message`.'
    expect(isAutomatedUserMessage(user(text))).toBe(false)
  })

  it('leaves a steer (a follow-up the user typed mid-turn) alone', () => {
    const text = '<task-notification>\n<summary>Monitor event: "ci"</summary>\n</task-notification>'
    expect(isAutomatedUserMessage(user(text, { steer: true }))).toBe(false)
  })

  it('ignores assistant messages', () => {
    expect(
      isAutomatedUserMessage({
        id: 'a1',
        role: 'assistant',
        parts: [{ type: 'text', text: '<task-notification></task-notification>' }],
      }),
    ).toBe(false)
  })
})

describe('automatedTrigger', () => {
  it('gives a teammate message no rail', async () => {
    const { automatedTrigger } = await import('./automated-turn')
    expect(automatedTrigger(user('PONG-OK', { peer: { from: 'ping' } }))).toBe('silent')
  })

  it('hangs the rail off a background notice', async () => {
    const { automatedTrigger } = await import('./automated-turn')
    const text = '<task-notification>\n<summary>Monitor event: "ci"</summary>\n<event>ok</event>\n</task-notification>'
    expect(automatedTrigger(user(text))).toBe('notice')
  })
})

describe('backgroundRunFolds', () => {
  const notice =
    '<background-task-done taskId="b1" toolCallId="c1">\nbash: build completed (exit code 0).\n</background-task-done>'
  const msg = (role: UIMessage['role'], text: string): UIMessage => ({
    id: text,
    role,
    parts: [{ type: 'text', text }],
  })
  // u = the user typed, n = a notice woke the agent, a = a reply.
  const transcript = (shape: string) =>
    shape
      .split(' ')
      .map((kind, i) =>
        kind === 'a' ? msg('assistant', `a${i}`) : msg('user', kind === 'n' ? `${notice}\n${i}` : `typed ${i}`),
      )

  it('keeps the last round of a run that ends the conversation in view', () => {
    //                          0 1 2 3 4 5 6 7
    expect(backgroundRunFolds(transcript('u a n a n a n a'))).toEqual([{ start: 2, end: 6, rounds: 2 }])
  })

  it('folds the whole run once the user has spoken after it', () => {
    //                          0 1 2 3 4 5 6 7 8 9
    expect(backgroundRunFolds(transcript('n a n a u a n a n a'))).toEqual([
      { start: 0, end: 4, rounds: 2 },
      { start: 6, end: 8, rounds: 1 },
    ])
  })

  it('leaves a lone notice round alone', () => {
    expect(backgroundRunFolds(transcript('u a n a u a'))).toEqual([])
    expect(backgroundRunFolds(transcript('u a n a'))).toEqual([])
  })
})
