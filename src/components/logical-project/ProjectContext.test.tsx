// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { LogicalProject } from '@shared/coordinators'
import { api } from '@/lib/api'
import { CoordinatorPanel, CoordinatorPanelProvider, CoordinatorSlot } from '@/components/coordinator/CoordinatorPanels'
import { ProjectContext } from './ProjectContext'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false, useIsMobileShell: () => false }))
vi.mock('@/lib/coordinator-events', () => ({
  ensureCoordinatorEvents: () => {},
  projectsPollInterval: () => false,
  workPollInterval: () => false,
}))

it('loads Context on demand and shows offline status only on linked resources', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const project: LogicalProject = {
    logicalProjectId: 'p',
    name: 'Release',
    description: '',
    instructions: '',
    version: 1,
    coordinatorRef: { chatId: 2, nodeId: 'studio', owner: { kind: 'project', logicalProjectId: 'p' } },
    archived: false,
    createdAt: 1,
    updatedAt: 1,
    links: [{ linkId: 'repo', origin: 'manual', target: { nodeId: 'air', kind: 'repository', id: 8 } }],
  }
  const machines = vi.spyOn(api, 'delegationMachines').mockResolvedValue({
    machines: [
      { nodeId: 'studio', label: 'Studio', current: true, online: true },
      { nodeId: 'air', label: 'Linked Air', current: false, paired: true, online: false },
      { nodeId: 'mini', label: 'Unrelated Mini', current: false, paired: true, online: false },
    ],
  })
  vi.spyOn(api, 'agentList').mockResolvedValue({ agents: [] })
  vi.spyOn(api, 'coordinatorMemory').mockResolvedValue({ text: '', revision: 'initial' })
  vi.spyOn(api, 'projectRules').mockResolvedValue({ text: '', revision: 'initial' })
  vi.spyOn(api, 'coordinatorWork').mockResolvedValue({ items: [], unavailableNodes: [] })
  const render = (active: boolean) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <CoordinatorPanelProvider>
              <CoordinatorSlot section="context" active={active} />
              <CoordinatorPanel section="context">
                <ProjectContext project={project} />
              </CoordinatorPanel>
            </CoordinatorPanelProvider>
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
  try {
    await render(false)
    expect(machines).not.toHaveBeenCalled()
    await render(true)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(host.textContent).toContain('View project tasks on board')
    expect(host.textContent).toContain('Linked Air · Offline')
    expect(host.textContent).not.toContain('Unrelated Mini')
    const board = host.querySelector('section:last-child button')
    expect(board).toBeTruthy()
    await render(false)
    expect(host.contains(board)).toBe(true)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
