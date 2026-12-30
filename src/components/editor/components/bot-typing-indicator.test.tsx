// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SENT_TEXT_METADATA } from '@shared/sent-text'
import { BotTypingIndicator } from './ChatWaitingIndicator'

// Its scroll item needs a whole conversation around it.
vi.mock('@/components/ai-elements/conversation', () => ({
  ConversationItem: ({ children }: { children: ReactNode }) => children,
}))

let root: Root | undefined
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
})
afterEach(() => {
  act(() => root?.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const user: UIMessage = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Weather?' }] }
const sent = (text: string) => ({ type: 'text' as const, text, providerMetadata: SENT_TEXT_METADATA })
const reply = (id: string, parts: UIMessage['parts']): UIMessage => ({ id, role: 'assistant', parts })

function mount(active: boolean, lastMessage: UIMessage) {
  const container = document.createElement('div')
  root = createRoot(container)
  const show = (on: boolean, message: UIMessage) =>
    act(() =>
      root?.render(
        <IntlProvider locale="en">
          <BotTypingIndicator active={on} lastMessage={message} />
        </IntlProvider>,
      ),
    )
  show(active, lastMessage)
  return {
    show,
    dots: () => container.querySelector('[role="status"]') !== null,
    wait: (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms)
      }),
  }
}

it('comes back when a Bot keeps working after a message', () => {
  const view = mount(true, user)
  expect(view.dots()).toBe(true)
  view.show(true, reply('a', [sent('On it')]))
  expect(view.dots()).toBe(false)
  view.wait(3000)
  expect(view.dots()).toBe(true)
  view.show(true, reply('a', [sent('On it'), sent('Rain')]))
  expect(view.dots()).toBe(false)
  view.wait(3000)
  expect(view.dots()).toBe(true)
  view.show(false, reply('a', [sent('On it'), sent('Rain')]))
  expect(view.dots()).toBe(false)
})

it('stays away while a hidden background turn runs', () => {
  const background = mount(false, reply('a', [sent('Rain')]))
  background.show(true, reply('a', [sent('Rain')]))
  background.wait(10_000)
  expect(background.dots()).toBe(false)
})

it('stays away while the Bot waits for an approval', () => {
  const approval = mount(true, user)
  approval.show(
    true,
    reply('b', [
      sent('Deleting'),
      {
        type: 'dynamic-tool',
        toolName: 'Bash',
        toolCallId: 't',
        input: {},
        state: 'approval-requested',
        approval: { id: 'x' },
      },
    ]),
  )
  approval.wait(10_000)
  expect(approval.dots()).toBe(false)
})
