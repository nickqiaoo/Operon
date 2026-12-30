import type { CoordinatorThread } from '@shared/coordinators'
import type { SkillScope } from '@/types/skill'
import type { CronjobSchedule } from '@/types/cronjob'
import { create } from 'zustand'
import type { BoardPageView } from '@/components/channel/BoardPage'

/**
 * Where the desktop shell is. The app navigates by state, not by URL: the chat
 * tabs are many live instances side by side (each may be streaming), which a
 * router's "one current page" can't describe, and every view stays mounted once
 * opened so switching back finds it as it was left. This store is the one place
 * that says which of them is on screen; `App` renders from it.
 *
 * Two layers:
 * - `main` — what fills the area right of the sidebar. Exactly one at a time.
 * - `pages` — the Settings overlay above the main view and sidebar.
 */
export type MainView =
  /** The editor: the workspace's chat / terminal tabs. */
  | { kind: 'workbench' }
  | { kind: 'schedule' }
  /** Pull requests on GitHub; `url` is the one open beside the list. */
  | { kind: 'code-review'; url?: string }
  | { kind: 'plugins' }
  | { kind: 'apps'; selection?: import('@/lib/mcp-app-navigation').AppSelection }
  | { kind: 'assistant' }
  /** Every Project (logical, not the repositories in the tree), and one Project's main chat. */
  | { kind: 'projects' }
  | { kind: 'project'; logicalProjectId: string; nodeId?: string; thread?: CoordinatorThread }
  /** Every Bot, and one Bot's Home Chat. */
  | { kind: 'bots' }
  | { kind: 'bot'; botId: number; nodeId?: string; thread?: CoordinatorThread }
  /** Board and Channels are one page with two views, so they share state. */
  | {
      kind: 'board'
      view: BoardPageView
      channelId?: number
      messageId?: number | null
      logicalProjectId?: string
      nodeId?: string
    }
  /** A Spec keeps the workbench's panels and chat surface, with its own header. */
  | { kind: 'spec'; taskId: number; projectId: number }

export type MainViewKind = MainView['kind']

export type FullPage =
  /** `tab`: the Settings tab to land on when something deep-linked in. */
  { kind: 'settings'; tab?: string }

/** `plugins` is the marketplace, `installed` what is installed; either opens a plugin's page by id. */
export type PluginsView =
  | { section: 'plugins' | 'installed'; pluginId: string | null }
  | { section: 'skills'; skill: { name: string; scope: SkillScope } | null }
export type ScheduleTemplate = { name: string; prompt: string; schedule: CronjobSchedule }
export type ScheduleEditor =
  { kind: 'new'; nodeId?: string; template?: ScheduleTemplate } | { kind: 'edit'; id: number }
export type FullPageKind = FullPage['kind']

interface NavigationStore {
  scheduleJobId: number | null
  scheduleNodeId?: string
  pluginsView: PluginsView
  scheduleEditor: ScheduleEditor | null
  selectSchedule: (id: number | null, nodeId?: string) => void
  selectPlugins: (view: PluginsView) => void
  setScheduleEditor: (editor: ScheduleEditor | null) => void
  main: MainView
  /** Full-screen pages, bottom to top. The last one is what the user sees. */
  pages: readonly FullPage[]
  /**
   * Main views opened at least once. They mount on first open and then stay
   * mounted (hidden while another is up), so their inner state survives.
   */
  visited: ReadonlySet<MainViewKind>
  /** The Board page keeps showing the view it was last on while it is hidden. */
  lastBoardView: BoardPageView | null
  /** The pull request Code Review shows, kept while another view is up. */
  pullUrl?: string
  /** A task the Board should open its detail on; cleared once the Board consumes it. */
  boardTaskId: number | null
  /** The Board should close the task it has open; cleared once it has. */
  boardListRequest: boolean
  /**
   * A chat to show at its newest message; cleared once its transcript has moved
   * there. For a Bot or Project just opened it is that `main` view itself: only
   * its page finds out which chat it is.
   */
  latestChatRequest: number | MainView | null
  botReview?: import('@/types/tray').BotReview

