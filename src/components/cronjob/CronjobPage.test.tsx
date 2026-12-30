// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation-store'
import { useEditorStore } from '@/stores/editor-store'
import { CronjobPage } from './CronjobPage'

const mocks = vi.hoisted(() => ({
  online: true,
  extraNodes: [] as string[],
  local: { cronjobList: vi.fn(), cronjobRun: vi.fn() },
  remote: {
    cronjobList: vi.fn(),
    cronjobHistory: vi.fn(),
    cronjobRun: vi.fn(),
    getProviders: vi.fn(),
    projectListWithWorkspaces: vi.fn(),
    chatHistoryGet: vi.fn(),
    canvasWorkflowList: vi.fn(),
    getProviderModels: vi.fn(),
  },
}))
vi.mock('@/lib/api', () => ({
  api: mocks.local,
  apiFor: (node?: string) => (node === 'air' ? mocks.remote : mocks.local),
}))
vi.mock('@/lib/coordinator-machines', () => ({
  useProjectMachines: () => [
    { nodeId: 'local', label: 'Studio', online: true },
    { nodeId: 'air', remoteId: 'air', label: 'MacBook Air', online: mocks.online },
    ...mocks.extraNodes.map((nodeId) => ({ nodeId, remoteId: nodeId, label: 'MacBook Air', online: false })),
  ],
}))
vi.mock('@/lib/event-stream', () => ({ subscribeEvents: () => ({ close: vi.fn() }) }))
vi.mock('@/lib/analytics', () => ({ trackEvent: vi.fn() }))
vi.mock('@/lib/mcp-app-navigation', () => ({ openWorkflowApp: vi.fn() }))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false, useIsMobileShell: () => false }))

it('keeps offline notices in the machine picker and distinguishes paired nodes with the same name', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  mocks.online = false
  mocks.extraNodes = ['second-air', 'third-air', 'fourth-air']
  mocks.local.cronjobList.mockResolvedValue({
    cronjobs: [{ id: 1, taskType: 'chat', name: 'Local build', enabled: true, schedule: { time: '10:00', days: [2] } }],
  })
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <IntlProvider locale="en" messages={{}}>
            <CronjobPage onOpenChat={vi.fn()} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
    expect(container.textContent).toContain('Local build')
    expect(container.textContent).not.toContain('Offline')
    const filter = container.querySelector<HTMLButtonElement>('[aria-label="Filter by machine"]')!
    expect(filter.textContent).toBe('All machines')
    await act(async () => filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const options = [...document.querySelectorAll('[role="option"]')]
    expect(options.filter((item) => item.textContent?.includes('Offline'))).toHaveLength(4)
    expect(options.map((item) => item.textContent)).toContain('MacBook Air (air)Offline')
    const second = options.find((item) => item.textContent?.includes('second-a'))!
    await act(async () => second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(filter.textContent).toBe('MacBook Air (second-a)')
    expect(container.textContent?.match(/Offline/g)).toHaveLength(1)
    expect(container.textContent).not.toContain('Local build')
  } finally {
    act(() => root.unmount())
    container.remove()
    queryClient.clear()
    mocks.online = true
    mocks.extraNodes = []
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    vi.unstubAllGlobals()
  }
})

it('opens the right schedule and chat when ids collide and disables cached controls offline', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const openLocal = vi.fn()
  const job = { id: 9, taskType: 'chat', enabled: true, prompt: 'Build', schedule: { time: '10:00', days: [2] } }
  mocks.local.cronjobList.mockResolvedValue({ cronjobs: [{ ...job, name: 'Local build' }] })
  mocks.remote.cronjobList.mockResolvedValue({ cronjobs: [{ ...job, name: 'Remote build' }] })
  mocks.remote.projectListWithWorkspaces.mockResolvedValue({
    projects: [{ id: 5, name: 'Air project', workspaces: [{ id: 6, name: 'Air workspace', worktreePath: '/air' }] }],
  })
  mocks.remote.getProviders.mockResolvedValue([{ id: 'fake', label: 'Air agent', logo: 'fake' }])
  mocks.remote.canvasWorkflowList.mockResolvedValue({ workflows: [] })
  mocks.remote.getProviderModels.mockResolvedValue({ models: [] })
  mocks.remote.cronjobRun.mockResolvedValue({ success: true })
  mocks.remote.cronjobHistory.mockResolvedValue({
    history: [
      {
        jobId: 9,
        chatId: 12,
        title: 'Last build',
        timestamp: Date.now(),
        status: 'success',
      },
    ],
  })
  mocks.remote.chatHistoryGet.mockResolvedValue({ workspaceId: null })
  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <IntlProvider locale="en" messages={{}}>
            <CronjobPage onOpenChat={openLocal} />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!
  try {
    await render()
    await settle()
    expect(button('Local build').textContent).toContain('Studio')
    expect(button('Remote build').textContent).toContain('MacBook Air')
    await act(async () => button('New schedule').click())
    const dialogButton = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
        b.textContent?.includes(text),
      )!
    await act(async () => dialogButton('MacBook Air').click())
    await settle()
    expect(useNavigationStore.getState().scheduleEditor).toMatchObject({ kind: 'new', nodeId: 'air' })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Air workspace')
    expect(mocks.remote.canvasWorkflowList).toHaveBeenCalled()
    expect(mocks.remote.getProviderModels).toHaveBeenCalledWith('fake')
    await act(async () => dialogButton('Cancel').click())
    await act(async () => button('Remote build').click())
    await settle()
    expect(mocks.remote.cronjobHistory).toHaveBeenCalledWith(9)
    expect(container.querySelector('h1')?.textContent).toBe('Remote build')
    await act(async () => button('Run now').click())
    expect(mocks.remote.cronjobRun).toHaveBeenCalledWith(9)
    expect(mocks.local.cronjobRun).not.toHaveBeenCalled()
    mocks.online = false
    await render()
    expect(button('Run now').disabled).toBe(true)
    expect(button('Last build').disabled).toBe(true)
    mocks.online = true
    await render()
    await settle()
    await act(async () => button('Last build').click())
    expect(openLocal).not.toHaveBeenCalled()
    expect(useEditorStore.getState().activeTabId).toBe('chat:air:12')
    expect(useNavigationStore.getState().main.kind).toBe('workbench')
  } finally {
    act(() => root.unmount())
    container.remove()
    queryClient.clear()
    vi.unstubAllGlobals()
  }
})
