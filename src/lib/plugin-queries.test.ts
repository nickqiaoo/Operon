import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { invalidateAfterPluginChange, pluginKeys } from './plugin-queries'

it('waits for the plugin list, not for the slow app list, after a plugin changes', async () => {
  const client = new QueryClient()
  let appCalls = 0
  const apps = vi.fn(() => (++appCalls === 1 ? Promise.resolve([]) : new Promise<never[]>(() => {})))
  let version = 0
  const plugins = vi.fn(async () => ++version)
  const stops = [
    new QueryObserver(client, { queryKey: ['mcp-apps', 'catalog', 'local'], queryFn: apps }).subscribe(() => {}),
    new QueryObserver(client, { queryKey: pluginKeys.installed(), queryFn: plugins }).subscribe(() => {}),
  ]
  await vi.waitFor(() => expect(client.isFetching()).toBe(0))

  await invalidateAfterPluginChange(client)

  expect(client.getQueryData(pluginKeys.installed())).toBe(2)
  // Still loading in the background.
  expect(apps).toHaveBeenCalledTimes(2)
  expect(client.isFetching({ queryKey: ['mcp-apps'] })).toBe(1)
  for (const stop of stops) stop()
})
