import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', () => ({ api: {} }))
vi.mock('@/lib/analytics', () => ({ trackEvent: vi.fn() }))
vi.mock('@/lib/web-auth', () => ({ getSelectedNodeId: () => null }))

import { useNavigationStore } from './navigation-store'
import { useAppShellStore } from './app-shell-store'
import { useEditorStore } from './editor-store'
import { useProjectStore, type Project } from './project-store'
import { useTabsStore, type CoordinatorPanels } from './tabs-store'
import { browserScopeChatId } from './browser-scope-store'
import { panelComposerTarget } from './composer-scope'
import { switchPanelOwner, bindWorkspaceStores, DESKTOP_WORKSPACE_SYNC, MOBILE_WORKSPACE_SYNC } from './workspace-sync'
import { openWorkItem } from '@/lib/coordinator-navigation'

const workspace = (id: number) => ({ id, name: `w${id}`, branchName: `b${id}`, worktreePath: `/w/${id}` })
const project = (id: number, workspaceIds: number[]): Project => ({
  id,
  name: `p${id}`,
  rootPath: `/p/${id}`,
  createdAt: 0,
  updatedAt: 0,
  workspaces: workspaceIds.map(workspace),
})

const WORKSPACE_A = 10
const WORKSPACE_B = 20
const select = (id: number | null, projectId?: number) => useProjectStore.getState().setActiveWorkspace(id, projectId)
const rightPanelOpen = () => useAppShellStore.getState().rightPanelOpen
const bottomPanelOpen = () => useAppShellStore.getState().bottomPanelOpen

let unbind: () => void

beforeEach(() => {
  useProjectStore.setState({
    projects: [project(1, [WORKSPACE_A]), project(2, [WORKSPACE_B])],
    activeProjectId: null,
    activeWorkspaceId: null,
  })
  useEditorStore.setState({
    tabs: [],
    activeTabId: '',
    currentWorkspaceId: null,
    currentProjectId: null,
    workspaceStates: {},
  })
  useTabsStore.setState(useTabsStore.getInitialState(), true)
  useAppShellStore.setState({
    rightPanelOpen: false,
    bottomPanelOpen: false,
    rightPanelExpanded: false,
    panelsOpenByWorkspace: {},
    panelWorkspaceKey: null,
  })
  unbind = () => {}
})

afterEach(() => unbind())

describe('following the active workspace', () => {
  it("keeps the previous repository parked while showing a thread in the Project's own folder", () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(WORKSPACE_A, 1)
    const openChat = vi.fn()
    openWorkItem(
      {
        chat: { nodeId: 'self', chatId: 6 },
        title: 'Draft',
        state: 'working',
        observedAt: 0,
        sources: [],
        allowed: ['inspect'],
      },
      {
        localNodeId: 'self',
        dispatched: true,
        openChat,
        unavailableMessage: '',
        origin: { kind: 'project', logicalProjectId: 'release', title: 'Release' },
      },
    )
    expect(openChat).not.toHaveBeenCalled()
    expect(useNavigationStore.getState().main).toMatchObject({
      kind: 'project',
      logicalProjectId: 'release',
      thread: { chatId: 6 },
    })
    expect(useEditorStore.getState().currentWorkspaceId).toBe(WORKSPACE_A)
    useNavigationStore.getState().showWorkbench()
  })

  it('has switched every bucket by the time the write returns', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)

    select(WORKSPACE_A, 1)

    expect(useEditorStore.getState()).toMatchObject({ currentWorkspaceId: WORKSPACE_A, currentProjectId: 1 })
    expect(useTabsStore.getState().currentWorkspaceId).toBe(String(WORKSPACE_A))
  })

  it('opens a tab in the destination workspace right after switching', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(WORKSPACE_A, 1)

    select(WORKSPACE_B, 2)
    useEditorStore.getState().openChatTab('chat:1')
    select(WORKSPACE_A, 1)

    expect(useEditorStore.getState().tabs).toEqual([])
    expect(useEditorStore.getState().workspaceStates[WORKSPACE_B].tabs.map((tab) => tab.id)).toEqual(['chat:1'])
  })

  it('follows a change that did not come from setActiveWorkspace', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)

    useProjectStore.getState().setActiveProject(2)

    expect(useEditorStore.getState().currentWorkspaceId).toBe(WORKSPACE_B)
  })

  it('picks up the persisted selection when it binds', () => {
    useProjectStore.setState({ activeWorkspaceId: WORKSPACE_A, activeProjectId: 1 })

    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)

    expect(useEditorStore.getState().currentWorkspaceId).toBe(WORKSPACE_A)
  })

  it('stops following once unbound', () => {
    bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)()

    select(WORKSPACE_A, 1)

    expect(useEditorStore.getState().currentWorkspaceId).toBeNull()
  })

  it('has no current project on desktop without a workspace, but keeps it on the phone', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(null, 1)
    expect(useEditorStore.getState().currentProjectId).toBeNull()
    unbind()

    unbind = bindWorkspaceStores(MOBILE_WORKSPACE_SYNC)
    expect(useEditorStore.getState().currentProjectId).toBe(1)
  })
})

