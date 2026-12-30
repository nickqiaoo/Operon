// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { ChildPendingInput } from './ChildPendingInput'
import { InboxApprovals } from '@/components/inbox/InboxApprovals'
import { CodingPendingInputs } from '@/components/assistant/CodingPendingInputs'

/**
 * Surfaces that answer approvals outside the conversation offer a plain Allow.
 * For the runner form that would confirm nobody in particular, so none of them
 * may offer one for `dispatch_confirm`.
 */

let root: Root
let container: HTMLDivElement
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  client.clear()
  vi.restoreAllMocks()
})

const form = {
  runs: [
    {
      operationId: 'op-1',
      description: 'Investigate',
      prompt: 'Find it',
      workspace: 'operon / main',
      locked: {},
      suggested: {},
    },
  ],
  providers: [{ providerId: 'codex', name: 'Codex', models: [{ id: 'gpt-6' }] }],
  bots: [],
}
// No agent-specific options: every surface falls back to its plain Reject / Allow pair.
const allowOptions = undefined

async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en" messages={{}} onError={() => {}}>
          {node}
        </IntlProvider>
      </QueryClientProvider>,
    )
  })
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const buttonTexts = () => [...container.querySelectorAll('button')].map((b) => b.textContent?.trim())

it('a child chat card offers Open, not Allow', async () => {
  await render(
    <ChildPendingInput
      childChatId={3}
      onOpen={vi.fn()}
      pending={[
        {
          approvalId: 'a1',
          toolName: 'dispatch_confirm',
          requestedAt: 0,
          userFacing: true,
          inputPreview: 'Investigate',
          options: allowOptions,
        },
      ]}
    />,
  )
  expect(buttonTexts()).toEqual(['Open'])
  expect(container.textContent).toContain('choose who runs the threads')
})

it('the inbox leaves it to the conversation', async () => {
  vi.spyOn(api, 'aiPendingApprovals').mockResolvedValue({
    approvals: [{ approvalId: 'a1', toolName: 'dispatch_confirm', toolInput: form, requestedAt: 0 }],
  } as unknown as Awaited<ReturnType<typeof api.aiPendingApprovals>>)
  await render(<InboxApprovals chatId={3} version={1} />)
  await settle()
  expect(api.aiPendingApprovals).toHaveBeenCalled()
  expect(buttonTexts()).toEqual([])
})

it('(control) the inbox still offers Allow for an ordinary tool', async () => {
  vi.spyOn(api, 'aiPendingApprovals').mockResolvedValue({
    approvals: [{ approvalId: 'a2', toolName: 'Bash', toolInput: { command: 'ls' }, requestedAt: 0 }],
  } as unknown as Awaited<ReturnType<typeof api.aiPendingApprovals>>)
  await render(<InboxApprovals chatId={4} version={1} />)
  await settle()
  expect(buttonTexts()).toContain('Allow')
})

it("Assistant's coding card shows the form itself", async () => {
  await render(
    <CodingPendingInputs
      chatId={3}
      pending={[{ approvalId: 'a1', toolName: 'dispatch_confirm', input: form, options: allowOptions }]}
    />,
  )
  expect(container.querySelector('[data-testid="dispatch-confirm-form"]')).not.toBeNull()
  expect(buttonTexts()).not.toContain('Allow')
})

it('(control) the same surfaces still offer Allow for an ordinary tool', async () => {
  await render(
    <ChildPendingInput
      childChatId={3}
      onOpen={vi.fn()}
      pending={[
        {
          approvalId: 'a2',
          toolName: 'Bash',
          requestedAt: 0,
          userFacing: true,
          inputPreview: 'ls',
          options: allowOptions,
        },
      ]}
    />,
  )
  expect(buttonTexts()).toContain('Allow')
})
