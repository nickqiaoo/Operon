import { FILE_TREE_TAG_NAME } from '@pierre/trees'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, test, vi } from 'vitest'
import { api } from '@/lib/api'
import { useFileTreeSearchStore } from '@/stores/file-tree-search-store'
import { WorkspaceFileTree } from './WorkspaceFileTree'

const names = (count: number) => Array.from({ length: count }, (_, i) => `file-${String(i).padStart(3, '0')}.txt`)

async function mountTree(files: string[], query: string) {
  vi.spyOn(api, 'readDir').mockResolvedValue(
    files.map((name) => ({ name, path: '/project/' + name, isDirectory: false })),
  )
  vi.spyOn(api, 'searchFiles').mockResolvedValue(files)
  useFileTreeSearchStore.getState().setQuery('/project', query)
  const host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'display:flex;flex-direction:column;width:360px;height:600px'
  // Tailwind isn't loaded here: the tree's own layout classes, as they'd be in the app.
  const style = document.head.appendChild(document.createElement('style'))
  style.textContent =
    '.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1 1 0%}.min-h-0{min-height:0}.h-full{height:100%}.relative{position:relative}.absolute{position:absolute}.inset-0{inset:0}.invisible{visibility:hidden}'
  const client = new QueryClient()
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <QueryClientProvider client={client}>
          <WorkspaceFileTree
            rootPath="/project"
            onSelectFile={vi.fn()}
            navigationSearch
            contentInset={{ top: 'calc(60px + 50px)', bottom: '34px' }}
            className="min-h-0 flex-1"
          />
        </QueryClientProvider>
      </IntlProvider>,
    ),
  )
  // The filtered results are a second tree above the directory listing.
  const shadow = () => host.querySelectorAll(FILE_TREE_TAG_NAME)[query ? 1 : 0]?.shadowRoot
  const edge = (name: string, side: 'top' | 'bottom') => {
    const row = shadow()?.querySelector(`[data-item-path="${name}"]`)
    return row ? Math.round(row.getBoundingClientRect()[side] - host.getBoundingClientRect().top) : null
  }
  return {
    edge,
    scroller: () => shadow()?.querySelector<HTMLElement>('[data-file-tree-virtualized-scroll]'),
    async close() {
      await act(async () => root.unmount())
      host.remove()
      style.remove()
      client.clear()
      useFileTreeSearchStore.setState({ queryByRoot: {} })
      vi.restoreAllMocks()
    },
  }
}

/** Long enough for a scroll event and whatever the virtualizer writes back. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120))
  })

test.each(['', 'file'])(
  "scrolls rows under the floating bars and clear of them at both ends (filter '%s')",
  async (query) => {
    const files = names(120)
    const { edge, scroller, close } = await mountTree(files, query)
    try {
      await expect.poll(() => edge(files[0], 'top')).toBe(110)
      // The scroller covers the whole pane; only its rows start below the bar.
      expect(scroller()!.clientHeight).toBe(600)

      // scrollBy / scrollTo move it the way a finger does, past our scrollTop.
      scroller()!.scrollBy(0, 60)
      await settle()
      expect(edge(files[0], 'top')).toBe(50)

      scroller()!.scrollBy(0, 2000)
      await settle()
      const shown = files.filter((name) => (edge(name, 'bottom') ?? 0) > 0 && (edge(name, 'top') ?? 600) < 600)
      expect(edge(shown[0], 'top')).toBeLessThanOrEqual(0)
      expect(edge(shown.at(-1)!, 'bottom')).toBeGreaterThanOrEqual(600)

      scroller()!.scrollTo(0, 1e6)
      await settle()
      expect(edge(files.at(-1)!, 'bottom')).toBe(566)

      // A position read from the tree can be put back.
      scroller()!.scrollTo(0, 1500)
      await settle()
      const before = scroller()!.scrollTop
      scroller()!.scrollTo(0, 0)
      await settle()
      scroller()!.scrollTop = before
      await settle()
      expect(scroller()!.scrollTop).toBe(before)
    } finally {
      await close()
    }
  },
)

test('reaches the last row of a list that only overflows because of the bars', async () => {
  // 12 rows of 44px fit the 600px pane, but not the 456px between the bars.
  const files = names(12)
  const { edge, scroller, close } = await mountTree(files, '')
  try {
    await expect.poll(() => edge(files[0], 'top')).toBe(110)
    scroller()!.scrollTo(0, 1e6)
    await settle()
    expect(edge(files.at(-1)!, 'bottom')).toBe(566)
  } finally {
    await close()
  }
})