describe('coordinator panels', () => {
  const scope: CoordinatorPanels = {
    key: 'coordinator/project/a',
    sections: ['overview', 'context'],
    chatId: 7,
    cwd: '/w/10',
    workspaceId: WORKSPACE_A,
    git: true,
  }

  it('parks tools and drafts separately even when two projects use the same repository', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(WORKSPACE_A, 1)
    switchPanelOwner(scope)
    const tabs = useTabsStore.getState()
    expect(tabs.right.tabs.map((t) => t.title)).toEqual(['overview', 'context'])
    expect(rightPanelOpen()).toBe(true)
    const context = tabs.right.tabs[1].tabId
    tabs.closeTab('right', context)
    tabs.transferTab('right', 'bottom', context, null)
    expect(useTabsStore.getState().right.tabs).toHaveLength(2)
    tabs.activateTab('right', context)
    tabs.openTab('bottom', {
      tabId: 'term',
      title: 'Terminal',
      isClosable: true,
      payload: { type: 'terminal', terminalId: 'term', cwd: '/w/10' },
    })
    useAppShellStore.getState().setRightPanelOpen(false)
    switchPanelOwner({ ...scope, key: 'coordinator/project/b', chatId: 8 })
    expect(useTabsStore.getState().bottom.tabs).toHaveLength(0)
    expect(panelComposerTarget().workspaceId).toBe('coordinator/project/b')
    expect(browserScopeChatId()).toBe(8)
    expect(rightPanelOpen()).toBe(true)

    switchPanelOwner(scope)
    expect(rightPanelOpen()).toBe(false)
    expect(useTabsStore.getState().right.activeTabId).toBe(context)
    expect(useTabsStore.getState().bottom.activeTabId).toBe('term')
    expect(browserScopeChatId()).toBe(7)
    select(WORKSPACE_B, 2)
    expect(useTabsStore.getState().coordinator).toEqual(scope)
    switchPanelOwner()
    expect(useTabsStore.getState().currentWorkspaceId).toBe(String(WORKSPACE_B))
    expect(useTabsStore.getState().right.tabs).toHaveLength(0)
    expect(panelComposerTarget().workspaceId).toBe(WORKSPACE_B)
  })

  it('shares Bot terminals while targeting the visible worker for browser and composer actions', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(WORKSPACE_A, 1)
    const bot: CoordinatorPanels = { key: 'coordinator/bot/2', sections: ['bot'], chatId: 4, cwd: '/bot' }
    switchPanelOwner(bot)
    useTabsStore.getState().openTab('bottom', {
      tabId: 'term',
      title: 'Terminal',
      isClosable: true,
      payload: { type: 'terminal', terminalId: 'term', cwd: '/bot' },
    })
    switchPanelOwner({ ...bot, chatId: 7, threadKey: 'coordinator/thread/7' })
    expect(browserScopeChatId()).toBe(7)
    expect(panelComposerTarget().workspaceId).toBe('coordinator/thread/7')
    expect(useTabsStore.getState().bottom.activeTabId).toBe('term')
    switchPanelOwner(bot)
    expect(browserScopeChatId()).toBe(4)
    expect(panelComposerTarget().workspaceId).toBe(bot.key)
    switchPanelOwner()
    expect(useTabsStore.getState().bottom.tabs).toHaveLength(0)
  })

  it('keeps the global workbench when opening a bot before its location resolves', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    useTabsStore.getState().openTab('right', {
      tabId: 'original',
      title: 'Browser',
      isClosable: true,
      payload: { type: 'browser', instanceId: 'browser', url: '' },
    })
    const bot: CoordinatorPanels = { key: 'coordinator/bot/2', sections: ['bot'] }
    switchPanelOwner(bot)
    expect(browserScopeChatId()).toBeUndefined()
    expect(useTabsStore.getState().right.tabs.map((t) => t.title)).toEqual(['bot'])
    switchPanelOwner({ ...bot, chatId: 4, cwd: '/bot' })
    expect(browserScopeChatId()).toBe(4)
    expect(useTabsStore.getState().right.tabs).toHaveLength(1)
    switchPanelOwner()
    expect(useTabsStore.getState().right.activeTabId).toBe('original')
  })
})

