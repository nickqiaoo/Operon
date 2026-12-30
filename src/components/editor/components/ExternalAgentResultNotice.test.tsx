// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  externalAgentResultMessage,
  type ExternalAgentResultFields,
} from '../../../../server/src/services/external-agent-result'
import { useEditorStore } from '@/stores/editor-store'
import { botMessages } from './bot-messages'
import { parseExternalAgentResults } from './external-agent-result'
import { MessagePartRenderer } from './MessagePartRenderer'

const wire = (fields: Partial<ExternalAgentResultFields> = {}) => {
  const part = externalAgentResultMessage(
    {
      agentId: 'ext-2191',
      providerId: 'antigravity',
      description: 'Wire up <i18n>',
      childChatId: 2191,
      turnId: 't1',
      status: 'completed',
      dispatched: true,
      prompt: 'Follow the spec',
      result: 'All **done**',
      ...fields,
    },
    'external-result',
  ).parts[0]
  return part.type === 'text' ? part.text : ''
}

describe('parseExternalAgentResults', () => {
  it('reads what the server writes, unescaped', () => {
    const text = wire({ result: 'Kept `a && b` and &lt;' })
    expect(parseExternalAgentResults(text)).toEqual([
      {
        agentId: 'ext-2191',
        agentType: 'antigravity',
        description: 'Wire up <i18n>',
        status: 'completed',
        chatId: 2191,
        machine: undefined,
        result: 'Kept `a && b` and &lt;',
        raw: text,
      },
    ])
  })

  it('reads every result of one delivery, even when an answer quotes another result', () => {
    const results = parseExternalAgentResults(
      [wire({ result: wire() }), wire({ providerId: 'codex', status: 'failed', error: 'Out of quota' })].join('\n\n'),
    )
    expect(results?.map((r) => [r.agentType, r.status])).toEqual([
      ['antigravity', 'completed'],
      ['codex', 'failed'],
    ])
    expect(results?.[0].result).toBe(wire())
    expect(results?.[1].result).toBe('Out of quota')
  })

  it('leaves a message that only quotes a result alone', () => {
    expect(parseExternalAgentResults(`Why does this show as text?\n${wire()}`)).toBeUndefined()
    expect(parseExternalAgentResults('ship it')).toBeUndefined()
  })
})

describe('a result read mid-turn', () => {
  let root: Root
  let container: HTMLDivElement

  beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    // Markdown loads its renderer on first use, which takes seconds on a busy machine.
    await import('@/components/ai-elements/words-message-markdown')
  }, 60_000)
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const reply = (text: string): UIMessage => ({
    id: 'reply',
    role: 'assistant',
    parts: [{ type: 'data-injected-input', id: 'x', data: { id: 'x', text } }],
  })
  const render = (text: string) => {
    const message = reply(text)
    const props = {
      message,
      part: message.parts[0],
      partIndex: 0,
      isStreamingMessage: false,
      availableModels: [],
      firstAttachmentIndex: -1,
      attachmentParts: [],
      lastTextPartIndex: -1,
      onCopy: () => {},
      onSendTo: () => {},
      getMessageText: () => '',
      SendToButton: () => null,
    } as unknown as ComponentProps<typeof MessagePartRenderer>
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <IntlProvider locale="en" messages={{}} onError={() => {}}>
            <MessagePartRenderer {...props} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
  }
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent)?.includes(name),
    )!

  const shows = (text: string) =>
    vi.waitFor(async () => {
      await act(async () => {})
      expect(container.textContent).toContain(text)
    }, 4000)

  it('is one line, opening onto the answer and then the original message', async () => {
    render(wire())
    expect(container.querySelector('[data-testid="injected-steer"]')).toBeNull()
    expect(container.textContent).toBe('Wire up <i18n>Antigravity replied')

    act(() => button('Antigravity replied').click())
    await shows('All done')
    expect(container.textContent).not.toContain('<task-id>')

    act(() => button('Original message').click())
    expect(container.textContent).toContain('<task-id>t1</task-id>')
  })

  it('says when the agent failed, and why', async () => {
    render(wire({ status: 'failed', error: 'Out of quota' }))
    expect(container.querySelector('[data-status="error"]')?.textContent).toContain('Antigravity failed')
    act(() => button('Antigravity failed').click())
    await shows('Out of quota')
  })

  it('opens the conversation, unless it lives on a machine that is not listed', () => {
    render(wire())
    act(() => button('Open conversation').click())
    expect(useEditorStore.getState().tabs.some((tab) => tab.id === 'chat:2191')).toBe(true)

    render(wire({ machine: 'Studio' }))
    expect(button('Open conversation')).toBeUndefined()
  })

  it('stays a bubble when the user wrote it', () => {
    render('ship it')
    expect(container.querySelector('[data-testid="injected-steer"]')).not.toBeNull()
  })

  it('is left out of a bot conversation, like other automated messages', () => {
    expect(botMessages([reply(wire())])).toEqual([])
    expect(botMessages([reply('ship it')])).toHaveLength(1)
  })
})
