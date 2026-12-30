// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { settingsKeys } from '@/lib/settings-queries'
import { CliPathSetting } from './CliPathSetting'

vi.mock('@/lib/api', () => ({
  api: {
    cliPathsGet: vi.fn(),
    cliInstallations: vi.fn(),
    cliDiscoverWsl: vi.fn(),
    cliPathVersionProbe: vi.fn(),
    cliPathSet: vi.fn(),
  },
}))

it('scans only the chosen distribution and saves the selected installation explicitly', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const windows = 'C:\\Users\\A B\\.local\\bin\\claude.exe'
  const linux = String.raw`\\wsl.localhost\Ubuntu\home\me\.local\bin\claude`
  const initial = { windows: true, command: 'claude', available: true, resolvedPath: windows, source: 'auto' as const }
  const configs: Awaited<ReturnType<typeof api.cliPathsGet>> = { 'claude-code': initial }
  vi.mocked(api.cliPathsGet).mockImplementation(async () => ({ ...configs }))
  vi.mocked(api.cliInstallations).mockResolvedValue({ native: [windows], distros: ['Debian', 'Ubuntu'] })
  vi.mocked(api.cliPathVersionProbe).mockResolvedValue({ version: '2.0.0' })
  vi.mocked(api.cliDiscoverWsl).mockResolvedValueOnce({ path: null }).mockResolvedValue({ path: linux })
  vi.mocked(api.cliPathSet).mockImplementation(async (id, path) => {
    const info = (configs[id] = path
      ? { ...initial, path, resolvedPath: path, wslDistro: 'Ubuntu', source: 'manual' as const }
      : initial)
    return { success: true, available: true, info }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  const root = createRoot(container)
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  const click = (label: string) => act(async () => button(label)!.click())
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <CliPathSetting adapterId="claude-code" label="CLI" description="Description" />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    for (let i = 0; !button('Scan WSL · Debian') && i < 25; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
    }
    expect(api.cliDiscoverWsl).not.toHaveBeenCalled()
    expect(button('Save')?.disabled).toBe(true)
    await click('Scan WSL · Debian')
    expect(container.querySelector('[role=status]')?.textContent).toContain('Could not find claude in Debian')
    await click('Scan WSL · Ubuntu')
    expect(api.cliDiscoverWsl).toHaveBeenLastCalledWith('claude-code', 'Ubuntu')
    expect(container.querySelector('input')?.value).toBe(linux)
    expect(api.cliPathSet).not.toHaveBeenCalled()
    await click('Save')
    expect(api.cliPathSet).toHaveBeenCalledWith('claude-code', linux)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(client.getQueryData(settingsKeys.cliVersion('claude-code', linux))).toEqual({ version: '2.0.0' })
    vi.mocked(api.cliPathVersionProbe).mockClear()
    await act(async () => {
      await client.invalidateQueries({ queryKey: settingsKeys.cliPaths() })
    })
    expect(api.cliPathVersionProbe).not.toHaveBeenCalled()
    await click(windows)
    expect(container.querySelector('input')?.value).toBe(windows)
    await click('Windows (automatic)')
    await click('Save')
    expect(api.cliPathSet).toHaveBeenLastCalledWith('claude-code', undefined)
  } finally {
    await act(async () => root.unmount())
    client.clear()
  }
})
