import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import type { ReactNode } from 'react'
import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { extractReviewing } from '../../utils/chatMetadata'
import { ToolReviewContext } from '../tool-review-context'
import { ChatWaitingIndicator } from '../ChatWaitingIndicator'
import { CompactToolCall } from './CompactToolCall'
import { ToolCallGroup } from './ToolCallGroup'

const allow = async () => true
const html = (node: ReactNode, ids: string[] = []) =>
  renderToStaticMarkup(
    <IntlProvider locale="en">
      <ToolReviewContext.Provider value={new Set(ids)}>{node}</ToolReviewContext.Provider>
    </IntlProvider>,
  )
const bash = (toolCallId: string, state: string) => ({
  type: 'dynamic-tool',
  toolName: 'Bash',
  toolCallId,
  state,
  input: { command: 'make' },
})
const row = (state: string) => (
  <CompactToolCall toolPart={bash('a', state)} messageId="m" partIndex={0} onPermissionDecide={allow} />
)

describe('a tool call under Auto review', () => {
  it('says so on its row, only while it has not settled', () => {
    expect(html(row('input-streaming'), ['a'])).toContain('Reviewing')
    expect(html(row('input-streaming'), ['b'])).not.toContain('Reviewing')
    expect(html(row('output-available'), ['a'])).not.toContain('Reviewing')
    expect(html(row('approval-requested'), ['a'])).not.toContain('Reviewing')
  })

  it('says so on the folded group it is in', () => {
    const parts = [bash('a', 'output-available'), bash('b', 'input-streaming')] as unknown as UIMessage['parts']
    const group = (
      <ToolCallGroup
        parts={parts}
        partIndices={[0, 1]}
        messageId="m"
        renderProgram={() => null}
        onPermissionDecide={allow}
      />
    )
    expect(html(group, ['b'])).toContain('Reviewing')
    expect(html(group, ['a'])).not.toContain('Reviewing')
  })

  it('reads the ids off the streaming reply only', () => {
    const message = (role: string, reviewing: unknown) =>
      ({ id: 'm', role, parts: [], metadata: { reviewing } }) as unknown as UIMessage
    expect(extractReviewing(message('assistant', ['a', 1, 'b']))).toEqual(['a', 'b'])
    expect(extractReviewing(message('user', ['a']))).toEqual([])
    expect(extractReviewing(message('assistant', 'a'))).toEqual([])
    expect(extractReviewing(undefined)).toEqual([])
  })
})

describe('ChatWaitingIndicator', () => {
  it('names the review instead of claiming work', () => {
    expect(html(<ChatWaitingIndicator active reviewing />)).toContain('Reviewing action')
    expect(html(<ChatWaitingIndicator active />)).toContain('Working')
  })
})
