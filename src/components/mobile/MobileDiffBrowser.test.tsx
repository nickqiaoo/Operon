// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { dispatchBack } from '@/hooks/useAndroidBackButton'
import { MobileDiffBrowser } from './MobileDiffBrowser'
import { MobileHeader, MobileHeaderContext, type MobileHeaderShell } from './MobileHeader'

vi.mock('@pierre/diffs/react', () => ({ PatchDiff: ({ patch }: { patch: string }) => <pre>{patch}</pre> }))

it('uses the floating file header for a full-page diff and restores the list on Back', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const publishHeader = vi.fn<MobileHeaderShell['publishHeader']>()
  const header = () => publishHeader.mock.calls.at(-1)![1]
  const shell: MobileHeaderShell = {
    native: true,
    nativeRootHeaders: true,
    topInset: '50px',
    barHeight: 44,
    tabBarOverlay: 0,
    projectName: null,
    workspaceName: null,
    openContext: vi.fn(),
    bell: null,
    publishHeader,
    clearHeader: vi.fn(),
  }
  const files = [
    { path: 'agent-runtime/package.json', status: 'M' },
    { path: 'README.md', status: 'A' },
  ]
  const render = (native: boolean) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileHeaderContext value={{ ...shell, native }}>
            <MobileDiffBrowser
              title="Changes"
              emptyTitle="No changes"
              files={files}
              renderHeader={(actions) => <MobileHeader title="Changes" actions={actions} />}
              onRefresh={vi.fn()}
              loadDiff={async () => '@@ -1 +1 @@\n-before\n+after'}
            />
          </MobileHeaderContext>
        </IntlProvider>,
      ),
    )
  const open = (path: string) =>
    act(async () => {
      Array.from(host.querySelectorAll('button'))
        .find((button) => button.textContent?.includes(path))!
        .click()
    })
  try {
    await render(true)
    await open(files[0].path)
    expect(header().navigation).toMatchObject({ title: 'package.json', subtitle: 'agent-runtime/' })
    expect(host.querySelector('[aria-label="Back"]')).toBeNull()
    expect(host.querySelector('pre')?.textContent).toContain('+after')
    expect(host.querySelector<HTMLElement>('.pierre-hscroll')?.style.paddingTop).toBeTruthy()
    await act(async () => {
      expect(dispatchBack()).toBe(true)
    })
    expect(header().title).toBe('Changes')
    expect(header().actions?.map((a) => a.id)).toEqual(['refresh'])
    await open(files[1].path)
    expect(header().navigation?.title).toBe('README.md')
    expect(header().navigation?.subtitle).toBeUndefined()
    await act(async () => header().navigation?.onBack())
    await render(false)
    await open(files[0].path)
    expect(host.querySelector('[aria-label="Back"]')).toBeTruthy()
    // Without a native bar the page draws the same title: the name, its folder below.
    expect(host.querySelector('h1')?.textContent).toBe('package.json')
    expect(host.querySelector('header')?.textContent).toContain('agent-runtime/')
  } finally {
    await act(async () => root.unmount())
  }
})
