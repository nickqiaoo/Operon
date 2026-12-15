import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => {
  const api = { aiSessionCleanup: () => Promise.resolve() }
  return { api, apiFor: () => api }
})
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }))
vi.mock("@/lib/web-auth", () => ({ getSelectedNodeId: () => null }))

import { useAppShellStore } from "./app-shell-store"
import { useEditorStore } from "./editor-store"
import { useNavigationStore } from "./navigation-store"
import { goBack, goForward, startNavigationHistory, useNavigationHistory } from "./navigation-history"
import { useProjectStore, type Project } from "./project-store"
import { useTabsStore } from "./tabs-store"
import { bindWorkspaceStores, DESKTOP_WORKSPACE_SYNC } from "./workspace-sync"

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

const settle = () => vi.advanceTimersByTime(100)
const nav = () => useNavigationStore.getState()
const editor = () => useEditorStore.getState()
const history = () => useNavigationHistory.getState()
const mainKind = () => nav().main.kind
const selectWorkspace = (id: number, projectId: number) => useProjectStore.getState().setActiveWorkspace(id, projectId)
/** A saved chat's tab, as opening it from the sidebar makes. */
const openSavedChat = (chatId: number) => editor().openChatTab(`chat:${chatId}`, `Chat ${chatId}`)

let stops: Array<() => void> = []

beforeEach(() => {
  vi.useFakeTimers()
  useProjectStore.setState({
    projects: [project(1, [WORKSPACE_A]), project(2, [WORKSPACE_B])],
    activeProjectId: 1,
    activeWorkspaceId: WORKSPACE_A,
    activeNodeId: null,
  })
  useEditorStore.setState({
    tabs: [],
    activeTabId: "",
    currentWorkspaceId: null,
    currentProjectId: null,
    currentNodeId: null,
    workspaceStates: {},
  })
  useTabsStore.setState({ byWorkspace: {}, currentWorkspaceId: null })
  useAppShellStore.setState({ panelsOpenByWorkspace: {}, panelWorkspaceKey: null })
  useNavigationStore.setState({ main: { kind: "workbench" }, pages: [], scheduleJobId: null })
  stops = [bindWorkspaceStores(DESKTOP_WORKSPACE_SYNC)]
  openSavedChat(1)
  stops.push(startNavigationHistory())
})

afterEach(() => {
  for (const stop of stops) stop()
  vi.useRealTimers()
})

describe("navigation history", () => {
  it("keeps same-number schedules on separate hosts when moving through history", () => {
    nav().selectSchedule(7)
    settle()
    nav().selectSchedule(7, "air")
    settle()
    goBack()
    settle()
    expect(nav()).toMatchObject({ scheduleJobId: 7, scheduleNodeId: undefined })
    goForward()
    settle()
    expect(nav()).toMatchObject({ scheduleJobId: 7, scheduleNodeId: "air" })
    nav().selectSchedule(null)
    expect(nav().scheduleNodeId).toBeUndefined()
  })

  it("goes back and forward between pages and chats", () => {
    nav().showMain({ kind: "board", view: "board" })
    settle()
    nav().selectSchedule(7)
    settle()
    expect(history()).toMatchObject({ canGoBack: true, canGoForward: false })

    goBack()
    settle()
    expect(nav().main).toEqual({ kind: "board", view: "board" })

    goBack()
    settle()
    expect(mainKind()).toBe("workbench")
    expect(editor().activeTabId).toBe("chat:1")
    expect(history()).toMatchObject({ canGoBack: false, canGoForward: true })

    goForward()
    goForward()
    settle()
    expect(mainKind()).toBe("schedule")
    expect(nav().scheduleJobId).toBe(7)
  })

  it("records one place for a click that moves several stores", () => {
    nav().showMain({ kind: "assistant" })
    settle()
    // What opening a chat from the Assistant does: workbench, then workspace, then tab.
    nav().showWorkbench()
    selectWorkspace(WORKSPACE_B, 2)
    openSavedChat(2)
    settle()

    expect(history().entries).toHaveLength(3)
    goBack()
    settle()
    expect(mainKind()).toBe("assistant")
  })

  it("switches back to the workspace a chat was in", () => {
    selectWorkspace(WORKSPACE_B, 2)
    openSavedChat(2)
    settle()

    goBack()
    settle()
    expect(useProjectStore.getState().activeWorkspaceId).toBe(WORKSPACE_A)
    expect(editor().activeTabId).toBe("chat:1")
  })

  it("reopens a saved chat whose tab was closed", () => {
    openSavedChat(2)
    settle()
    editor().closeTab("chat:1")
    settle()

    goBack()
    settle()
    expect(editor().activeTabId).toBe("chat:1")
    expect(editor().tabs.map((t) => t.id)).toContain("chat:1")
  })

  it("skips and drops a place that is gone", () => {
    const draft = editor().createChatTab("codex")
    settle()
    nav().showMain({ kind: "plugins" })
    settle()
    // A chat never sent can't be opened again once closed.
    editor().closeTab(draft)
    settle()

    goBack()
    settle()
    expect(mainKind()).toBe("workbench")
    expect(editor().activeTabId).toBe("chat:1")
    expect(history().entries.some((e) => e.kind === "workbench" && e.tabId === draft)).toBe(false)
  })

  it("drops the forward entries once the user goes somewhere new", () => {
    nav().showMain({ kind: "board", view: "board" })
    settle()
    goBack()
    settle()
    nav().showMain({ kind: "assistant" })
    settle()

    expect(history().canGoForward).toBe(false)
    expect(history().entries.map((e) => (e.kind === "page" ? e.main.kind : e.kind))).toEqual(["workbench", "assistant"])
  })

  it("comes back to the workbench with no chat open", () => {
    editor().closeTab("chat:1")
    settle()
    nav().showMain({ kind: "assistant" })
    settle()

    goBack()
    settle()
    expect(mainKind()).toBe("workbench")
    expect(editor().activeTabId).toBe("")
  })

})
