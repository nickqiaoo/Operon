import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import { extractDetachable } from '../../utils/chatMetadata'
import { movedToBackground, ToolDetachContext } from '../tool-detach-context'
import { CompactToolCall } from './CompactToolCall'
import { segmentMessageParts } from './segmentParts'

const bash = (toolCallId: string) => ({
  type: 'dynamic-tool',
  toolName: 'Bash',
  toolCallId,
  state: 'output-available',
  input: { command: 'make' },
  output: 'line 1',
})
const row = (ids: string[]) =>
  renderToStaticMarkup(
    <IntlProvider locale="en">
      <ToolDetachContext.Provider value={new Set(ids)}>
        <CompactToolCall toolPart={bash('a')} messageId="m" partIndex={0} onPermissionDecide={async () => true} />
      </ToolDetachContext.Provider>
    </IntlProvider>,
  )

describe('a tool call that can be moved to the background', () => {
  it('reads as running though it has streamed output', () => {
    expect(row(['a'])).toContain('data-status="running"')
    expect(row(['b'])).not.toContain('data-status="running"')
  })

  it('keeps its own row instead of folding into a group', () => {
    const parts = ['a', 'b', 'c'].map(bash) as unknown as UIMessage['parts']
    expect(segmentMessageParts(parts, new Set(), -1, new Set(['b']))).toEqual([
      { type: 'tool-group', partIndices: [0] },
      { type: 'single', partIndex: 1 },
      { type: 'tool-group', partIndices: [2] },
    ])
  })

  it('reads the ids off the streaming reply', () => {
    const message = {
      id: 'm',
      role: 'assistant',
      parts: [],
      metadata: { detachable: ['a', 1] },
    } as unknown as UIMessage
    expect(extractDetachable(message)).toEqual(['a'])
  })
})

describe('movedToBackground', () => {
  it('knows the engine answers, not output that mentions them', () => {
    expect(movedToBackground('Moved to background task bash-1 by the user.\nmore')).toBe(true)
    expect(
      movedToBackground(
        'Command still running after 2 minutes; moved to background task bash-1. It was not stopped.\n',
      ),
    ).toBe(true)
    expect(movedToBackground('log: Moved to background task bash-1.')).toBe(false)
    expect(movedToBackground({ stdout: '' })).toBe(false)
  })
})
