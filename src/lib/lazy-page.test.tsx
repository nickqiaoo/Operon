// @vitest-environment jsdom
import { act, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { lazyPage, preloadPages } from './lazy-page'

it('loads a page on first use, and the rest one by one when idle', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('requestIdleCallback', (run: () => void) => {
    queueMicrotask(run)
    return 0
  })
  const order: string[] = []
  const Page = lazyPage<{ name: string }>(async () => {
    order.push('a')
    return ({ name }) => <p>{name}</p>
  })
  lazyPage(async () => {
    order.push('b')
    throw new Error('offline')
  })
  lazyPage(async () => {
    order.push('c')
    return () => null
  })
  expect(order).toEqual([])

  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <Suspense fallback="…">
        <Page name="Board" />
      </Suspense>,
    ),
  )
  expect(host.textContent).toBe('Board')
  expect(order).toEqual(['a'])

  preloadPages()
  // One that fails does not stop the ones after it.
  await vi.waitFor(() => expect(order).toEqual(['a', 'a', 'b', 'c']))
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
