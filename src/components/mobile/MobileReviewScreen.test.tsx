// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { queryClient } from '@/lib/query-client'
import { MobileReviewScreen } from './MobileReviewScreen'

const browser = vi.hoisted(() => ({ files: [] as unknown[], refresh: () => {} }))
vi.mock('./MobileDiffBrowser', () => ({
  MobileDiffBrowser: ({ files, onRefresh }: { files: unknown[]; onRefresh: () => void }) => {
    Object.assign(browser, { files, refresh: onRefresh })
    return null
  },
}))

// The diff browser loads diffs again when it is handed a new list, and a file can
// change again without its status changing.
it('hands over a new list after a refresh that finds the same files', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const status = vi.spyOn(api, 'gitStatus').mockImplementation(
    async () =>
      ({
        files: [{ path: 'a.ts', status: 'M', index: ' ', workingDir: 'M' }],
      }) as unknown as Awaited<ReturnType<typeof api.gitStatus>>,
  )
  const root = createRoot(document.createElement('div'))
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <QueryClientProvider client={queryClient}>
          <MobileReviewScreen worktreePath="/repo" onBack={() => {}} />
        </QueryClientProvider>
      </IntlProvider>,
    ),
  )
  await vi.waitFor(async () => {
    await settle()
    expect(browser.files).toHaveLength(1)
  })
  const before = browser.files
  await act(async () => browser.refresh())
  await vi.waitFor(async () => {
    await settle()
    expect(status).toHaveBeenCalledTimes(2)
  })
  expect(browser.files).toHaveLength(1)
  expect(browser.files).not.toBe(before)
  await act(async () => root.unmount())
})
