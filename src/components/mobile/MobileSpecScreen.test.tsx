// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { dispatchBack } from '@/hooks/useAndroidBackButton'
import { MobileHeaderContext, type MobileHeaderShell } from './MobileHeader'
import { MobileSpecScreen } from './MobileSpecScreen'

vi.mock('@/components/editor/ChatPanel', () => ({ ChatPanel: () => null }))
vi.mock('@/components/spec/SpecPanel', () => ({ SpecOverview: () => null }))
vi.mock('@/components/spec/spec-shared', () => ({
  useSpecView: () => ({ spec: { title: 'Draft', taskNumber: 4, agents: [], tickets: [], ticketTasks: [] } }),
}))
vi.mock('@/stores/project-store', () => ({
  useProjectStore: () => ({
    workspaces: [1, 2].map((id) => ({ id, task: { id: 7 }, branchName: 'branch-' + id, worktreePath: '/work/' + id })),
  }),
}))
vi.mock('@/lib/git-queries', () => ({ resolveDefaultBase: async () => 'main' }))
vi.mock('@/components/app-shell/content/review/load-review', () => ({
  loadReview: async (path: string) => ({ files: [{ path: path + '/diff.md', status: 'M', diff: '' }] }),
}))

it('replaces the Spec navigation for a single file and returns to the same selected workspace', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const publishHeader = vi.fn<MobileHeaderShell['publishHeader']>()
  const header = () => publishHeader.mock.calls.at(-1)![1].navigation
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
  const onExit = vi.fn()
  const click = (text: string) =>
    act(async () => {
      Array.from(host.querySelectorAll('button'))
        .find((button) => button.textContent?.includes(text))!
        .click()
    })
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileHeaderContext value={shell}>
            <MobileSpecScreen
              taskId={7}
              projectId={1}
              keyboardOpen={false}
              onExit={onExit}
              onOpenWorkspace={vi.fn()}
              onImmersiveChange={vi.fn()}
            />
          </MobileHeaderContext>
        </IntlProvider>,
      ),
    )
    await click('Changes')
    await act(async () => {
      const picker = host.querySelector('select')!
      picker.value = '2'
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('/work/2/diff.md')
    expect(header()).toMatchObject({ title: 'diff.md', subtitle: '/work/2/' })
    expect(host.querySelector('nav, select, [aria-label="Back"]')).toBeNull()
    await act(async () => {
      expect(dispatchBack()).toBe(true)
    })
    expect(onExit).not.toHaveBeenCalled()
    expect(header()?.title).toBe('Spec #4')
    expect(host.querySelector('select')?.value).toBe('2')
  } finally {
    await act(async () => root.unmount())
  }
})
