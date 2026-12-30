// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { useProjectStore } from '@/stores/project-store'
import { useTaskStore } from '@/stores/task-store'
import type { Agent } from '@/types/channel'
import type { LogicalProject } from '@shared/coordinators'
import { DispatchTaskDialog } from './DispatchTaskDialog'

vi.mock('@/components/ai-elements/model-selector', async (original) => ({
  ...(await original<typeof import('@/components/ai-elements/model-selector')>()),
  ModelSelectorLogo: () => null,
}))

type Props = ComponentProps<typeof DispatchTaskDialog>
const card: Props['task'] = {
  id: 5,
  number: 12,
  title: 'Round prices',
  projectId: 8,
  assignedAgentId: null,
  workspaceId: null,
  workspaceMode: 'new',
  executionChatId: null,
}
const bot: Agent = {
  id: 2,
  name: 'Reviewer',
  provider: 'codex',
  model: 'gpt-6',
  instructions: '',
  permissionMode: '',
  thinkingLevel: '',
  canDelegate: false,
  env: [],
  createdAt: 1,
}
const workspace = (id: number, extra: object = {}) => ({
  id,
  name: 'ws-' + id,
  branchName: 'main',
  worktreePath: '/shop/' + id,
  ...extra,
})
const dispatch = vi.fn()
const onClose = vi.fn()
const select = (label: string) => document.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')
const enter = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
const options = () => Array.from(document.querySelectorAll('[role="option"]'))
const option = (text: string) => options().find((el) => el.textContent?.includes(text))!
const submit = () => document.querySelector<HTMLButtonElement>('[data-testid="dispatch-task-submit"]')!
let root: ReturnType<typeof createRoot>
let client: QueryClient

const render = async (task: Partial<Props['task']> = {}, props: Partial<Props> = {}) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <DispatchTaskDialog task={{ ...card, ...task }} agents={[bot]} onClose={onClose} {...props} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  for (let i = 0; i < 20 && (submit().disabled || (!task.assignedAgentId && !select('Model'))); i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
}

beforeEach(() => {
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
  HTMLElement.prototype.scrollIntoView = vi.fn()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
  vi.spyOn(api, 'getProviders').mockResolvedValue(
    ['codex', 'grok'].map((id) => ({ id, available: true, label: id === 'codex' ? 'Codex' : 'Grok', logo: '' })),
  )
  vi.spyOn(api, 'getProviderModels').mockImplementation(async (id) => ({
    models: [
      { id: id + '-1', name: id + ' one' },
      { id: id + '-2', name: id + ' two' },
    ],
  }))
  vi.spyOn(api, 'logicalProjectList').mockResolvedValue({ items: [] })
  useTaskStore.setState({ dispatch })
  useProjectStore.setState({
    projectsLoaded: true,
    projects: [
      {
        id: 8,
        name: 'shop',
        rootPath: '/shop/1',
        createdAt: 1,
        updatedAt: 1,
        workspaces: [
          workspace(1),
          workspace(2),
          workspace(3, { task: { id: 9 } }),
          workspace(4, { missing: true }),
          workspace(5, { originChatId: 70 }),
        ],
      },
    ],
  })
  dispatch.mockResolvedValue(undefined)
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  useProjectStore.setState({ projects: [], projectsLoaded: false })
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dispatch.mockReset()
  onClose.mockReset()
})

it('starts nothing until it is confirmed, then sends the agent and a new worktree', async () => {
  await render()
  expect(document.body.textContent).toContain('Dispatch #12')
  expect(dispatch).not.toHaveBeenCalled()
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenCalledWith(5, { providerId: 'codex', model: 'codex-1', workspaceMode: 'new' })
  expect(onClose).toHaveBeenCalled()
})

it('only fills in the Bot a card is assigned to, and offers the workspaces nobody else owns', async () => {
  await render({ assignedAgentId: 2 })
  expect(select('Runs with')?.textContent).toContain('Reviewer')
  await enter(select('Works in')!)
  expect(options().map((el) => el.textContent)).toEqual(['New worktree', 'shop / ws-1', 'shop / ws-2'])
  await enter(option('ws-2'))
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenCalledWith(5, { assignedAgentId: 2, workspaceMode: 'shared', workspaceId: 2 })
})

it("offers a Project's card to agents only", async () => {
  await render({ assignedAgentId: 2, project: { logicalProjectId: 'p', name: 'Store' } })
  expect(select('Runs with')).toBeNull()
  expect(document.body.textContent).toContain('Starts a thread in Store')
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenCalledWith(5, expect.objectContaining({ providerId: 'codex' }))
})

