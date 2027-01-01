import type { CSSProperties, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MessagesList } from './MessagesList'
import { BotTypingIndicator } from './ChatWaitingIndicator'
import { botMessages } from './bot-messages'

// Server rendering reads a zustand store's initial state, so the setting is mocked.
const display = vi.hoisted(() => ({ conciseMode: false, mobile: false }))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobileShell: () => display.mobile }))
vi.mock('@/stores/chat-display-store', () => ({
  useChatDisplayStore: <T,>(select: (state: { conciseMode: boolean }) => T) => select(display),
}))

vi.mock('@/components/ai-elements/conversation', () => ({
  ConversationItem: ({ children, style }: { children?: ReactNode; style?: CSSProperties }) => (
    <div style={style}>{children}</div>
  ),
}))

vi.mock('@/components/ai-elements/rich-markdown', () => ({
  RichMarkdown: ({ children }: { children?: ReactNode }) => <div data-testid="md">{children}</div>,
}))

const reply: UIMessage = {
  id: 'a1',
  role: 'assistant',
  metadata: { turnStartedAt: 1_000, turnEndedAt: 1_000 + 287_000 },
  parts: [
    { type: 'text', text: 'Looking into it first.' },
    {
      type: 'dynamic-tool',
      toolName: 'Read',
      toolCallId: 't1',
      state: 'output-available',
      input: { file_path: 'a.ts' },
      output: 'x',
    },
    { type: 'text', text: 'All done, the final answer.' },
  ],
}

function render(messages: UIMessage[], status = 'ready') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <MessagesList
          messages={messages}
          status={status}
          onPermissionDecide={async () => true}
          onSendTo={() => undefined}
          onSendToTab={() => undefined}
          currentChatId="c"
          availableModels={[]}
        />
      </IntlProvider>
    </QueryClientProvider>,
  )
}

const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Fix it' }] }

describe('bot conversation', () => {
  it('omits both action rows only in the bot transcript', () => {
    const messages = [user, reply]
    const html = render(botMessages(messages))
    expect(html).toContain('Fix it')
    expect(html).toContain('All done, the final answer.')
    expect(html).toContain('data-variant="brand"')
    expect(html).toContain('data-variant="muted"')
    expect(html).toContain('max-w-[85%]')
    expect(html).not.toContain('data-slot="message-footer"')
    const desktop = render(messages)
    expect(desktop.match(/data-slot="message-footer"/g)).toHaveLength(2)
    expect(desktop).not.toContain('aria-label="Share"')
  })

  it('uses the wider reply bubble and brand prompt on phones', () => {
    const html = render(botMessages([user, reply], 'phone'))
    expect(html).toContain('data-variant="brand"')
    expect(html).toContain('data-variant="muted"')
    expect(html).toContain('max-w-[92%]')
  })

  it.each(['desktop', 'phone'] as const)('hides commentary on %s while streaming and in history', (layout) => {
    const streaming = { type: 'text', text: 'I will reuse this tab.', state: 'streaming' } as const
    const progress = { ...streaming, state: 'done', providerMetadata: { runtime: { phase: 'commentary' } } } as const
    const final = {
      type: 'text',
      text: 'Preference saved.',
      providerMetadata: { runtime: { phase: 'final_answer' } },
    } as const
    const html = (parts: UIMessage['parts'], status = 'streaming') =>
      render(botMessages([user, { ...reply, parts }], layout, status === 'streaming'), status)
    expect(html([streaming])).not.toContain(streaming.text)
    expect(html([progress, reply.parts[1]])).not.toContain(streaming.text)
    const history = html([progress, reply.parts[1], final], 'ready')
    expect(history).not.toContain(streaming.text)
    expect(history).toContain(final.text)
    expect(history.match(/data-variant="muted"/g)).toHaveLength(1)
    expect(history).not.toContain('a.ts')
  })

  it('shows three dots between progress and the next reply, approval or stop', () => {
    const dots = (active: boolean, parts: UIMessage['parts']) => {
      const messages = botMessages([user, { ...reply, parts }], 'desktop', active)
      return renderToStaticMarkup(
        <IntlProvider locale="en">
          <BotTypingIndicator active={active} lastMessage={messages.at(-1)} />
        </IntlProvider>,
      )
    }
    expect(dots(true, []).match(/animate-bounce/g)).toHaveLength(3)
    expect(dots(true, [reply.parts[1]])).toContain('role="status"')
    const progress = { type: 'text', text: 'Checking', providerMetadata: { runtime: { phase: 'commentary' } } } as const
    expect(dots(true, [{ ...progress, state: 'streaming' }])).toContain('role="status"')
    expect(dots(true, [progress])).toContain('role="status"')
    expect(dots(true, [progress, reply.parts[1]])).toContain('role="status"')
    expect(dots(true, reply.parts.slice(0, 2))).toContain('role="status"')
    expect(dots(true, [progress, reply.parts[1], { type: 'text', state: 'streaming', text: 'Done' }])).toContain(
      'role="status"',
    )
    expect(dots(true, reply.parts)).toContain('role="status"')
    expect(dots(false, reply.parts)).toBe('')
    expect(dots(false, [progress])).toBe('')
    expect(
      dots(true, [
        {
          type: 'dynamic-tool',
          toolName: 'Read',
          toolCallId: 't',
          input: {},
          state: 'approval-requested',
          approval: { id: 'a' },
        },
      ]),
    ).toBe('')
    expect(dots(false, [])).toBe('')
  })
})

