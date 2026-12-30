// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { LogicalProject, ProjectTaskSummary, WorkItem } from '@shared/coordinators'
import { api, apiFor } from '@/lib/api'
import { botKeys } from '@/lib/bot-queries'
import { chatKey } from '@/lib/chat-ref'
import { useEditorStore } from '@/stores/editor-store'
import { useProjectStore, type Project } from '@/stores/project-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { ExternalAgentToolRenderer, hasExternalAgentResult } from '@/components/editor/components/ExternalAgentRenderer'
import { createStore } from 'zustand'
import { rightPanelResizing } from '@/components/app-shell/use-panel-animation'
import { PhonePanels } from '@/components/coordinator/PhonePanels'
import type { MobileHeaderFooter } from '@/components/mobile/MobileHeader'
import { ProjectThreads, useThreadSelection } from './project-thread-context'
import { PullRequests } from './PullRequests'
import { ProjectOverview } from './ProjectOverview'

vi.mock('@/components/editor/ChatPanel', () => ({
  ChatPanel: ({ chatId, coordinator }: { chatId: string; coordinator: { workspaceId?: number } }) => (
    <div data-testid="embedded-chat">
      {chatId}/{coordinator.workspaceId}
    </div>
  ),
}))

const parent = { nodeId: 'desktop', chatId: 1 }
const project: LogicalProject = {
  logicalProjectId: 'release',
  name: 'Release',
  description: '',
  instructions: '',
  archived: false,
  createdAt: 1,
  updatedAt: 1,
  version: 1,
  coordinatorRef: { ...parent, owner: { kind: 'project', logicalProjectId: 'release' } },
  links: [
    { linkId: '2', target: { kind: 'chat', nodeId: parent.nodeId, id: 2 }, origin: 'dispatched' },
    { linkId: '3', target: { kind: 'chat', nodeId: parent.nodeId, id: 3 }, origin: 'dispatched' },
    { linkId: 'remote', target: { kind: 'chat', nodeId: 'air', id: 2 }, origin: 'manual' },
    { linkId: 'repo', target: { kind: 'repository', nodeId: parent.nodeId, id: 8 }, origin: 'manual' },
  ],
}
const thread: WorkItem = {
  chat: { nodeId: parent.nodeId, chatId: 2 },
  title: 'Check notes',
  workspaceId: 7,
  state: 'completed',
  observedAt: 1,
  allowed: ['inspect', 'send'],
  sources: [],
  linkId: '2',
}
const second: WorkItem = { ...thread, title: 'Review tests', chat: { ...thread.chat, chatId: 3 }, linkId: '3' }
const remote: WorkItem = {
  ...thread,
  title: 'Air notes',
  chat: { nodeId: 'air', chatId: 2 },
  linkId: 'remote',
  summary: 'Checks passed',
}
const repo: Project = {
  id: 8,
  name: 'xui',
  rootPath: '/repo',
  createdAt: 1,
  updatedAt: 1,
  workspaces: [{ id: 7, branchName: 'main', name: 'main', worktreePath: '/repo' }],
}
const openChat = vi.fn()
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.spyOn(api, 'agentList').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.agentList>>)
  useProjectStore.setState({
    projects: [repo],
    remoteProjects: { air: { loaded: true, error: null, projects: [{ ...repo, name: 'xui-air' }] } },
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  rightPanelResizing.set(false)
  host.remove()
  client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useProjectStore.setState({ projects: [], remoteProjects: {} })
  useEditorStore.setState({ tabs: [], activeTabId: '' })
  openChat.mockClear()
})

function Pane({ items, tasks }: { items: WorkItem[]; tasks?: ProjectTaskSummary[] }) {
  const selection = useThreadSelection(parent.nodeId, parent.chatId)
  return (
    <ProjectOverview
      project={project}
      work={{ items, tasks, unavailableNodes: [] }}
      error={null}
      machines={[
        { nodeId: 'desktop', label: 'Studio', online: true },
        { nodeId: 'air', remoteId: 'air', label: 'Air', online: true },
      ]}
      onOpenChat={openChat}
      selection={selection}
      onCreate={vi.fn()}
    />
  )
}

