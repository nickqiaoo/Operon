// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, expect, it, vi } from 'vitest'
import { ScheduledTray } from './ScheduledTray'

const START = new Date('2026-12-30T10:00:00').getTime()

vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  requestVia: async () => [{ id: 'a', sendAt: START + 5000, preview: 'hello', state: 'pending' }],
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('says that a message waits once its time comes during a turn', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ now: START })
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en">
          <ScheduledTray chatId={1} busy visible />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(host.textContent).toContain('hello')
  expect(host.textContent).not.toContain('Waiting for current turn')

  // The server answers the same all along, so nothing but the clock changes.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000)
  })
  expect(host.textContent).toContain('Waiting for current turn')
  act(() => root.unmount())
})
