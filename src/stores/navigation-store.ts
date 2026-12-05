import type { SkillScope } from "@/types/skill"
import type { CronjobSchedule } from "@/types/cronjob"
import { create } from "zustand"
import type { BoardPageView } from "@/components/channel/BoardPage"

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
  | { kind: "workbench" }
  | { kind: "schedule" }
  | { kind: "plugins" }
  | { kind: "apps"; selection?: import("@/lib/mcp-app-navigation").AppSelection }
  | { kind: "canvas" }
  | { kind: "assistant" }
  /** Board and Channels are one page with two views, so they share state. */
  | { kind: "board"; view: BoardPageView }
  /** A Spec keeps the workbench's panels and chat surface, with its own header. */
  | { kind: "spec"; taskId: number; projectId: number }

export type MainViewKind = MainView["kind"]

export type FullPage =
  /** `tab`: the Settings tab to land on when something deep-linked in. */
  | { kind: "settings"; tab?: string }

export type PluginsView = { section: "extensions"; extensionId: string | null } | { section: "plugins"; pluginId: string | null } | { section: "skills"; skill: { name: string; scope: SkillScope } | null }
export type ScheduleTemplate = { name: string; prompt: string; schedule: CronjobSchedule }
export type ScheduleEditor = { kind: "new"; template?: ScheduleTemplate } | { kind: "edit"; id: number }
export type FullPageKind = FullPage["kind"]

interface NavigationStore {
  scheduleJobId: number | null
  workflowLink: { path: string; seq: number }
  pluginsView: PluginsView
  scheduleEditor: ScheduleEditor | null
  selectSchedule: (id: number | null) => void
  selectWorkflow: (id: number | null, target?: { runId?: number; nodeId?: string }) => void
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
  /** A task the Board should open its detail on; cleared once the Board consumes it. */
  boardTaskId: number | null
  /** A chat to show at its newest message; cleared once its transcript has moved there. */
  latestChatRequest: number | null

  showMain: (view: MainView) => void
  /** Back to the editor. */
  showWorkbench: () => void
  /** The Board with one task's detail open (an inbox notification, a task card in a chat). */
  openTask: (taskId: number) => void
  clearBoardTask: () => void
  requestChatLatest: (chatId: number) => void
  clearChatLatestRequest: () => void
  /** Open a full-screen page on top. One already in the stack moves to the top. */
  openPage: (page: FullPage) => void
  closePage: (kind: FullPageKind) => void
}

export const useNavigationStore = create<NavigationStore>()((set, get) => ({
  main: { kind: "workbench" },
  pages: [],
  workflowLink: { path: '/', seq: 0 },
  scheduleJobId: null,
  scheduleEditor: null,
  pluginsView: { section: "plugins", pluginId: null },
  selectSchedule: (scheduleJobId) => { set({ scheduleJobId }); get().showMain({ kind: "schedule" }) },
  selectWorkflow: (id, target) => {
    const path =
      id === null
        ? '/'
        : '/workflows/' +
          id +
          (target?.runId ? '/runs/' + target.runId : target?.nodeId ? '/nodes/' + encodeURIComponent(target.nodeId) : '')
    set({ workflowLink: { path, seq: get().workflowLink.seq + 1 } })
    get().showMain({ kind: "canvas" })
  },
  selectPlugins: (pluginsView) => { set({ pluginsView }); get().showMain({ kind: "plugins" }) },
  setScheduleEditor: (scheduleEditor) => { set({ scheduleEditor }); if (scheduleEditor) get().showMain({ kind: "schedule" }) },
  visited: new Set<MainViewKind>(["workbench"]),
  lastBoardView: null,
  boardTaskId: null,
  latestChatRequest: null,

  showMain: (view) =>
    set((state) => ({
      main: view,
      visited: state.visited.has(view.kind) ? state.visited : new Set([...state.visited, view.kind]),
      lastBoardView: view.kind === "board" ? view.view : state.lastBoardView,
    })),
  showWorkbench: () => set((state) => (state.main.kind === "workbench" ? state : { main: { kind: "workbench" } })),
  openTask: (taskId) => {
    set({ boardTaskId: taskId })
    useNavigationStore.getState().showMain({ kind: "board", view: "board" })
  },
  clearBoardTask: () => set({ boardTaskId: null }),
  requestChatLatest: (chatId) => set({ latestChatRequest: chatId }),
  clearChatLatestRequest: () => set({ latestChatRequest: null }),

  openPage: (page) =>
    set((state) => ({ pages: [...state.pages.filter((p) => p.kind !== page.kind), page] })),
  closePage: (kind) =>
    set((state) => (state.pages.some((p) => p.kind === kind) ? { pages: state.pages.filter((p) => p.kind !== kind) } : state)),
}))