const get = (name: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)
const click = (name: string) => act(async () => get(name)!.click())
const render = (items: WorkItem[], tasks?: ProjectTaskSummary[]) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <Pane items={items} tasks={tasks} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )

it('claims the thread immediately but waits for the width animation and cancels a stale mount', async () => {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++next, fn)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  await render([thread])
  rightPanelResizing.set(true)
  await click('work-row-2')
  expect(get('project-thread')).toBeTruthy()
  expect(get('embedded-chat')).toBeNull()
  rightPanelResizing.set(false)
  rightPanelResizing.set(true)
  expect(get('embedded-chat')).toBeNull()
  await click('project-thread-back')
  rightPanelResizing.set(false)
  expect(frames.size).toBe(0)
  expect(useCoordinatorUiStore.getState().embeddedThreadTabId).toBeUndefined()
  rightPanelResizing.set(true)
  await click('work-row-2')
  rightPanelResizing.set(false)
  expect(get('embedded-chat')).toBeNull()
  await act(async () => frames.forEach((fn) => fn(300)))
  expect(get('embedded-chat')?.textContent).toBe('chat:2/7')
})

it('keeps the list mounted and follows the selected chat through updates, only expanding on request', async () => {
  await render([thread, second])
  const list = get('project-overview')
  expect(get('project-tasks')).toBeNull()
  await click('work-row-2')
  expect(get('embedded-chat')?.textContent).toBe('chat:2/7')
  expect(useCoordinatorUiStore.getState().embeddedThreadTabId).toBe('chat:2')
  await render([second, { ...thread, state: 'needs_input', allowed: ['inspect'] }])
  expect(get('project-thread')?.textContent).toContain('Needs you')
  await click('project-thread-back')
  expect(get('project-overview')).toBe(list)
  expect(useCoordinatorUiStore.getState().embeddedThreadTabId).toBeUndefined()
  await act(async () => get('work-group-completed')!.querySelector('button')!.click())
  expect(get('work-follow-up-3')).toBeNull()
  await click('work-row-3')
  expect(get('embedded-chat')?.textContent).toBe('chat:3/7')
  expect(get('work-follow-up-dialog')).toBeNull()
  expect(openChat).not.toHaveBeenCalled()
  await click('project-thread-expand')
  expect(openChat).toHaveBeenCalledTimes(1)
  expect(openChat).toHaveBeenCalledWith({ chatId: 3, workspaceId: 7, title: second.title, subAgent: true })
})

it('shows a card and the thread working on it as one row, with sub-tasks under their parent', async () => {
  const task = (id: number, extra: Partial<ProjectTaskSummary> = {}): ProjectTaskSummary => ({
    id,
    number: id,
    repositoryId: 8,
    title: 'Card ' + id,
    status: 'todo',
    archived: false,
    ...extra,
  })
  await render(
    [{ ...thread, state: 'working' }, second],
    [
      task(10),
      task(11, { parentTaskId: 10, chatId: 2, status: 'in_progress' }),
      task(12, { parentTaskId: 10 }),
      task(13, { status: 'done' }),
    ],
  )
  const children = get('project-subtasks-10')!
  expect(children.querySelector('[data-testid="work-row-2"]')?.textContent).toContain('Card 11')
  expect(children.querySelector('[data-testid="project-task-12"]')).toBeTruthy()
  // Said once: the card's thread is not listed among the other threads again.
  expect(host.querySelectorAll('[data-testid="work-row-2"]')).toHaveLength(1)
  expect(get('project-task-13')).toBeNull()
  await click('work-row-2')
  expect(get('embedded-chat')?.textContent).toBe('chat:2/7')
  await click('project-thread-back')
  await click('work-task-2')
  expect(useNavigationStore.getState()).toMatchObject({
    boardTaskId: 11,
    main: { kind: 'board', logicalProjectId: 'release' },
  })
})

it("releases the chat on unlink and never mounts a writable panel for someone else's task", async () => {
  await render([thread])
  await click('work-row-2')
  await render([{ ...second, chat: { ...second.chat, chatId: 4 }, linkId: undefined, allowed: ['inspect'] }])
  expect(get('project-thread')).toBeNull()
  await click('work-row-4')
  expect(get('embedded-chat')).toBeNull()
  expect(useCoordinatorUiStore.getState().embeddedThreadTabId).toBeUndefined()
  expect(openChat).toHaveBeenCalledWith(expect.objectContaining({ chatId: 4 }))
})

