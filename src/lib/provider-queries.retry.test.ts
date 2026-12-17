// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './api'
import { providerModelsQuery, type ProviderModelsResponse } from './provider-queries'

vi.mock('./api', () => ({ api: { getProviderModels: vi.fn() } }))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  onlineManager.setOnline(true)
})

it('backs off even with a nonempty fallback and stops polling after recovery', async () => {
  vi.useFakeTimers()
  const client = new QueryClient()
  const query = providerModelsQuery('antigravity')
  const request = vi.mocked(api.getProviderModels)
  const pending: ProviderModelsResponse = { modelsPending: true, models: [{ modelId: 'default', name: 'Default' }] }
  client.setQueryData(query.queryKey, { ...pending, modelAttempts: 1 })
  const intervals = [5000, 15000, 30000, 60000, 300000]
  for (let i = 2; i <= intervals.length; i++) request.mockResolvedValueOnce({ ...pending, modelAttempts: i })
  request.mockResolvedValueOnce({ models: [{ modelId: 'live', name: 'Live' }] })
  const unsubscribe = new QueryObserver(client, query).subscribe(() => {})
  try {
    for (const [index, delay] of intervals.entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(request).toHaveBeenCalledTimes(index)
      await vi.advanceTimersByTimeAsync(1)
      expect(request).toHaveBeenCalledTimes(index + 1)
    }
    await vi.advanceTimersByTimeAsync(600000)
    expect(request).toHaveBeenCalledTimes(5)
    expect(client.getQueryData(query.queryKey)?.models?.[0].modelId).toBe('live')
  } finally {
    unsubscribe()
    client.clear()
  }
})

it('retries a fresh cached result immediately on reconnect', async () => {
  const client = new QueryClient()
  client.mount()
  const query = providerModelsQuery('antigravity')
  client.setQueryData(query.queryKey, { modelsPending: true, modelSource: 'cached', modelAttempts: 5 })
  const request = vi.mocked(api.getProviderModels).mockResolvedValueOnce({ models: [{ name: 'Live' }] })
  const unsubscribe = new QueryObserver(client, query).subscribe(() => {})
  try {
    expect(request).not.toHaveBeenCalled()
    onlineManager.setOnline(false)
    onlineManager.setOnline(true)
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  } finally {
    unsubscribe()
    client.unmount()
    client.clear()
  }
})
