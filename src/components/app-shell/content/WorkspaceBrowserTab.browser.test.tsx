import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { toast } from 'sonner'
import { expect, test, vi } from 'vitest'
import { api } from '@/lib/api'
import { useTabsStore } from '@/stores/tabs-store'
import { WorkspaceBrowserTab } from './WorkspaceBrowserTab'

vi.mock('@/components/workspace-browser/WorkspaceFileTree', () => ({ WorkspaceFileTree: () => null }))
vi.mock('../OpenWithMenu', () => ({ OpenWithMenu: () => null }))
vi.mock('@/lib/git-queries', () => ({ useGitRepoInvalidation: () => {} }))
vi.mock('@/components/workspace-browser/useFileBaseDiff', () => ({
  useChangedFiles: () => null,
  useDiffBase: () => ({ available: false }),
  useFileBaseDiff: () => ({ diff: { status: 'off' } }),
}))

function Browser() {
  const tab = useTabsStore((s) => s.right.tabs.find((t) => t.tabId === 'docs'))
  if (tab?.payload.type !== 'workspace-browser') return null
  return <WorkspaceBrowserTab panelId="right" tabId={tab.tabId} {...tab.payload} />
}

test('follows Markdown links in the preview strip, scrolls to headings and preserves history', async () => {
  await import('@/components/ai-elements/words-message-markdown')
  const source = '/repo/docs/design.md'
  const target = '/repo/docs/chat-without-agent-bindings.md'
  const filler = 'Paragraph.\n\n'.repeat(60)
  const read = vi
    .spyOn(api, 'readFile')
    .mockImplementation(async (path) =>
      path === source
        ? filler + '[移除 AgentBinding](chat-without-agent-bindings.md#4-迁移与回滚) [missing](missing.md)\n\n' + filler
        : '## Start\n\n' + filler + '## 4. 迁移与回滚\n\n[Top](#start) [Code](../src/app.ts#L42)\n\n' + filler,
    )
  const stat = vi.spyOn(api, 'stat').mockResolvedValue({ isFile: true, isDirectory: false, size: 100, mtime: '' })
  const error = vi.spyOn(toast, 'error').mockReturnValue(1)
  const container = document.body.appendChild(document.createElement('div'))
  const style = document.head.appendChild(document.createElement('style'))
  style.textContent = '.code-scrollbar { height: 300px; overflow: auto; }'
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tabs = useTabsStore.getState()
  tabs.openTab('right', {
    tabId: 'docs',
    title: 'design.md',
    isClosable: true,
    payload: { type: 'workspace-browser', rootPath: '/repo', selectedPath: source },
  })
  const click = async (label: string) => {
    const link = Array.from(container.querySelectorAll('a')).find((a) => a.textContent === label)
    await act(async () => link!.click())
  }
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <Browser />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    await expect.poll(() => container.querySelector('a')?.textContent).toBe('移除 AgentBinding')
    const first = container.querySelector<HTMLElement>('.code-scrollbar')!
    // A query container around the file makes WebKit restyle all of it on each
    // frame of a width animation (seconds per sidebar toggle on an iPad).
    expect(first.closest('[class*="@container"]')).toBeNull()
    first.scrollTop = 400
    stat.mockRejectedValueOnce(new Error('Not found'))
    await click('missing')
    expect(error).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(1)
    await click('移除 AgentBinding')
    expect(stat).toHaveBeenLastCalledWith(target)
    const section = () => container.querySelector<HTMLElement>('[id="4-迁移与回滚"]')
    await expect.poll(() => section()?.closest('.code-scrollbar')?.scrollTop).toBeGreaterThan(300)
    const second = section()!.closest<HTMLElement>('.code-scrollbar')!
    expect(Math.round(section()!.getBoundingClientRect().top - second.getBoundingClientRect().top)).toBe(12)
    await click('Top')
    expect(second.scrollTop).toBeLessThan(50)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Previous file"]')!.click())
    expect(container.querySelector('[data-selected]')?.getAttribute('title')).toBe(source)
    expect(first.scrollTop).toBe(400)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next file"]')!.click())
    expect(container.querySelector('[data-selected]')?.getAttribute('title')).toBe(target)
    expect(second.scrollTop).toBeLessThan(50)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Previous file"]')!.click())
    await click('移除 AgentBinding')
    expect(second.scrollTop).toBeGreaterThan(300)
    expect(read).toHaveBeenCalledTimes(2)
    await click('Code')
    expect(useTabsStore.getState().right.tabs.find((t) => t.tabId === 'docs')?.payload).toMatchObject({
      selectedPath: '/repo/src/app.ts',
      gotoLine: 42,
    })
  } finally {
    await act(async () => root.unmount())
    tabs.closeTab('right', 'docs')
    style.remove()
    container.remove()
    client.clear()
    vi.restoreAllMocks()
  }
}, 20000)