it('routes only accepted member chats in a wrapped batch result to the right pane', async () => {
  const open = vi.fn()
  const runs = [
    { state: 'accepted', chat: thread.chat },
    { state: 'skipped', chat: second.chat },
    { state: 'accepted', chat: { ...thread.chat, nodeId: 'other' } },
    { state: 'accepted', chat: second.chat },
  ]
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <ProjectThreads.Provider value={{ items: [thread, second], nodeId: parent.nodeId, open }}>
          <ExternalAgentToolRenderer toolPart={{ output: { content: [{ text: JSON.stringify({ runs }) }] } }} />
        </ProjectThreads.Provider>
      </IntlProvider>,
    ),
  )
  const buttons = host.querySelectorAll('button')
  expect(buttons.length).toBe(2)
  await act(async () => buttons[1].click())
  expect(open).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledWith(3)
})

it('opens an accepted private worker receipt in Activity and leaves failed calls visible as tools', async () => {
  const open = vi.fn()
  const toolName = 'mcp__external_agent__helper_start'
  const output = { content: [{ text: JSON.stringify({ state: 'accepted', chat: thread.chat, task_id: 'ext-2' }) }] }
  expect(hasExternalAgentResult({ toolName, output })).toBe(true)
  expect(hasExternalAgentResult({ toolName, output: { state: 'failed' } })).toBe(false)
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <ProjectThreads.Provider value={{ items: [{ ...thread, worker: 'private' }], nodeId: parent.nodeId, open }}>
          <ExternalAgentToolRenderer toolPart={{ output }} />
        </ProjectThreads.Provider>
      </IntlProvider>,
    ),
  )
  await act(async () => host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith(2)
})

it('keeps equal numbered remote threads separate in the panel and in Workbench', async () => {
  useEditorStore.getState().openChatTab('chat:2')
  await render([thread, remote])
  const row = host.querySelector<HTMLButtonElement>('[data-node-id="air"] [data-testid="work-row-2"]')!
  expect(row.textContent).toContain('Air · xui-air')
  expect(row.textContent).toContain('Checks passed')
  await act(async () => row.click())
  expect(get('embedded-chat')?.textContent).toBe('chat:air:2/7')
  await render([remote, thread])
  expect(get('embedded-chat')?.textContent).toBe('chat:air:2/7')
  await click('project-thread-expand')
  expect(useProjectStore.getState().activeNodeId).toBe('air')
  expect(useEditorStore.getState().activeTabId).toBe('chat:air:2')
  expect(useCoordinatorUiStore.getState().threadOrigins[chatKey(remote.chat)]).toMatchObject({
    logicalProjectId: 'release',
  })
  expect(openChat).not.toHaveBeenCalled()
})

it('does not invent an agent row when the whole dispatch was cancelled', async () => {
  const cancelled = { operationId: 'op-1', state: 'cancelled' }
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <ProjectThreads.Provider value={{ items: [], nodeId: parent.nodeId, open: vi.fn() }}>
          <ExternalAgentToolRenderer toolPart={{ output: { content: [{ text: JSON.stringify(cancelled) }] } }} />
          <ExternalAgentToolRenderer toolPart={{ output: { runs: [cancelled] } }} />
        </ProjectThreads.Provider>
      </IntlProvider>,
    ),
  )
  expect(host.childElementCount).toBe(0)
})

