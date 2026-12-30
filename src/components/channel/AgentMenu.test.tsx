// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { useChannelStore } from '@/stores/channel-store'
import type { Agent, ScopedChat } from '@/types/channel'
import { ProjectAgentDialog } from './AgentMenu'

const agent = {
  id: 1,
  name: 'Scout',
  provider: 'codex',
  model: 'test',
  permissionMode: '',
  instructions: '',
  thinkingLevel: '',
  env: [],
  canDelegate: false,
  createdAt: 0,
} satisfies Agent
const session = (id: number, scopeDisplayName: string): ScopedChat => ({
  id,
  agentId: 1,
  scopeKind: 'app',
  scopeKey: String(id),
  scopeDisplayName,
  channelKind: 'channel',
  projectId: 3,
  workspaceId: null,
  closedAt: null,
  firstStartedAt: 0,
  status: 'idle',
  imProviderInstanceId: null,
  agentSessionId: null,
  metadata: null,
  createdAt: 0,
  updatedAt: 0,
})
const client = new QueryClient()
let root: Root
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
const open = async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <ProjectAgentDialog agent={agent} projectId={3} onClose={vi.fn()} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  client.clear()
  useChannelStore.setState(useChannelStore.getInitialState())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("lists a bot's sessions, and drops one from the list once it is reset", async () => {
  const list = vi
    .spyOn(api, 'agentListSessions')
    .mockResolvedValue({ sessions: [session(7, 'design'), session(8, 'release')] })
  const reset = vi.spyOn(api, 'scopedChatReset').mockResolvedValue({ success: true, chatId: 7 })
  const loadSessions = vi.fn().mockResolvedValue(undefined)
  useChannelStore.setState({ loadSessions })
  await open()
  expect(document.body.textContent).toContain('design')
  expect(document.body.textContent).toContain('release')

  list.mockResolvedValue({ sessions: [session(8, 'release')] })
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[title^="Reset"], button[aria-label^="Reset"]')!.click(),
  )
  await settle()
  expect(reset).toHaveBeenCalledWith(7)
  expect(document.body.textContent).not.toContain('design')
  expect(loadSessions).toHaveBeenCalled()
})

it("shows an empty list when the sessions can't be read", async () => {
  vi.spyOn(api, 'agentListSessions').mockRejectedValue(new Error('offline'))
  await open()
  expect(document.body.textContent).toContain('Not running in any channel yet.')
})
