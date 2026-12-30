// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileConversationRow } from '@/components/mobile/MobileConversationRow'

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers({ now: new Date('2026-12-29T10:00:30Z') })
})
afterEach(() => vi.useRealTimers())

// A real row, not one written here: test files do not go through React Compiler,
// which is what stops a time that is worked out while rendering.
it('counts on while a row is on screen, and leaves no timer behind', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const updatedAt = Date.now() - 5 * 60_000
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MobileConversationRow icon={null} label="Chat" updatedAt={updatedAt} />
      </IntlProvider>,
    ),
  )
  expect(host.textContent).toBe('Chat5m')
  await act(async () => vi.advanceTimersByTime(2 * 60_000))
  expect(host.textContent).toBe('Chat7m')
  await act(async () => root.unmount())
  expect(vi.getTimerCount()).toBe(0)
})