  showMain: (view: MainView, taskId?: number) => void
  /** Back to the editor. */
  showWorkbench: () => void
  /** The Board with one task's detail open (an inbox notification, a task card in a chat). */
  openTask: (taskId: number) => void
  clearBoardTask: () => void
  /** The Board itself. From the Board, also out of the task open on it, as clicking any entry again does. */
  showBoard: () => void
  clearBoardListRequest: () => void
  requestChatLatest: (chatId: number) => void
  /** Open a Bot or Project with its main chat at the newest message. */
  showMainLatest: (view: MainView) => void
  clearChatLatestRequest: () => void
  /** Open a full-screen page on top. One already in the stack moves to the top. */
  openPage: (page: FullPage) => void
  closePage: (kind: FullPageKind) => void
}

export const useNavigationStore = create<NavigationStore>()((set, get) => ({
  main: { kind: 'workbench' },
  pages: [],
  scheduleJobId: null,
  scheduleNodeId: undefined,
  scheduleEditor: null,
  pluginsView: { section: 'plugins', pluginId: null },
  selectSchedule: (scheduleJobId, scheduleNodeId) => {
    set({ scheduleJobId, scheduleNodeId, scheduleEditor: null })
    get().showMain({ kind: 'schedule' })
  },
  selectPlugins: (pluginsView) => {
    set({ pluginsView })
    get().showMain({ kind: 'plugins' })
  },
  setScheduleEditor: (scheduleEditor) => {
    set({ scheduleEditor })
    if (scheduleEditor) get().showMain({ kind: 'schedule' })
  },
  visited: new Set<MainViewKind>(['workbench']),
  lastBoardView: null,
  boardTaskId: null,
  boardListRequest: false,
  latestChatRequest: null,

  showMain: (view, taskId) =>
    set((state) => ({
      main: view,
      botReview: undefined,
      boardTaskId: view.kind === 'board' && view.view === 'board' ? (taskId ?? null) : null,
      visited: state.visited.has(view.kind) ? state.visited : new Set([...state.visited, view.kind]),
      lastBoardView: view.kind === 'board' ? view.view : state.lastBoardView,
      pullUrl: view.kind === 'code-review' ? view.url : state.pullUrl,
    })),
  showWorkbench: () =>
    set((state) =>
      state.main.kind === 'workbench'
        ? state
        : { main: { kind: 'workbench' }, boardTaskId: null, botReview: undefined },
    ),
  openTask: (taskId) => get().showMain({ kind: 'board', view: 'board' }, taskId),
  clearBoardTask: () => set({ boardTaskId: null }),
  showBoard: () => {
    const { main, showMain } = get()
    // Coming from elsewhere keeps the open task: it is what the user left there.
    const onBoard = main.kind === 'board' && main.view === 'board'
    showMain({ kind: 'board', view: 'board' })
    if (onBoard) set({ boardListRequest: true })
  },
  clearBoardListRequest: () => set({ boardListRequest: false }),
  requestChatLatest: (chatId) => set({ latestChatRequest: chatId }),
  showMainLatest: (view) => {
    get().showMain(view)
    set({ latestChatRequest: view })
  },
  clearChatLatestRequest: () => set({ latestChatRequest: null }),

  openPage: (page) => {
    if (page.kind === 'settings' && page.tab === 'skills') {
      get().closePage('settings')
      get().selectPlugins({ section: 'skills', skill: null })
      return
    }
    const target = page.kind === 'settings' && page.tab === 'gateway' ? { ...page, tab: 'bot' } : page
    set((state) => ({ pages: [...state.pages.filter((p) => p.kind !== page.kind), target] }))
  },
  closePage: (kind) =>
    set((state) =>
      state.pages.some((p) => p.kind === kind) ? { pages: state.pages.filter((p) => p.kind !== kind) } : state,
    ),
}))
