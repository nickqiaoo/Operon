import { beforeEach, describe, expect, it } from "vitest"
import { useNavigationStore } from "./navigation-store"

const initial = useNavigationStore.getState()

beforeEach(() => {
  useNavigationStore.setState(initial, true)
})

const kinds = () => useNavigationStore.getState().pages.map((page) => page.kind)

describe("full-screen page stack", () => {
  it("reopens Settings at another tab without duplicating the overlay", () => {
    initial.openPage({ kind: "settings" })
    initial.openPage({ kind: "settings", tab: "skills" })
    expect(kinds()).toEqual(["settings"])
    expect(useNavigationStore.getState().pages[0]).toMatchObject({ tab: "skills" })
  })

  it("keeps selections across views and records every destination", () => {
    initial.selectSchedule(7)
    initial.selectPlugins({ section: "skills", skill: { name: "example", scope: "global" } })
    initial.selectWorkflow(9)
    initial.setScheduleEditor({ kind: "edit", id: 7 })
    expect(useNavigationStore.getState()).toMatchObject({
      main: { kind: "schedule" }, workflowLink: { path: "/workflows/9", seq: 1 }, scheduleJobId: 7, scheduleEditor: { kind: "edit", id: 7 },
      pluginsView: { section: "skills", skill: { name: "example", scope: "global" } },
    })
    expect([...useNavigationStore.getState().visited]).toEqual(["workbench", "schedule", "plugins", "canvas"])
  })

  it("leaves the state untouched when closing a page that is not open", () => {
    const before = useNavigationStore.getState()
    before.closePage("settings")
    expect(useNavigationStore.getState()).toBe(before)
  })
})

describe("main view", () => {
  it("records each view the first time it is shown, so it stays mounted afterwards", () => {
    const { showMain, showWorkbench } = useNavigationStore.getState()
    showMain({ kind: "assistant" })
    showWorkbench()
    const { main, visited } = useNavigationStore.getState()
    expect(main).toEqual({ kind: "workbench" })
    expect([...visited].sort()).toEqual(["assistant", "workbench"])
  })

  it("remembers the last Board view while another view is up", () => {
    const { showMain, showWorkbench } = useNavigationStore.getState()
    showMain({ kind: "board", view: "channels" })
    showWorkbench()
    expect(useNavigationStore.getState().lastBoardView).toBe("channels")
  })

  it("opens a task on the Board view and keeps the target until the Board consumes it", () => {
    const { showMain, openTask } = useNavigationStore.getState()
    showMain({ kind: "board", view: "channels" })
    openTask(42)
    expect(useNavigationStore.getState().main).toEqual({ kind: "board", view: "board" })
    expect(useNavigationStore.getState().boardTaskId).toBe(42)

    useNavigationStore.getState().clearBoardTask()
    expect(useNavigationStore.getState().boardTaskId).toBeNull()
  })

  it("builds workflow deep links and bumps seq on repeated navigation", () => {
    const { selectWorkflow } = useNavigationStore.getState()
    selectWorkflow(5)
    expect(useNavigationStore.getState().workflowLink).toEqual({ path: "/workflows/5", seq: 1 })
    expect(useNavigationStore.getState().main).toEqual({ kind: "canvas" })

    selectWorkflow(5, { runId: 9 })
    expect(useNavigationStore.getState().workflowLink).toEqual({ path: "/workflows/5/runs/9", seq: 2 })

    selectWorkflow(5)
    const firstSeq = useNavigationStore.getState().workflowLink.seq
    selectWorkflow(5)
    expect(useNavigationStore.getState().workflowLink).toEqual({ path: "/workflows/5", seq: firstSeq + 1 })

    selectWorkflow(null)
    expect(useNavigationStore.getState().workflowLink).toEqual({ path: "/", seq: firstSeq + 2 })
  })
})
