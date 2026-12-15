import type { UIMessage } from 'ai'
import { expect, it } from 'vitest'
import { botMessages } from './bot-messages'

const tool = { type: 'dynamic-tool', toolName: 'helper_start', toolCallId: 'call', input: {} } as const
const reply = (...parts: UIMessage['parts']): UIMessage => ({ role: 'assistant', id: 'answer', parts })

it('keeps the private reply and user text without exposing the intermediate work', () => {
  const user: UIMessage = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Check' }] }
  const answer = reply(
    { type: 'reasoning', text: 'thinking' },
    { type: 'text', text: 'Looking' },
    { ...tool, state: 'output-available', output: 'task' },
    { type: 'text', text: 'Progress', providerMetadata: { runtime: { phase: 'commentary' } } },
    { type: 'text', text: 'Done' },
  )
  expect(botMessages([user, answer])).toEqual([
    { ...user, botBubble: 'desktop' },
    { ...answer, botBubble: 'desktop', parts: [answer.parts[4]] },
  ])
  expect(answer.parts).toHaveLength(5)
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