it('shows the executor on its own machine and keeps diff links independent of thread navigation', async () => {
  const open = vi.fn()
  const openDelivery = vi.fn()
  const machines = [
    { nodeId: 'desktop', label: 'Studio', online: true },
    { nodeId: 'air', remoteId: 'air', label: 'Air', online: true },
  ]
  client.setQueryData(botKeys.list(), [{ id: 1, name: 'Local Bot', avatarId: 'fox' }])
  client.setQueryData(botKeys.list('air'), [{ id: 1, name: 'LunaQA', avatarId: 'whale' }])
  const items = [
    { ...thread, providerId: 'codex', state: 'working' as const },
    {
      ...remote,
      botId: 1,
      providerId: 'codex',
      changes: { messageUid: 'reply', count: 1, additions: 2, deletions: 0 },
    },
  ]
  const runs = items.map(({ chat }) => ({ chat, state: 'accepted' }))
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <ProjectThreads.Provider value={{ items, machines, nodeId: parent.nodeId, open, openDelivery }}>
            <ExternalAgentToolRenderer toolPart={{ output: { runs } }} />
          </ProjectThreads.Provider>
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  const [coding, bot, diff] = host.querySelectorAll('button')
  expect(coding.textContent).toContain('Codex')
  expect(coding.textContent).toContain('Working')
  expect(coding.querySelector('img')).toBeTruthy()
  expect(bot.querySelector('[data-bot-avatar=whale]')).toBeTruthy()
  expect(bot.textContent).toContain('LunaQA')
  expect(bot.textContent).toContain('Checks passed')
  expect(bot.textContent).toContain('Done')
  await act(async () => diff.click())
  expect(openDelivery).toHaveBeenCalledWith('remote')
  expect(open).not.toHaveBeenCalled()
  await act(async () => bot.click())
  expect(open).toHaveBeenCalledWith(2, 'air')
})

it('routes an accepted remote receipt to the exact machine in the project', async () => {
  const open = vi.fn()
  const runs = [thread, remote].map(({ chat }) => ({ chat, state: 'accepted' }))
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <ProjectThreads.Provider value={{ items: [thread, remote], nodeId: parent.nodeId, open }}>
          <ExternalAgentToolRenderer toolPart={{ output: { runs } }} />
        </ProjectThreads.Provider>
      </IntlProvider>,
    ),
  )
  const buttons = host.querySelectorAll('button')
  expect(buttons).toHaveLength(2)
  await act(async () => buttons[1].click())
  expect(open).toHaveBeenCalledWith(2, 'air')
})

it.each([thread, remote])('creates a board task without aliasing the source chat of $title', async (item) => {
  const create = vi.spyOn(api, 'createProjectTask').mockResolvedValue({ taskId: 99 })
  await render([item])
  await click('work-row-2')
  await click('thread-create-task')
  const dialog = document.querySelector<HTMLElement>('[data-testid="thread-task-dialog"]')!
  if (item === remote) expect(dialog.textContent).toContain('will not be linked')
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="thread-task-submit"]')!.click())
  expect(create).toHaveBeenCalledWith(
    'release',
    expect.objectContaining({
      repositoryId: 8,
      title: item.title,
      description: item.summary,
      sourceLinkId: item === remote ? undefined : '2',
    }),
  )
  expect(useNavigationStore.getState()).toMatchObject({
    boardTaskId: 99,
    main: { kind: 'board', logicalProjectId: 'release' },
  })
})

it('creates and opens tasks on the remote Project host for work executed on this machine', async () => {
  const hostProject = {
    ...project,
    coordinatorRef: { ...project.coordinatorRef, nodeId: 'air' },
    links: [
      ...project.links,
      {
        linkId: 'remote-repo',
        target: { nodeId: 'air', kind: 'repository' as const, id: 8 },
        origin: 'manual' as const,
      },
    ],
  }
  const create = vi.spyOn(apiFor('air'), 'createProjectTask').mockResolvedValue({ taskId: 100 })
  const localCreate = vi.spyOn(api, 'createProjectTask')
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <ProjectOverview
            project={hostProject}
            remoteHost="air"
            selection={createStore<{ chat?: WorkItem['chat'] }>(() => ({ chat: thread.chat }))}
            work={{ items: [thread], unavailableNodes: [] }}
            machines={[
              { nodeId: 'air', remoteId: 'air', label: 'Air', online: true },
              { nodeId: 'desktop', label: 'Studio', online: true },
            ]}
            error={null}
            onOpenChat={openChat}
            onCreate={vi.fn()}
          />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  expect(get('embedded-chat')?.textContent).toBe('chat:2/7')
  await click('thread-create-task')
  const dialog = document.querySelector<HTMLElement>('[data-testid="thread-task-dialog"]')!
  expect(dialog.textContent).toContain('xui-air')
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="thread-task-submit"]')!.click())
  expect(localCreate).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledWith('release', expect.objectContaining({ repositoryId: 8, sourceLinkId: undefined }))
  expect(useNavigationStore.getState()).toMatchObject({
    boardTaskId: 100,
    main: { kind: 'board', logicalProjectId: 'release', nodeId: 'air' },
  })
})