describe('concise mode', () => {
  afterEach(() => {
    display.conciseMode = false
    display.mobile = false
  })

  it.each([true, false])('lays out older rows at their real height on phones (concise: %s)', (concise) => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...user, id: String(i) }))
    display.conciseMode = concise
    expect(render(rows)).toContain('content-visibility:auto')
    display.mobile = true
    expect(render(rows)).not.toContain('content-visibility:auto')
  })

  it('shows every step when off', () => {
    const html = render([user, reply])
    expect(html).not.toContain('turn-work-fold')
    expect(html).toContain('Looking into it first.')
  })

  it('folds the work before the final text behind its duration', () => {
    display.conciseMode = true
    const html = render([user, reply])
    expect(html).toContain('Worked for 4m 47s')
    // Radix unmounts closed content: the intermediate prose is not rendered.
    expect(html).not.toContain('Looking into it first.')
    expect(html).toContain('All done, the final answer.')
  })

  it.each([false, true])('keeps the external agent visible once when folded (Code Mode: %s)', (inProgram) => {
    display.conciseMode = true
    const program: UIMessage['parts'][number] = {
      type: 'dynamic-tool',
      toolName: 'RunCode',
      toolCallId: 'program',
      state: 'output-available',
      input: {},
      output: 'ok',
    }
    const agent: UIMessage['parts'][number] = {
      type: 'dynamic-tool',
      toolName: 'external_agent_run',
      toolCallId: 'agent',
      state: 'output-available',
      input: { description: 'Prepare TestFlight build' },
      output: { agent_id: 'ext-1', chat_id: 42 },
      ...(inProgram && { callProviderMetadata: { codex: { programToolCallId: 'program' } } }),
    }
    const html = render([
      user,
      { ...reply, parts: [reply.parts[0], ...(inProgram ? [program] : []), agent, reply.parts[2]] },
    ])
    expect(html).toContain('Worked for 4m 47s')
    expect(html).not.toContain('Looking into it first.')
    expect(html.match(/Prepare TestFlight build/g)).toHaveLength(1)
    expect(html.indexOf('Prepare TestFlight build')).toBeLessThan(html.indexOf('All done, the final answer.'))
  })

  it('leaves a reply that is still streaming unfolded', () => {
    display.conciseMode = true
    const html = render([user, reply], 'streaming')
    expect(html).not.toContain('turn-work-fold')
  })

  it('keeps an approval waiting before the final text in view', () => {
    display.conciseMode = true
    const waiting: UIMessage = {
      ...reply,
      parts: [
        {
          type: 'dynamic-tool',
          toolName: 'Bash',
          toolCallId: 't2',
          state: 'approval-requested',
          input: { command: 'rm x' },
          approval: { id: 'p1' },
        },
        { type: 'text', text: 'Waiting on you.' },
      ],
    }
    expect(render([user, waiting])).not.toContain('turn-work-fold')
  })
})
