// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { CoordinatorPanelProvider, CoordinatorSlot } from '@/components/coordinator/CoordinatorPanels'
import { PhonePanels } from '@/components/coordinator/PhonePanels'
import { api } from '@/lib/api'
import { BotRecords } from './BotRecords'

vi.mock('@/components/workspace-browser/FilePreviewPane', () => ({
  FilePreviewPane: ({ selectedPath, rootPath }: { selectedPath: string; rootPath: string }) => (
    <p data-testid="preview">
      {selectedPath} in {rootPath}
    </p>
  ),
}))

it("opens a file on the phone in a sheet over the page, not in the desktop's drawer", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(api, 'botOutputs').mockResolvedValue({
    dir: '/out',
    files: [{ path: '/out/a.md', relativePath: 'a.md', size: 1, updatedAt: Date.now() }],
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const phone = {
    select() {},
    setTitle() {},
    native: true,
    previewingThreads: false,
    setPreviewingThreads() {},
    keyboardOpen: false,
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <IntlProvider locale="en">
            <CoordinatorPanelProvider>
              <PhonePanels.Provider value={{ ...phone, section: 'bot-files' }}>
                <BotRecords chatId={1} />
                <CoordinatorSlot section="bot-files" active />
              </PhonePanels.Provider>
            </CoordinatorPanelProvider>
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    await act(async () => host.querySelector<HTMLButtonElement>('[title="a.md"]')!.click())
    const sheet = document.querySelector('[role="dialog"]')
    expect(sheet?.textContent).toContain('/out/a.md in /out')
    expect(host.contains(sheet)).toBe(false)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
