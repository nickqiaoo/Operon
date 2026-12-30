import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, test, vi } from 'vitest'
import { api } from '@/lib/api'
import { MobileFilePreviewSheet } from './MobileFilePreviewSheet'

test('renders Markdown even when the chat citation specifies a source line', async () => {
  const read = vi
    .spyOn(api, 'readFile')
    .mockResolvedValue('# Design\n\nSome **details** [Screenshot](images/result.png)')
  const stat = vi.spyOn(api, 'stat').mockResolvedValue({ isFile: true, isDirectory: false, size: 100, mtime: '' })
  const onOpenLink = vi.fn()
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={new QueryClient()}>
            <MobileFilePreviewSheet
              preview={{ path: '/repo/docs/design.md', line: 3, nonce: 1 }}
              rootPath="/repo"
              onOpenLink={onOpenLink}
              onClose={() => {}}
            />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    const dialog = document.querySelector('[role="dialog"]')
    await expect.poll(() => dialog?.querySelector('h1')?.textContent).toBe('Design')
    expect(dialog?.querySelector('strong')?.textContent).toBe('details')
    await act(async () => dialog?.querySelector<HTMLAnchorElement>('a')?.click())
    expect(onOpenLink).toHaveBeenCalledWith({ path: '/repo/docs/images/result.png' })
  } finally {
    await act(async () => root.unmount())
    read.mockRestore()
    stat.mockRestore()
  }
})
