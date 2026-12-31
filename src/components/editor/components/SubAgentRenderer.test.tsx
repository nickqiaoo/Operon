// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatDbIdContext } from './chat-db-id-context'
import { SubAgentRenderer, type ToolInvocationPart } from './SubAgentRenderer'

const step = (n: number): ToolInvocationPart => ({
  type: 'dynamic-tool',
  toolCallId: `call-${n}`,
  toolName: 'shell',
  input: { command: `echo ${n}` },
  state: 'output-available',
  output: `${n}`,
})
const aiSubagentTranscript = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, aiSubagentTranscript } }
})
afterEach(() => {
  vi.unstubAllGlobals()
  aiSubagentTranscript.mockReset()
})

/** The line of an OpenCode call that answered `output`, with one step in the parent's own reply and no task list. */
async function lineFor(output: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  aiSubagentTranscript.mockResolvedValue({ steps: [step(1), step(2), step(3)], finished: true })
  const toolPart = { ...step(0), toolName: 'subagent', input: { description: 'Look around' }, output }
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <QueryClientProvider client={new QueryClient()}>
          <ChatDbIdContext.Provider value={7}>
            <SubAgentRenderer
              toolPart={toolPart}
              childParts={[step(1)]}
              messageId="m"
              partIndex={0}
              onPermissionDecide={async () => true}
            />
          </ChatDbIdContext.Provider>
        </QueryClientProvider>
      </IntlProvider>,
    ),
  )
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  const text = container.textContent
  await act(async () => root.unmount())
  return text
}

it("reads an OpenCode background agent's steps once the task list is gone", async () => {
  const text = await lineFor(
    'The subagent is working in the background (sessionID: ses_1). You will receive a message.',
  )
  expect(text).toContain('3 steps')
  expect(text).toContain('Background')
})

it('keeps the steps of one that ran inside the reply', async () => {
  const text = await lineFor('Nothing unusual found.')
  expect(text).toContain('1 step')
  expect(text).not.toContain('Background')
  expect(aiSubagentTranscript).not.toHaveBeenCalled()
})
