import type { UIMessage } from 'ai'
import { expect, it } from 'vitest'
import { botMessages } from './bot-messages'

const tool = { type: 'dynamic-tool', toolName: 'helper_start', toolCallId: 'call', input: {} } as const
const reply = (...parts: UIMessage['parts']): UIMessage => ({ role: 'assistant', id: 'answer', parts })

it('keeps all user-facing text in order without exposing tools or reasoning', () => {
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
    { ...answer, botBubble: 'desktop', botProgress: false, parts: [answer.parts[1], answer.parts[3], answer.parts[4], answer.parts[6]] },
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
