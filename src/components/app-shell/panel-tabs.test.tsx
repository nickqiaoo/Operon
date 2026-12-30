// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { providerKeys } from '@/lib/provider-queries'
import { queryClient } from '@/lib/query-client'
import { useEditorStore } from '@/stores/editor-store'
import { useTabsStore } from '@/stores/tabs-store'
import { useWorkflowRunsStore } from '@/stores/workflow-runs-store'
import { useNewTab } from './tabs/tab-entries'
import { useWorkflowTab } from './useWorkflowTab'

let host: HTMLDivElement
let root: Root

function Menu() {
  const { ordered } = useNewTab('bottom')
  return <p>{ordered.map((entry) => entry.type).join(' ')}</p>
}
function Workflow() {
  useWorkflowTab()
  return null
}
const render = (page: React.ReactNode) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en">{page}</IntlProvider>
      </QueryClientProvider>,
    ),
  )
const types = () => host.textContent!.split(' ')
const workflowTab = () => useTabsStore.getState().right.tabs.find((tab) => tab.payload.type === 'workflow')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  queryClient.clear()
  useEditorStore.setState(useEditorStore.getInitialState())
  useTabsStore.setState(useTabsStore.getInitialState())
  useWorkflowRunsStore.setState(useWorkflowRunsStore.getInitialState())
  vi.unstubAllGlobals()
})

it('offers a side chat only while the chat in front can be forked', async () => {
  const chat = (id: string, chatId: number, providerId: string) => ({ id, type: 'chat', title: id, chatId, providerId })
  useEditorStore.setState({ tabs: [chat('a', 1, 'codex'), chat('b', 2, 'plain')], activeTabId: 'b' } as never)
  await render(<Menu />)
  expect(types()).not.toContain('side-chat')

  // Another conversation, whose provider's catalog arrives a moment later.
  await act(async () => useEditorStore.setState({ activeTabId: 'a' }))
  expect(types()).not.toContain('side-chat')
  await act(async () => {
    queryClient.setQueryData(providerKeys.models('codex'), { features: { sideChat: true } } as never)
  })
  await vi.waitFor(() => expect(types()).toContain('side-chat'))

  await act(async () => useEditorStore.setState({ activeTabId: 'b' }))
  expect(types()).not.toContain('side-chat')
})

it('offers the workflow tab once per run: closed, it stays closed as the title changes', async () => {
  await render(<Workflow />)
  expect(workflowTab()).toBeUndefined()
  const run = (id: string) => ({ id, status: 'running' })
  await act(async () => useWorkflowRunsStore.setState({ runs: [run('1')], startSignals: ['1'] } as never))
  expect(workflowTab()?.title).toBe('Workflow')

  await act(async () => useTabsStore.getState().closeTab('right', workflowTab()!.tabId))
  await act(async () => useWorkflowRunsStore.setState({ runs: [run('1'), run('2')] } as never))
  expect(workflowTab()).toBeUndefined()

  await act(async () => useWorkflowRunsStore.setState({ startSignals: ['1', '2'] } as never))
  expect(workflowTab()?.title).toBe('Workflows (2)')
})
