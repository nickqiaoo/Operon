// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { DelegationMachine } from '@shared/delegations'
import { MachineActionsContext, type PairMachineRequest } from '@/components/web/MachineSwitcher'
import { MobileMachineRows } from './MobileMachineRows'

const machines: DelegationMachine[] = [
  { nodeId: 'offline', label: 'Old host', online: false, current: false, paired: true },
  { nodeId: 'studio', label: 'Studio.local', online: true, current: false, paired: false },
  { nodeId: 'air', label: 'Air', online: true, current: true, paired: true },
]
vi.mock('@/lib/delegation-queries', () => ({
  delegationKeys: { all: ['delegations'] },
  delegationMachinesQuery: () => ({ queryKey: ['delegations', 'machines'], queryFn: async () => ({ machines }) }),
}))
const loadRemoteProjects = vi.fn(async () => {})
vi.mock('@/stores/project-store', () => ({
  useProjectStore: (pick: (s: { loadRemoteProjects: typeof loadRemoteProjects }) => unknown) =>
    pick({ loadRemoteProjects }),
}))

it('shows machine status without a selection label and keeps manual pairing as a fallback', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const requests: PairMachineRequest[] = []
  const actions = {
    label: 'Air',
    onSignOut: () => {},
    onPairMachine: (r: PairMachineRequest) => {
      requests.push(r)
    },
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en">
          <MachineActionsContext.Provider value={actions}>
            <MobileMachineRows accountless={false} />
          </MachineActionsContext.Provider>
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  const rows = [...container.querySelectorAll('[data-testid^=mobile-machine-]')]
  expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
    'mobile-machine-air',
    'mobile-machine-studio',
    'mobile-machine-offline',
  ])
  expect(rows[0].textContent).toContain('Online')
  expect(rows[0].textContent).not.toContain('Connected')
  expect(rows[2].textContent).toContain('Offline')
  // Only the online machine this device has not paired with offers pairing.
  expect(rows.map((row) => row.querySelector('button')?.textContent ?? null)).toEqual([null, 'Pair', null])

  await act(async () => rows[1].querySelector('button')!.click())
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ nodeId: 'studio', label: 'Studio' })
  await act(async () => {
    requests[0].onPaired()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(loadRemoteProjects).toHaveBeenCalledWith('studio')
  root.unmount()
})
