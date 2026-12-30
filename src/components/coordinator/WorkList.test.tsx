// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { WorkActionInput, WorkActionReceipt, WorkItem } from '@shared/coordinators'
import { api } from '@/lib/api'
import { useWorkActionsStore } from '@/lib/coordinator-actions'
import { WorkGroups } from './WorkList'

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }))

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
let root: ReturnType<typeof createRoot> | undefined
let host: HTMLDivElement

const item = (over: Partial<WorkItem> = {}): WorkItem => ({
  chat: { nodeId: 'n', chatId: 5 },
  title: 'Fix the build',
  state: 'working',
  observedAt: Date.now(),
  allowed: ['inspect', 'send', 'stop'],
  sources: [],
  turnId: 't1',
  linkId: 'link-1',
  ...over,
})

async function render(content: ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await update(content)
}
async function update(content: ReactNode) {
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">{content}</IntlProvider>
      </QueryClientProvider>,
    ),
  )
}
const q = <T extends Element = HTMLButtonElement>(testId: string) =>
  document.querySelector<T>(`[data-testid="${testId}"]`)

beforeEach(() => {
  vi.spyOn(api, 'agentList').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.agentList>>)
  useWorkActionsStore.setState({ pending: {} })
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('offers only what the server allows, and shows why a run failed', async () => {
  await render(
    <WorkGroups
      coordinatorChatId={9}
      onOpen={vi.fn()}
      items={[
        item(),
        item({ chat: { nodeId: 'n', chatId: 6 }, allowed: ['inspect'] }),
        item({
          chat: { nodeId: 'n', chatId: 7 },
          state: 'failed',
          turnId: undefined,
          error: 'Rate limited by provider',
        }),
      ]}
    />,
  )
  expect(q('work-follow-up-5')).toBeNull()
  expect(q('work-stop-5')).toBeTruthy()
  // A chat a Task or another Project manages: open only.
  expect(q('work-follow-up-6')).toBeNull()
  expect(q('work-stop-6')).toBeNull()
  expect(q('work-error-7')?.textContent).toBe('Rate limited by provider')
})

it('offers the same actions in a menu, for touch', async () => {
  const action = vi
    .spyOn(api, 'coordinatorAction')
    .mockImplementation(async (_: number, input: WorkActionInput): Promise<WorkActionReceipt> => ({
      operationId: input.operationId,
      chat: input.target,
      state: 'accepted',
      delivery: 'stopped',
    }))
  await render(
    <WorkGroups
      coordinatorChatId={9}
      onOpen={vi.fn()}
      items={[item(), item({ chat: { nodeId: 'n', chatId: 6 }, allowed: ['inspect'] })]}
    />,
  )
  expect(q('work-more-6')).toBeNull()
  await act(async () => {
    q('work-more-5')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  const stop = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === 'Stop')
  await act(async () => stop!.click())
  expect(action.mock.calls[0][1]).toMatchObject({ action: 'stop', target: { nodeId: 'n', chatId: 5 } })
})

it('opens the chat from the row itself', async () => {
  const onOpen = vi.fn()
  await render(<WorkGroups coordinatorChatId={9} onOpen={onOpen} items={[item()]} />)
  await act(async () => q('work-row-5')!.click())
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ chat: { nodeId: 'n', chatId: 5 } }))
})

it('shows all completed threads when there is no task section below', async () => {
  const items = Array.from({ length: 8 }, (_, i) =>
    item({
      chat: { nodeId: 'n', chatId: i + 1 },
      state: 'completed',
      allowed: ['inspect', 'send'],
    }),
  )
  await render(<WorkGroups coordinatorChatId={9} onOpen={vi.fn()} items={items} />)
  expect(host.querySelectorAll('[data-testid^="work-row-"]')).toHaveLength(8)
  expect(q('work-show-all')).toBeNull()
  expect(host.querySelector('[data-testid^="work-follow-up-"]')).toBeNull()
})

