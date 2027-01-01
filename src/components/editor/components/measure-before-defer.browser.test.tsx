import { act, type CSSProperties, type ReactNode, type Ref } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { afterEach, expect, test, vi } from 'vitest'
import { MessagesList } from './MessagesList'

const display = vi.hoisted(() => ({ conciseMode: true, mobile: true }))
const renderer = vi.hoisted(() => {
  let load = () => {}
  const loaded = new Promise<void>((resolve) => (load = resolve))
  return { loaded, load }
})
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobileShell: () => display.mobile }))
vi.mock('@/stores/chat-display-store', () => ({
  useChatDisplayStore: <T,>(select: (state: { conciseMode: boolean }) => T) => select(display),
}))
vi.mock('@/components/ai-elements/conversation', () => ({
  ConversationItem: ({
    children,
    style,
    ref,
    messageId,
  }: {
    children?: ReactNode
    style?: CSSProperties
    ref?: Ref<HTMLDivElement>
    messageId?: string
  }) => (
    <div ref={ref} style={style} data-row={messageId}>
      {children}
    </div>
  ),
}))
// The renderer behind RichMarkdown, which loads on first use.
vi.mock('@/components/ai-elements/words-message-markdown', async () => {
  await renderer.loaded
  return { default: ({ children }: { children?: ReactNode }) => <div style={{ height: 500 }}>{children}</div> }
})

let root: ReturnType<typeof createRoot> | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  display.conciseMode = true
  display.mobile = true
})

const frames = (n: number) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)))
    step(n)
  })

async function renderRows(role: UIMessage['role'] = 'user') {
  host = document.createElement('div')
  host.style.cssText = 'height: 300px; overflow: auto; width: 360px'
  document.body.append(host)
  root = createRoot(host)
  const rows: UIMessage[] = Array.from({ length: 20 }, (_, i) => ({
    id: `u${i}`,
    role,
    parts: [{ type: 'text', text: `Short ${i}` }],
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <MessagesList
            messages={rows}
            status="ready"
            onPermissionDecide={async () => true}
            onSendTo={() => undefined}
            onSendToTab={() => undefined}
            currentChatId="c"
            availableModels={[]}
          />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  return host.querySelector<HTMLElement>('[data-row="u0"]')!
}

// First: the renderer loads once for the whole file.
test('a phone row waits for the Markdown renderer before its height counts', async () => {
  const row = await renderRows('assistant')
  await frames(6)
  expect(row.style.contentVisibility).toBe('')
  expect(row.getBoundingClientRect().height).toBeLessThan(500)
  renderer.load()
  await expect.poll(() => row.style.contentVisibility).toBe('auto')
  host!.scrollTop = host!.scrollHeight
  await frames(2)
  expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(500)
})

test.each([true, false])('a phone row is laid out in full before it skips painting (concise: %s)', async (concise) => {
  display.conciseMode = concise
  const row = await renderRows()
  expect(row.style.contentVisibility).toBe('')
  const height = row.getBoundingClientRect().height
  expect(height).toBeLessThan(240)
  await frames(3)
  expect(row.style.contentVisibility).toBe('auto')
  // Scrolled out of view, it keeps the height it was measured at.
  host!.scrollTop = host!.scrollHeight
  await frames(2)
  expect(row.getBoundingClientRect().height).toBe(height)
})

test('elsewhere older rows defer from the start, as before', async () => {
  display.mobile = false
  const row = await renderRows()
  expect(row.style.contentVisibility).toBe('auto')
})
