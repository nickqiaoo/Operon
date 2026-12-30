// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LogicalProject } from '@shared/coordinators'
import { api, apiFor } from '@/lib/api'
import { useProjectStore } from '@/stores/project-store'
import { NewThreadDialog } from './NewThreadDialog'
import { AddExistingChatDialog } from './AddExistingChatDialog'

vi.mock('@/lib/coordinator-events', () => ({ ensureCoordinatorEvents: () => {}, projectsPollInterval: () => 60_000 }))
vi.mock('@/components/active/ActiveConversations', () => ({ AgentIcon: () => null }))

const project: LogicalProject = {
  logicalProjectId: 'release',
  name: 'Release',
  description: '',
  instructions: '',
  archived: false,
  createdAt: 1,
  updatedAt: 1,
  version: 1,
  coordinatorRef: { nodeId: 'studio', chatId: 1, owner: { kind: 'project', logicalProjectId: 'release' } },
  links: [
    { linkId: 'repo', target: { kind: 'repository', nodeId: 'air', id: 8 }, origin: 'manual' },
    { linkId: 'bot', target: { kind: 'bot', nodeId: 'air', id: 2 }, origin: 'manual' },
  ],
}
const air = apiFor('air')
const select = (label: string) => document.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!
const enter = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
const option = (text: string) =>
  Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes(text))!
const submit = () => document.querySelector<HTMLButtonElement>('[data-testid="new-thread-submit"]')!
let root: ReturnType<typeof createRoot>
let client: QueryClient

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0))
  HTMLElement.prototype.scrollIntoView = vi.fn()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
  vi.spyOn(api, 'delegationMachines').mockResolvedValue({
    machines: [
      { nodeId: 'studio', label: 'Studio', current: true, online: true },
      { nodeId: 'air', label: 'Air', current: false, online: true, paired: true },
      { nodeId: 'unknown', label: 'Unknown', current: false, online: true, paired: false },
    ],
  })
  vi.spyOn(api, 'agentList').mockResolvedValue({ agents: [] })
  vi.spyOn(air, 'agentList').mockResolvedValue({
    agents: [
      {
        id: 2,
        name: 'Reviewer',
        provider: 'codex',
        model: 'remote',
        instructions: '',
        permissionMode: '',
        thinkingLevel: '',
        canDelegate: false,
        env: [],
        createdAt: 1,
      },
    ],
  })
  vi.spyOn(air, 'projectListWithWorkspaces').mockResolvedValue({
    projects: [
      {
        id: 8,
        name: 'Air repo',
        rootPath: '/air',
        createdAt: 1,
        updatedAt: 1,
        pinnedAt: null,
        workspaces: [
          { id: 7, projectId: 8, name: 'main', branchName: 'main', worktreePath: '/air', createdAt: 1, updatedAt: 1 },
        ],
      },
    ],
  })
  for (const [source, name] of [
    [api, 'Local'],
    [air, 'Remote'],
  ] as const) {
    vi.spyOn(source, 'getProviders').mockResolvedValue([{ id: 'codex', available: true, label: 'Codex', logo: '' }])
    vi.spyOn(source, 'getProviderModels').mockResolvedValue({ models: [{ id: name.toLowerCase(), name }] })
  }
  vi.spyOn(api, 'coordinatorDispatch').mockImplementation(async (_, input) => ({
    operationId: input.operationId,
    state: 'accepted' as const,
    chat: { nodeId: 'air', chatId: 3 },
    requestId: 'r',
  }))
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <NewThreadDialog project={project} open onClose={vi.fn()} onStarted={vi.fn()} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  useProjectStore.setState({ projects: [], projectsLoaded: false, remoteProjects: {} })
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  [undefined, "The project's own folder"],
  [42, 'App / selected'],
] as const)(
  'defaults to the host project location (workspace %s) instead of the first repository workspace',
  async (workspaceId, expected) => {
    const linked: LogicalProject = {
      ...project,
      workspaceId,
      links: [{ linkId: 'local', target: { kind: 'repository', nodeId: 'studio', id: 8 }, origin: 'manual' }],
    }
    await act(async () => {
      useProjectStore.setState({
        projectsLoaded: true,
        projects: [
          {
            id: 8,
            name: 'App',
            rootPath: '/app',
            createdAt: 1,
            updatedAt: 1,
            workspaces: [7, 42].map((id) => ({
              id,
              name: id === 7 ? 'first' : 'selected',
              branchName: 'main',
              worktreePath: '/app/' + id,
            })),
          },
        ],
      })
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <NewThreadDialog project={linked} open onClose={vi.fn()} onStarted={vi.fn()} />
          </IntlProvider>
        </QueryClientProvider>,
      )
    })
    expect(document.body.textContent).toContain(expected)
  },
)

