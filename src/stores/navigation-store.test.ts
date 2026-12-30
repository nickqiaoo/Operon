import { beforeEach, describe, expect, it } from 'vitest'
import { useNavigationStore } from './navigation-store'

const initial = useNavigationStore.getState()

beforeEach(() => {
  useNavigationStore.setState(initial, true)
})

const kinds = () => useNavigationStore.getState().pages.map((page) => page.kind)

describe('full-screen page stack', () => {
  it('opens old Gateway links in Bot settings without duplicating the overlay', () => {
    initial.openPage({ kind: 'settings' })
    initial.openPage({ kind: 'settings', tab: 'gateway' })
    expect(kinds()).toEqual(['settings'])
    expect(useNavigationStore.getState().pages[0]).toMatchObject({ tab: 'bot' })
  })

  it('redirects old Skills settings links to Plugins and closes Settings', () => {
    initial.openPage({ kind: 'settings' })
    initial.openPage({ kind: 'settings', tab: 'skills' })
    expect(useNavigationStore.getState()).toMatchObject({
      pages: [],
      main: { kind: 'plugins' },
      pluginsView: { section: 'skills', skill: null },
    })
  })

  it('keeps selections across views and records every destination', () => {
    initial.selectSchedule(7)
    initial.selectPlugins({ section: 'skills', skill: { name: 'example', scope: 'global' } })
    initial.showMain({ kind: 'apps' })
    initial.setScheduleEditor({ kind: 'edit', id: 7 })
    expect(useNavigationStore.getState()).toMatchObject({
      main: { kind: 'schedule' },
      scheduleJobId: 7,
      scheduleEditor: { kind: 'edit', id: 7 },
      pluginsView: { section: 'skills', skill: { name: 'example', scope: 'global' } },
    })
    expect([...useNavigationStore.getState().visited]).toEqual(['workbench', 'schedule', 'plugins', 'apps'])
  })

  it('leaves the state untouched when closing a page that is not open', () => {
    const before = useNavigationStore.getState()
    before.closePage('settings')
    expect(useNavigationStore.getState()).toBe(before)
  })
})

describe('main view', () => {
  it('records each view the first time it is shown, so it stays mounted afterwards', () => {
    const { showMain, showWorkbench } = useNavigationStore.getState()
    showMain({ kind: 'assistant' })
    showWorkbench()
    const { main, visited } = useNavigationStore.getState()
    expect(main).toEqual({ kind: 'workbench' })
    expect([...visited].sort()).toEqual(['assistant', 'workbench'])
  })

  it('remembers the last Board view while another view is up', () => {
    const { showMain, showWorkbench } = useNavigationStore.getState()
    showMain({ kind: 'board', view: 'channels' })
    showWorkbench()
    expect(useNavigationStore.getState().lastBoardView).toBe('channels')
  })

  it('opens a task on the Board view and keeps the target until the Board consumes it', () => {
    const { showMain, openTask } = useNavigationStore.getState()
    showMain({ kind: 'board', view: 'channels' })
    openTask(42)
    expect(useNavigationStore.getState().main).toEqual({ kind: 'board', view: 'board' })
    expect(useNavigationStore.getState().boardTaskId).toBe(42)

    useNavigationStore.getState().clearBoardTask()
    expect(useNavigationStore.getState().boardTaskId).toBeNull()
  })

  it('returns the Board to its list only when the Board is already up', () => {
    const { showMain, showBoard, showWorkbench } = useNavigationStore.getState()
    showMain({ kind: 'board', view: 'board' })
    showWorkbench()
    showBoard()
    expect(useNavigationStore.getState()).toMatchObject({
      main: { kind: 'board', view: 'board' },
      boardListRequest: false,
    })

    showBoard()
    expect(useNavigationStore.getState().boardListRequest).toBe(true)
    useNavigationStore.getState().clearBoardListRequest()
    expect(useNavigationStore.getState().boardListRequest).toBe(false)
  })
})
