// @vitest-environment jsdom
import { act, useImperativeHandle, type ComponentProps, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { dispatchBack } from '@/hooks/useAndroidBackButton'
import { useFileTreeSearchStore } from '@/stores/file-tree-search-store'
import type { FilePreviewPane } from '@/components/workspace-browser/FilePreviewPane'
import type { WorkspaceFileTree } from '@/components/workspace-browser/WorkspaceFileTree'
import { MobileFilesScreen } from './MobileFilesScreen'
import { MobileHeaderContext, type MobileHeaderShell } from './MobileHeader'
import { NativeFeaturesContext } from './useMobileTabs'

const files = vi.hoisted(() => ({ refresh: vi.fn(), setMode: vi.fn() }))
vi.mock('@/components/app-shell/WorkspaceApiProvider', () => ({
  WorkspaceApiProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/stores/project-store', () => ({
  useProjectStore: (select: (state: { activeWorkspaceId: number }) => unknown) => select({ activeWorkspaceId: 7 }),
  projectsOn: () => [{ workspaces: [{ id: 7, worktreePath: '/project' }] }],
}))
vi.mock('@/components/workspace-browser/WorkspaceFileTree', () => ({
  WorkspaceFileTree: ({ navigationSearch, onSelectFile, apiRef }: ComponentProps<typeof WorkspaceFileTree>) => {
    useImperativeHandle(apiRef, () => ({ refresh: files.refresh }))
    return (
      <>
        {!navigationSearch && <input type="search" />}
        <button onClick={() => onSelectFile('/project/docs/notes.md')}>notes.md</button>
      </>
    )
  },
}))
vi.mock('@/components/workspace-browser/FilePreviewPane', () => ({
  FilePreviewPane: ({ renderHeader, reloadNonce, leftAccessory }: ComponentProps<typeof FilePreviewPane>) => (
    <div data-reload={reloadNonce}>
      {renderHeader
        ? renderHeader({
            path: 'docs/notes.md',
            markdown: { mode: 'preview', setMode: files.setMode, content: '', contentRef: { current: null } },
          })
        : leftAccessory}
    </div>
  ),
}))

it('hands the Files toolbar between the filtered tree and preview without losing the query', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const publishHeader = vi.fn<MobileHeaderShell['publishHeader']>()
  const header = () => publishHeader.mock.calls.at(-1)![1]
  const shell: MobileHeaderShell = {
    native: true,
    nativeRootHeaders: true,
    topInset: '0px',
    barHeight: 44,
    tabBarOverlay: 0,
    projectName: null,
    workspaceName: null,
    openContext: vi.fn(),
    bell: null,
    publishHeader,
    clearHeader: vi.fn(),
  }
  const onBack = vi.fn()
  const render = (navigationSearch: boolean, native = true) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <NativeFeaturesContext value={{ navigationSearch }}>
            <MobileHeaderContext value={{ ...shell, native }}>
              <MobileFilesScreen onBack={onBack} />
            </MobileHeaderContext>
          </NativeFeaturesContext>
        </IntlProvider>,
      ),
    )
  try {
    await render(true)
    expect(host.querySelector('input')).toBeNull()
    expect(header().navigation?.title).toBe('Files')
    await act(async () => header().search?.onChange('not'))
    expect(header().search?.query).toBe('not')
    await act(async () => header().actions?.[0].onClick())
    expect(files.refresh).toHaveBeenCalledOnce()
    const row = host.querySelector('button')!
    await act(async () => row.click())
    expect(row.closest('[inert]')).not.toBeNull()
    expect(header().search).toBeUndefined()
    expect(header().navigation).toMatchObject({ title: 'notes.md', subtitle: 'docs/' })
    await act(async () => header().menu?.onSelect('source'))
    expect(files.setMode).toHaveBeenCalledWith('source')
    await act(async () => header().actions?.[0].onClick())
    expect(host.querySelector('[data-reload]')?.getAttribute('data-reload')).toBe('1')
    await act(async () => {
      expect(dispatchBack()).toBe(true)
    })
    expect(onBack).not.toHaveBeenCalled()
    expect(host.querySelector('button')).toBe(row)
    expect(row.closest('[inert]')).toBeNull()
    expect(header().search?.query).toBe('not')
    await act(async () => header().search?.onChange(''))
    expect(useFileTreeSearchStore.getState().queryByRoot['/project']).toBe('')

    // An older shell keeps its filter under the native title. A browser
    // still owns both the back button and the filter.
    await render(false)
    expect(header().search).toBeUndefined()
    expect(host.querySelector('input')).not.toBeNull()
    await render(false, false)
    expect(host.querySelector('header [aria-label="Back"]')).not.toBeNull()
    expect(host.querySelector('h1')?.textContent).toBe('Files')
    expect(host.querySelectorAll('input')).toHaveLength(1)
  } finally {
    await act(async () => root.unmount())
    useFileTreeSearchStore.setState({ queryByRoot: {} })
  }
})