it('holds an unanswered stop on the row and retries it as the same operation', async () => {
  const action = vi.spyOn(api, 'coordinatorAction').mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await render(<WorkGroups coordinatorChatId={9} onOpen={vi.fn()} items={[item()]} />)
  await act(async () => q('work-stop-5')!.click())

  await update(
    <WorkGroups coordinatorChatId={10} onOpen={vi.fn()} items={[item({ allowed: ['inspect'], linkId: undefined })]} />,
  )
  expect(q('work-retry-5')).toBeNull()
  await update(<WorkGroups coordinatorChatId={9} onOpen={vi.fn()} items={[item()]} />)
  expect(q('work-unconfirmed-5')?.textContent).toContain('Stop not confirmed')
  // No second stop while this one is unsettled.
  expect(q('work-stop-5')).toBeNull()
  expect(q('work-follow-up-5')).toBeNull()

  action.mockImplementation(async (_: number, input: WorkActionInput): Promise<WorkActionReceipt> => ({
    operationId: input.operationId,
    chat: input.target,
    state: 'accepted',
    delivery: 'stopped',
  }))
  await act(async () => q('work-retry-5')!.click())
  expect(action).toHaveBeenCalledTimes(2)
  expect(action.mock.calls[1][1]).toEqual(action.mock.calls[0][1])
  expect(action.mock.calls[0][1]).toMatchObject({ action: 'stop', expectedTurnId: 't1' })
  expect(q('work-unconfirmed-5')).toBeNull()
})

it('says when a machine is unreachable or the list failed to refresh', async () => {
  await render(
    <WorkGroups
      coordinatorChatId={9}
      onOpen={vi.fn()}
      items={[item()]}
      unavailableNodes={['other']}
      error={new Error('down')}
    />,
  )
  expect(q('work-unavailable-nodes')?.textContent).toContain("can't be reached")
  expect(q('work-load-error')?.textContent).toContain("Couldn't refresh")
})

it('previews four finished threads, searches all of them, and restores the preview on Escape', async () => {
  const items = Array.from({ length: 6 }, (_, i) =>
    item({
      title: 'Release ' + i,
      chat: { nodeId: 'n', chatId: i + 1 },
      state: 'completed',
      allowed: ['inspect'],
    }),
  )
  await render(<WorkGroups coordinatorChatId={9} onOpen={vi.fn()} items={items} previewCompleted />)
  const rows = () => host.querySelectorAll('[data-testid^="work-row-"]')
  expect(rows()).toHaveLength(4)
  await act(async () => q('work-search-open')!.click())
  const input = q<HTMLInputElement>('work-search')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'RELEASE 5')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(rows()).toHaveLength(1)
  expect(q('work-row-6')).toBeTruthy()
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(q('work-search')).toBeNull()
  expect(rows()).toHaveLength(4)
  await act(async () => q('work-show-all')!.click())
  expect(rows()).toHaveLength(6)
})

it('keeps completed threads folded while other work needs attention', async () => {
  const done = item({ state: 'completed', allowed: ['inspect'] })
  const waiting = item({ state: 'needs_input', chat: { nodeId: 'n', chatId: 6 } })
  await render(<WorkGroups coordinatorChatId={9} onOpen={vi.fn()} items={[done, waiting]} />)
  expect(q('work-row-5')).toBeNull()
  expect(q('work-row-6')).toBeTruthy()
  await update(<WorkGroups coordinatorChatId={9} onOpen={vi.fn()} items={[done]} />)
  expect(q('work-row-5')).toBeTruthy()
})

it('disables only the offline machine and sends to the exact online node with an equal chat id', async () => {
  const action = vi.spyOn(api, 'coordinatorAction').mockImplementation(async (_, input) => ({
    operationId: input.operationId,
    chat: input.target,
    state: 'accepted' as const,
  }))
  const remote = item({ chat: { nodeId: 'air', chatId: 5 }, linkId: 'remote' })
  const machines = [
    { nodeId: 'n', label: 'Studio', online: true },
    { nodeId: 'air', remoteId: 'air', label: 'Air', online: true },
  ]
  const open = vi.fn()
  const list = (unavailableNodes: string[]) => (
    <WorkGroups
      coordinatorChatId={9}
      onOpen={open}
      items={[item(), remote]}
      machines={machines}
      unavailableNodes={unavailableNodes}
    />
  )
  await render(list(['air']))
  const row = () => host.querySelector<HTMLElement>('[data-node-id="air"]')!
  expect(row().textContent).toContain('Offline')
  expect(row().querySelector('[data-testid="work-stop-5"]')).toBeNull()
  expect(q('work-stop-5')).not.toBeNull()
  await update(list([]))
  await act(async () => row().querySelector<HTMLButtonElement>('[data-testid="work-stop-5"]')!.click())
  expect(action).toHaveBeenCalledWith(
    9,
    expect.objectContaining({ target: remote.chat, linkId: 'remote', expectedTurnId: 't1' }),
  )
  expect(row().querySelector('[data-testid="work-follow-up-5"]')).toBeNull()
  await act(async () => row().querySelector<HTMLButtonElement>('[data-testid="work-row-5"]')!.click())
  expect(open).toHaveBeenCalledWith(remote)
})