it('offers a separate empty directory even without a local repository', async () => {
  await act(async () => {
    useProjectStore.setState({ projectsLoaded: true, projects: [] })
  })
  await enter(select('Works in'))
  await enter(option('New empty folder'))
  expect(select('Works in').textContent).toContain('New empty folder')
  expect(document.body.textContent).not.toContain('In a new worktree')
})

async function chooseAir() {
  await act(async () => {
    const prompt = document.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(prompt, 'Run checks')
    prompt.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await enter(select('Run on'))
  expect(option('Unknown')).toBeUndefined()
  await enter(option('Air'))
  for (let i = 0; i < 20 && submit().disabled; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  expect(select('Model').textContent).toContain('Remote')
  expect(document.body.textContent).toContain('Air repo')
}

it('discards the local model when switching to the same provider on a different machine', async () => {
  await chooseAir()
  await act(async () => submit().click())
  expect(api.coordinatorDispatch).toHaveBeenCalledWith(
    1,
    expect.objectContaining({
      place: { kind: 'workspace', nodeId: 'air', workspaceId: 7 },
      assignee: { kind: 'provider', providerId: 'codex', model: 'remote' },
    }),
  )
})

it('offers no Bots, not even one linked to the project before', async () => {
  await chooseAir()
  expect(document.body.textContent).not.toContain('Reviewer')
  expect(document.querySelector('[aria-label="Runs with"]')).toBeNull()
  await act(async () => submit().click())
  expect(api.coordinatorDispatch).toHaveBeenCalledWith(
    1,
    expect.objectContaining({
      place: { kind: 'workspace', nodeId: 'air', workspaceId: 7 },
      assignee: expect.objectContaining({ kind: 'provider', providerId: 'codex' }),
    }),
  )
})

it('links an ordinary chat on Air even when the host has a coordinator with the same chat id', async () => {
  const saved = {
    ...project,
    links: [
      ...project.links,
      {
        linkId: 'manual',
        target: { nodeId: 'air', kind: 'chat' as const, id: 1 },
        origin: 'manual' as const,
      },
    ],
  }
  vi.spyOn(api, 'chatHistoryList').mockResolvedValue([{ id: 1, title: 'Local main', updatedAt: 1, tp: 'chat' }])
  vi.spyOn(air, 'chatHistoryList').mockResolvedValue([{ id: 1, title: 'Air notes', updatedAt: 1, tp: 'chat' }])
  vi.spyOn(air, 'logicalProjectList').mockResolvedValue({ items: [] })
  vi.spyOn(api, 'logicalProjectList').mockResolvedValue({ items: [project] })
  vi.spyOn(api, 'logicalProjectGet').mockResolvedValue(saved)
  const link = vi.spyOn(api, 'logicalProjectLink').mockResolvedValue(saved.links[2])
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <AddExistingChatDialog project={project} open onClose={vi.fn()} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  expect(document.body.textContent).not.toContain('Local main')
  await enter(select('Machine'))
  await enter(option('Air'))
  for (let i = 0; i < 20 && !option('Air notes'); i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  await act(async () => (option('Air notes') as HTMLElement).click())
  expect(link).toHaveBeenCalledWith(
    'release',
    expect.objectContaining({ target: { nodeId: 'air', kind: 'chat', id: 1 } }),
  )
})
