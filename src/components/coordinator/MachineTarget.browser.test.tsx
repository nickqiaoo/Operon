import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { userEvent } from '@vitest/browser/context'
import { afterEach, expect, it, vi } from 'vitest'
import { api, apiFor } from '@/lib/api'
import { EnvSettings } from '@/components/settings/EnvSettings'
import { CreateOnMachine, MachineScope, MachineSelect, useMachineTarget } from './MachineTarget'

vi.mock('./Directory', () => ({
  useDirectoryMachines: () => ({
    machines: [
      { label: 'Studio', online: true },
      { label: 'Air', online: true, nodeId: 'air' },
      { label: 'Offline host', online: false, nodeId: 'offline' },
    ],
  }),
}))

afterEach(() => vi.restoreAllMocks())

// The first click waits for the page to settle, which takes over a second beside the other tests.
const click = (element: Element) => userEvent.click(element, { timeout: 5000 })

function Page() {
  const target = useMachineTarget()
  const [creating, setCreating] = useState(false)
  return (
    <>
      <MachineSelect target={target} />
      <MachineScope nodeId={target.nodeId}>
        <EnvSettings />
      </MachineScope>
      <button id="create" onClick={() => setCreating(true)}>
        Create
      </button>
      {creating && (
        <CreateOnMachine onClose={() => setCreating(false)}>
          {(nodeId) => <span data-testid="destination">{nodeId ?? 'local'}</span>}
        </CreateOnMachine>
      )}
    </>
  )
}

it('loads and saves settings on the selected machine without setting a creation default', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const client = new QueryClient()
  const air = apiFor('air')
  vi.spyOn(api, 'envGetAll').mockResolvedValue({ vars: { KEY: 'studio' } })
  vi.spyOn(air, 'envGetAll').mockResolvedValue({ vars: { KEY: 'air' } })
  const save = vi.spyOn(air, 'envSave').mockResolvedValue({ success: true })
  const local = vi.spyOn(api, 'envSave').mockResolvedValue({ success: true })
  const value = () => host.querySelector<HTMLInputElement>('input[placeholder=value]')
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <Page />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    await expect.poll(() => value()?.value).toBe('studio')
    await act(async () => click(host.querySelector('[data-testid=machine-target]')!))
    await act(async () =>
      click([...document.querySelectorAll('[role=option]')].find((el) => el.textContent === 'Air')!),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    await expect.poll(() => value()?.value).toBe('air')
    await act(async () => userEvent.fill(value()!, 'new'))
    await act(async () => click(host.querySelector('[data-testid=settings-env-save]')!))
    expect(save).toHaveBeenCalledWith({ KEY: 'new' })
    expect(local).not.toHaveBeenCalled()
    await act(async () => click(host.querySelector('#create')!))
    expect(document.querySelector('[data-testid=destination]')).toBeNull()
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
    expect(buttons.find((el) => el.textContent?.includes('Offline host'))?.disabled).toBe(true)
    await act(async () => click(buttons.find((el) => el.textContent === 'Studio')!))
    expect(host.querySelector('[data-testid=destination]')?.textContent).toBe('local')
  } finally {
    await act(async () => root.unmount())
    client.clear()
    host.remove()
  }
})