it('can put the card on a Project, which leaves Bots out', async () => {
  const project = (id: string, name: string, extra: Partial<LogicalProject> = {}): LogicalProject =>
    ({
      logicalProjectId: id,
      name,
      description: '',
      instructions: '',
      createdAt: 1,
      archived: false,
      links: [],
      coordinatorRef: { nodeId: 'n', chatId: 1, owner: { kind: 'project', logicalProjectId: id } },
      ...extra,
    }) as LogicalProject
  vi.mocked(api.logicalProjectList).mockResolvedValue({
    items: [
      project('a', 'Blog'),
      project('b', 'Store', {
        links: [{ linkId: 'l', origin: 'manual', target: { nodeId: 'n', kind: 'repository', id: 8 } }],
      }),
      project('c', 'Old', { archived: true }),
    ],
  })
  await render({ assignedAgentId: 2 })
  expect(select('Runs with')?.textContent).toContain('Reviewer')
  for (let i = 0; i < 20 && !select('Project'); i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  await enter(select('Project')!)
  // The one that works in this repository first.
  expect(options().map((el) => el.textContent)).toEqual(['No project', 'Store', 'Blog'])
  await enter(option('Store'))
  expect(document.body.textContent).toContain('Starts a thread in Store')
  expect(select('Runs with')).toBeNull()
  for (let i = 0; i < 20 && submit().disabled; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenCalledWith(5, {
    providerId: 'codex',
    model: 'codex-1',
    workspaceMode: 'new',
    logicalProjectId: 'b',
  })
})

it('starts from who worked on it last, or from the agent it was dropped on', async () => {
  const last = {
    executionChatId: 7,
    conversation: { chatId: 7, title: '', workspaceId: 1, providerId: 'grok', model: 'grok-2', logicalProjectId: null },
  }
  await render(last)
  expect(select('Agent')?.textContent).toContain('Grok')
  expect(select('Model')?.textContent).toContain('grok two')
  expect(select('Works in')?.textContent).toContain("This task's worktree")
  await act(async () => root.render(null))
  await render(last, { providerId: 'codex' })
  expect(select('Agent')?.textContent).toContain('Codex')
})

it('stays open when the dispatch is refused', async () => {
  dispatch.mockRejectedValue(new Error('still being worked on'))
  await render()
  await act(async () => submit().click())
  expect(onClose).not.toHaveBeenCalled()
  expect(submit().disabled).toBe(false)
})

it("runs in the agent's auto-approval mode unless another is picked, and keeps the one it had", async () => {
  const modes = ['requestApproval', 'approveForMe', 'plan'].map((id) => ({ id, name: id }))
  vi.mocked(api.getProviderModels).mockImplementation(async (id) => ({
    models: [{ id: id + '-1', name: id + ' one' }],
    modes:
      id === 'grok'
        ? [
            { id: 'default', name: 'Ask' },
            { id: 'auto', name: 'Auto' },
          ]
        : modes,
  }))
  await render()
  expect(select('Permission mode')?.textContent).toBe('approveForMe')
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenLastCalledWith(5, expect.objectContaining({ modeId: 'approveForMe' }))
  await enter(select('Permission mode')!)
  await enter(option('requestApproval'))
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenLastCalledWith(5, expect.objectContaining({ modeId: 'requestApproval' }))
  // Another agent's modes are its own.
  await enter(select('Agent')!)
  await enter(option('Grok'))
  for (let i = 0; i < 20 && submit().disabled; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  expect(select('Permission mode')?.textContent).toBe('Auto')

  await act(async () => root.render(null))
  await render({
    executionChatId: 7,
    conversation: {
      chatId: 7,
      title: '',
      workspaceId: 1,
      providerId: 'codex',
      model: 'codex-1',
      modeId: 'plan',
      logicalProjectId: null,
    },
  })
  expect(select('Permission mode')?.textContent).toBe('plan')
})

it('falls back to asking on a model without auto mode, and returns to auto on one that has it', async () => {
  vi.mocked(api.getProviders).mockResolvedValue([
    { id: 'claude-code', available: true, label: 'Claude Code', logo: '' },
  ])
  vi.mocked(api.getProviderModels).mockResolvedValue({
    models: [],
    modes: [
      { id: 'default', name: 'Default' },
      { id: 'auto', name: 'Auto' },
    ],
    configOptions: [
      {
        category: 'model',
        options: [
          { value: 'haiku', name: 'Haiku', supportsAutoMode: false },
          { value: 'opus', name: 'Opus' },
        ],
      },
    ],
  })
  await render()
  expect(select('Permission mode')?.textContent).toBe('Default')
  const pick = async (name: string) => {
    await act(async () => select('Model')!.click())
    await act(async () => option(name).dispatchEvent(new MouseEvent('click', { bubbles: true })))
  }
  await pick('Opus')
  expect(select('Permission mode')?.textContent).toBe('Auto')
  await act(async () => submit().click())
  expect(dispatch).toHaveBeenLastCalledWith(5, expect.objectContaining({ model: 'opus', modeId: 'auto' }))
})