it('uses saved PRs for the list and checks the execution machine only when a PR is opened', async () => {
  const url = 'https://github.com/acme/site/pull/42'
  const snapshot = {
    title: 'Cache the page',
    state: 'OPEN' as const,
    isDraft: false,
    headRefOid: 'a'.repeat(40),
    baseRefOid: 'b'.repeat(40),
    headRefName: 'cache',
    baseRefName: 'main',
    reviewDecision: 'APPROVED',
    mergeStateStatus: 'CLEAN',
    autoMerge: false,
    additions: 2,
    deletions: 1,
    changedFiles: 1,
    checks: { passed: 1, failed: [], pending: 0 },
    fetchedAt: 100,
  }
  const items = [
    { ...remote, pulls: [{ url, snapshot }] },
    { ...second, pulls: [{ url }] },
  ]
  const local = vi.spyOn(api, 'threadPull')
  const check = vi.spyOn(apiFor('air'), 'threadPull').mockResolvedValue({
    details: {
      ...snapshot,
      body: 'Improves rendering.',
      reviews: [],
      runs: [{ name: 'macOS', status: 'SUCCESS' }],
      comments: [
        { author: 'ana', body: 'Looks good' },
        { author: 'lee', body: 'Add coverage', path: 'cache.ts', line: 14 },
      ],
    },
  })
  const select = vi.fn()
  const show = (target?: { linkId: string; url: string }) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <PullRequests
              project={project}
              items={items}
              machines={[{ nodeId: 'air', remoteId: 'air', label: 'Air', online: true }]}
              target={target}
              onSelect={select}
              onOpen={openChat}
            />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
  await show()
  await show()
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(host.textContent).toContain('Approved · Checks passed')
  expect(host.textContent).toContain('+2−1')
  expect(host.textContent).toContain('acme/site #42')
  expect(check).not.toHaveBeenCalled()
  await act(async () => host.querySelector('button')!.click())
  const target = { linkId: 'remote', url }
  expect(select).toHaveBeenCalledWith(target)
  await show(target)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  await show(target)
  expect(host.textContent).toContain('Improves rendering.')
  expect(check).toHaveBeenCalledWith(2, 'remote', { action: 'view', url })
  const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)!
  await act(async () => button('Merge PR').click())
  await act(async () => button('Cancel').click())
  const selectTab = (label: string) =>
    act(async () => {
      button(label).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
  expect(host.textContent).not.toContain('Files changed')
  expect(host.querySelector('[aria-label="Review changes"]')).not.toBeNull()
  await selectTab('Monitoring')
  expect(host.textContent).toContain('Watch pull requests')
  expect(host.textContent).toContain('Project default')
  await selectTab('Comments')
  expect(host.textContent).toContain('Looks good')
  expect(host.textContent).toContain('cache.ts L14')
  expect(host.textContent).toContain('Add coverage')
  await selectTab('Checks')
  expect(host.textContent).toContain('macOSSUCCESS')
  expect(check).toHaveBeenCalledTimes(1)
  expect(local).not.toHaveBeenCalled()
})

it("hands its New buttons to the phone's floating glass, and takes them back when it leaves", async () => {
  const setFooter = vi.fn<(footer?: MobileHeaderFooter) => void>()
  const phone = {
    select() {},
    setTitle() {},
    setFooter,
    native: true,
    previewingThreads: false,
    setPreviewingThreads() {},
    contentOffset: '98px',
    keyboardOpen: false,
  }
  const show = (shown: boolean) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <PhonePanels.Provider value={phone}>{shown && <Pane items={[thread]} />}</PhonePanels.Provider>
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
  await show(true)
  expect(setFooter.mock.lastCall?.[0]?.actions.map((a) => a.label)).toEqual(['New thread', 'Add existing chat'])
  expect(get('project-overview')!.style.paddingTop).toContain('98px')
  expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'New')).toBe(false)
  await show(false)
  expect(setFooter).toHaveBeenLastCalledWith(undefined)
})
