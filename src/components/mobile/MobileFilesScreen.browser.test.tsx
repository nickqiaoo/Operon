import { FILE_TREE_TAG_NAME } from '@pierre/trees'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, test, vi } from 'vitest'
import type { FilePreviewPane } from '@/components/workspace-browser/FilePreviewPane'
import { dispatchBack } from '@/hooks/useAndroidBackButton'
import { api } from '@/lib/api'
import { useFileTreeExpansionStore } from '@/stores/file-tree-expansion-store'
import { useFileTreeSearchStore } from '@/stores/file-tree-search-store'
import { MobileFilesScreen } from './MobileFilesScreen'

vi.mock('@/components/app-shell/WorkspaceApiProvider', () => ({
  WorkspaceApiProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/stores/project-store', () => ({
  useProjectStore: (select: (state: { activeWorkspaceId: number }) => unknown) => select({ activeWorkspaceId: 7 }),
  projectsOn: () => [{ workspaces: [{ id: 7, worktreePath: '/project' }] }],
}))
vi.mock('@/components/workspace-browser/FilePreviewPane', () => ({
  FilePreviewPane: ({ leftAccessory, selectedPath }: ComponentProps<typeof FilePreviewPane>) => (
    <div data-preview={selectedPath}>{leftAccessory}</div>
  ),
}))

test.each(['', 'file'])("returns to the same row and can reopen it with filter '%s'", async (query) => {
  const names = Array.from({ length: 120 }, (_, i) => `file-${String(i).padStart(3, '0')}.txt`)
  vi.spyOn(api, 'readDir').mockImplementation(async (path) =>
    path === '/project'
      ? [{ name: 'docs', path: '/project/docs', isDirectory: true }]
      : names.map((name) => ({ name, path: '/project/docs/' + name, isDirectory: false })),
  )
  vi.spyOn(api, 'searchFiles').mockResolvedValue(names.map((name) => 'docs/' + name))
  useFileTreeSearchStore.getState().setQuery('/project', query)
  const client = new QueryClient()
  const host = document.body.appendChild(document.createElement('div'))
  const style = document.head.appendChild(document.createElement('style'))
  style.textContent = `${FILE_TREE_TAG_NAME} { height: 320px !important; width: 360px; }`
  const root = createRoot(host)
  // The filtered results have their own virtualized tree above the directory listing.
  const tree = () => host.querySelectorAll(FILE_TREE_TAG_NAME)[query ? 1 : 0]?.shadowRoot
  const viewport = () => tree()?.querySelector<HTMLElement>('[data-file-tree-virtualized-scroll]')
  const row = (path: string) => tree()?.querySelector<HTMLButtonElement>(`[data-item-path="${path}"]`)
  const file = 'docs/' + names[60]
  const preview = () => host.querySelector('[data-preview]')
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <MobileFilesScreen onBack={vi.fn()} />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    if (!query) {
      await expect.poll(() => row('docs/')).toBeTruthy()
      await act(async () => row('docs/')!.click())
    }
    await expect.poll(() => viewport()?.scrollHeight).toBeGreaterThan(1000)
    const scroll = viewport()!
    scroll.scrollTop = scroll.scrollHeight / 2 - 100
    const before = scroll.scrollTop
    expect(before).toBeGreaterThan(0)
    await expect.poll(() => row(file)).toBeTruthy()
    for (const back of ['button', 'system']) {
      await act(async () => row(file)!.click())
      expect(preview()?.getAttribute('data-preview')).toBe('/project/' + file)
      await act(async () => {
        if (back === 'button') preview()!.querySelector('button')!.click()
        else expect(dispatchBack()).toBe(true)
      })
      expect(preview()).toBeNull()
      await expect.poll(() => viewport()?.scrollTop).toBe(before)
      expect(row(file)).toBeTruthy()
    }
  } finally {
    await act(async () => root.unmount())
    style.remove()
    host.remove()
    client.clear()
    useFileTreeExpansionStore.setState({ expandedByRoot: {} })
    useFileTreeSearchStore.setState({ queryByRoot: {} })
    vi.restoreAllMocks()
  }
})
