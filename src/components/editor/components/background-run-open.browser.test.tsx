import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { afterEach, expect, test, vi } from 'vitest'
import { Conversation, ConversationContent } from '@/components/ai-elements/conversation'
import { MessagesList } from './MessagesList'

// Opening a conversation that ends in rounds background tasks started: the phone folds
// them, so its first page is short and older pages follow at once. Each of those pages
// replaces the fold's row, which must not read as a new turn arriving.
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => true, useIsMobileShell: () => true }))
vi.mock('@/stores/chat-display-store', () => ({
  useChatDisplayStore: <T,>(select: (state: { conciseMode: boolean }) => T) => select({ conciseMode: true }),
}))
vi.mock('@/components/ai-elements/rich-markdown', () => ({
  RichMarkdown: ({ children }: { children?: React.ReactNode }) => (
    <div style={{ whiteSpace: 'pre-wrap' }}>{children}</div>
  ),
}))

let root: ReturnType<typeof createRoot> | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
})

const text = (id: string, role: 'user' | 'assistant', body: string): UIMessage => ({
  id,
  role,
  parts: [{ type: 'text', text: body }],
})
const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i} of a long reply.`).join('\n\n')

/** Rounds `from`..`to`, each a notice and its reply; the last reply is taller than the screen. */
function rounds(from: number, to: number, last: string): UIMessage[] {
  return Array.from({ length: to - from }, (_, k) => from + k).flatMap((n) => [
    text(
      `n${n}`,
      'user',
      `<task-notification>\n<task-id>t${n}</task-id>\n<status>completed</status>\n<summary>Background command "build ${n}" completed (exit code 0)</summary>\n</task-notification>`,
    ),
    text(`r${n}`, 'assistant', n === to - 1 ? last : `Round ${n} is done.`),
  ])
}

function render(messages: UIMessage[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <Conversation style={{ height: 600, width: 360, display: 'flex', flexDirection: 'column' }}>
            <ConversationContent scrollClassName="test-viewport" className="gap-1">
              {messages.length > 0 && (
                <MessagesList
                  messages={messages}
                  status="ready"
                  onPermissionDecide={async () => true}
                  onSendTo={() => undefined}
                  onSendToTab={() => undefined}
                  currentChatId="c"
                  availableModels={[]}
                />
              )}
            </ConversationContent>
          </Conversation>
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 250)))

const metrics = () => {
  const viewport = host!.querySelector<HTMLElement>('.test-viewport')!
  return {
    fromEnd: Math.round(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
    spacer: host!.querySelector<HTMLElement>('[data-message-scroller-spacer]')!.offsetHeight,
  }
}

/** Open on `newest`, then prepend each older page; where the view was after each step. */
async function open(newest: UIMessage[], olderPages: UIMessage[][]) {
  host = document.createElement('div')
  document.body.append(host)
  // The unstyled test page has no Tailwind: give the viewport what its classes would.
  const css = document.createElement('style')
  css.textContent =
    '.test-viewport{height:600px;overflow-y:auto}[data-slot=message-scroller-content]{display:flex;flex-direction:column}[data-slot=message-scroller-content]>*{flex:none}'
  const mount = document.createElement('div')
  host.append(css, mount)
  root = createRoot(mount)
  await render([])
  let messages = newest
  await render(messages)
  await settle()
  const log = [metrics()]
  for (const page of olderPages) {
    messages = [...page, ...messages]
    await render(messages)
    await settle()
    log.push(metrics())
  }
  return { log, messages }
}

const spoken = (n: number) => [text(`u${n}`, 'user', `Question ${n}`), text(`a${n}`, 'assistant', LONG)]
const AT_END = { fromEnd: 0, spacer: 0 }

for (const [name, last] of [
  ['long', LONG],
  ['short', 'All done.'],
] as const) {
  test(`opens at the end when older pages only grow the fold (${name} last reply)`, async () => {
    const { log } = await open(rounds(20, 25, last), [rounds(10, 20, 'Round done.'), rounds(0, 10, 'Round done.')])
    expect(log).toEqual([AT_END, AT_END, AT_END])
  })

  test(`opens at the end when an older page reaches the user's own messages (${name} last reply)`, async () => {
    const { log } = await open(rounds(20, 25, last), [[...spoken(1), ...spoken(2), ...rounds(10, 20, 'Round done.')]])
    expect(log).toEqual([AT_END, AT_END])
  })
}

test('opens at the end when the last notice joins earlier events on an older page', async () => {
  const event = (n: number) =>
    text(
      `e${n}`,
      'user',
      `<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "e2e failures"</summary>\n<event>line ${n}</event>\n</task-notification>`,
    )
  const { log } = await open([event(3), event(4), text('r', 'assistant', LONG)], [[...spoken(1), event(1), event(2)]])
  expect(host!.querySelector('[data-message-id="e3"]')).toBeNull()
  expect(log).toEqual([AT_END, AT_END])
})

test('a prompt sent after older pages loaded still goes to the top', async () => {
  const { messages } = await open([...rounds(20, 24, 'Round done.'), ...spoken(24)], [rounds(10, 20, 'Round done.')])
  await render([...messages, text('sent', 'user', 'One more thing')])
  await settle()
  const top =
    host!.querySelector('[data-message-id="sent"]')!.getBoundingClientRect().top -
    host!.querySelector('.test-viewport')!.getBoundingClientRect().top
  expect(metrics().spacer).toBeGreaterThan(0)
  expect(top).toBeLessThan(120)
})