describe('panels per workspace', () => {
  it('remembers the bottom panel independently of the right one', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(WORKSPACE_A, 1)
    useAppShellStore.getState().setBottomPanelOpen(true)

    select(WORKSPACE_B, 2)
    expect(bottomPanelOpen()).toBe(false)
    useAppShellStore.getState().setRightPanelOpen(true)

    select(WORKSPACE_A, 1)
    expect(bottomPanelOpen()).toBe(true)
    expect(rightPanelOpen()).toBe(false)

    select(WORKSPACE_B, 2)
    expect(bottomPanelOpen()).toBe(false)
    expect(rightPanelOpen()).toBe(true)
  })

  it('keeps both persisted states for the workspace the app reopens in', () => {
    useProjectStore.setState({ activeWorkspaceId: WORKSPACE_A, activeProjectId: 1 })
    useAppShellStore.setState({ rightPanelOpen: true, bottomPanelOpen: true })

    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)

    expect(rightPanelOpen()).toBe(true)
    expect(bottomPanelOpen()).toBe(true)
  })

  it('restores what each workspace last had', () => {
    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)
    select(WORKSPACE_A, 1)
    useAppShellStore.getState().setRightPanelOpen(true)

    select(WORKSPACE_B, 2)
    expect(rightPanelOpen()).toBe(false)

    useAppShellStore.getState().setRightPanelOpen(true)
    useAppShellStore.getState().setRightPanelOpen(false)
    select(WORKSPACE_A, 1)
    expect(rightPanelOpen()).toBe(true)

    useAppShellStore.getState().setRightPanelOpen(false)
    select(WORKSPACE_B, 2)
    useAppShellStore.getState().setRightPanelOpen(true)
    select(WORKSPACE_A, 1)
    expect(rightPanelOpen()).toBe(false)

    select(WORKSPACE_B, 2)
    expect(rightPanelOpen()).toBe(true)
  })

  it('keeps the persisted state for the workspace the app reopens in', () => {
    useProjectStore.setState({ activeWorkspaceId: WORKSPACE_A, activeProjectId: 1 })
    useAppShellStore.setState({ rightPanelOpen: true })

    unbind = bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)

    expect(rightPanelOpen()).toBe(true)
    expect(useAppShellStore.getState().panelWorkspaceKey).toBe(String(WORKSPACE_A))
  })

  it('is left alone by the phone shell', () => {
    useAppShellStore.setState({ rightPanelOpen: true, bottomPanelOpen: true })
    unbind = bindWorkspaceStores(MOBILE_WORKSPACE_SYNC)

    select(WORKSPACE_A, 1)

    expect(rightPanelOpen()).toBe(true)
    expect(bottomPanelOpen()).toBe(true)
    expect(useAppShellStore.getState().panelWorkspaceKey).toBeNull()
  })
})
