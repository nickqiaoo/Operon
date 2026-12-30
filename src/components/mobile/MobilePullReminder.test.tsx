// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthorTurn, PullListItem } from '@shared/code-review'

vi.mock('./use-review-machine', () => ({
  useReviewMachine: () => ({ found: { key: 'local', label: 'Studio', online: true, state: 'signed-in' } }),
}))
const reviewPulls = vi.hoisted(() => vi.fn())
vi.mock('@/lib/chat-api-context', async (original) => ({
  ...(await original<typeof import('@/lib/chat-api-context')>()),
  useChatApi: () => ({ reviewPulls }),
}))

import { MobilePullReminder } from './MobilePullReminder'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const pull = (number: number, authorTurn?: AuthorTurn): PullListItem => ({
  url: `https://github.com/acme/operon/pull/${number}`,
  repo: 'acme/operon',
  number,
  title: `Change ${number}`,
  state: 'OPEN',
  isDraft: false,
  author: { login: 'bee' },
  updatedAt: '2026-12-29T00:00:00Z',
  additions: 1,
  deletions: 0,
  reviewDecision: '',
  ...(authorTurn && { authorTurn }),
})
const onOpen = vi.fn()
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(() => act(async () => root.unmount()))

async function render(review: PullListItem[] | Error, authored: PullListItem[]) {
  reviewPulls.mockImplementation(async (group: string) => {
    const items = group === 'review' ? review : authored
    if (items instanceof Error) throw items
    return { items, total: items.length }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <MobilePullReminder active onOpen={onOpen} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  return container.querySelectorAll('button')
}

it("puts others' and the user's own in one row that opens the list", async () => {
  const rows = await render([pull(1), pull(2)], [pull(3, 'ready'), pull(4, 'checks-failed'), pull(5)])
  expect(rows).toHaveLength(1)
  expect(rows[0].textContent).toBe('4 pull requests need you2 to review · 1 with failed checks · 1 ready to merge')
  await act(async () => rows[0].click())
  expect(onOpen.mock.calls).toEqual([[undefined]])
})

it('names the only one, and opens it', async () => {
  const rows = await render([], [pull(3, 'ready'), pull(5)])
  expect(rows[0].textContent).toBe('Change 3operon #3 · Ready to merge')
  await act(async () => rows[0].click())
  expect(onOpen.mock.calls).toEqual([[pull(3).url]])
})

it("stays away while the user's own wait for others", async () => {
  expect(await render([], [pull(5)])).toHaveLength(0)
})

it('still says what one list has when the other cannot be read', async () => {
  expect((await render(new Error('offline'), [pull(3, 'conflicts')]))[0].textContent).toBe(
    'Change 3operon #3 · Has conflicts',
  )
})
