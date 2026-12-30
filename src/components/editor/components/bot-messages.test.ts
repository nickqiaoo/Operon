import type { UIMessage } from 'ai'
import { expect, it } from 'vitest'
import { botMessages } from './bot-messages'

const tool = { type: 'dynamic-tool', toolName: 'helper_start', toolCallId: 'call', input: {} } as const
const reply = (...parts: UIMessage['parts']): UIMessage => ({ role: 'assistant', id: 'answer', parts })

it('shows only the final answer without modifying the source transcript', () => {
  const user: UIMessage = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Check' }] }
  const answer = reply(
    { type: 'reasoning', text: 'thinking' },
    { type: 'text', text: 'Looking' },
    { ...tool, state: 'output-available', output: 'task' },
    { type: 'text', text: 'Progress', providerMetadata: { runtime: { phase: 'commentary' } } },
    { type: 'text', text: 'First result', providerMetadata: { runtime: { phase: 'partial_answer' } } },
    { type: 'text', text: 'Discarded', providerMetadata: { runtime: { superseded: true } } },
    { type: 'text', text: 'Done', providerMetadata: { runtime: { phase: 'final_answer' } } },
  )
  expect(botMessages([user, answer])).toEqual([
    { ...user, botBubble: 'desktop' },
    { ...answer, botBubble: 'desktop', parts: [answer.parts[6]] },
  ])
  expect(answer.parts).toHaveLength(7)
  expect(botMessages([reply({ ...tool, state: 'input-available' })])).toEqual([])
})

it('keeps approvals and follow-ups actionable while hiding automated notices', () => {
  const approval = reply(
    { type: 'data-approval-options', data: { approvalId: 'a', options: [] } },
    { ...tool, state: 'approval-requested', approval: { id: 'a' } },
    { type: 'data-injected-input', data: { id: 'u', text: 'Follow-up' } },
    { type: 'data-injected-input', data: { id: 'n', text: 'Internal', notice: true } },
  )
  expect(botMessages([approval])[0].parts).toEqual(approval.parts.slice(0, 3))
})

it('waits for an unlabelled turn to finish and skips pre-tool text', () => {
  const progress = { type: 'text', text: 'Checking', state: 'done' } as const
  const result = { type: 'text', text: 'Done' } as const
  const call = { ...tool, state: 'output-available', output: 'ok' } as const
  expect(botMessages([reply(progress)], 'desktop', true)).toEqual([])
  expect(botMessages([reply(progress, call)])).toEqual([])
  expect(botMessages([reply(progress, call, result)])[0].parts).toEqual([result])
  expect(botMessages([reply(result)])[0].parts).toEqual([result])
})

it('shows every sent message at once and nothing the Bot wrote for itself', () => {
  const sent = (text: string) =>
    ({ type: 'text', text, state: 'done', providerMetadata: { operon: { sent: true } } }) as const
  const call = { ...tool, state: 'output-available', output: 'ok' } as const
  const turn = reply(sent('On it'), call, { type: 'reasoning', text: 'private' }, sent('Done'), call)
  for (const generating of [true, false]) {
    expect(botMessages([turn], 'desktop', generating)[0].parts).toEqual([turn.parts[0], turn.parts[3]])
  }
  expect(botMessages([reply({ type: 'reasoning', text: 'Nothing to say' })])).toEqual([])
})

it('keeps interactive questions when ordinary commentary is hidden', () => {
  const question: UIMessage['parts'][number] = {
    type: 'text',
    text: 'Which one?',
    providerMetadata: {
      runtime: { phase: 'commentary', questions: [{ title: 'Which one?' }] },
    },
  }
  expect(botMessages([reply(question)], 'phone', true)[0].parts).toEqual([question])
})

it('chooses the last complete text by position even if an earlier block was labelled final', () => {
  const earlier = { type: 'text', text: 'Starting', providerMetadata: { runtime: { phase: 'final_answer' } } } as const
  const result = { type: 'text', text: 'First paragraph.\n\nSecond paragraph.' } as const
  const turn = reply(
    earlier,
    result,
    { type: 'text', text: ' ' },
    { type: 'text', text: 'Discarded', providerMetadata: { runtime: { superseded: true } } },
  )
  expect(botMessages([turn], 'desktop', true)).toEqual([])
  expect(botMessages([turn])[0].parts).toEqual([result])
})
