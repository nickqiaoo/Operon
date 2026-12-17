// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { afterEach, expect, it, vi } from "vitest"
import { useChatRunningStore } from "@/stores/chat-running-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { SidebarProjectsGroup, SidebarBotsGroup } from "./SidebarGroups"

vi.mock("@/components/active/ActiveConversations", () => ({ useChatAttention: () => null }))
vi.mock("@/components/bot/BotsPage", () => ({ BotFormDialog: () => null }))
vi.mock("@/components/logical-project/NewProjectDialog", () => ({ NewProjectDialog: () => null }))
vi.mock("./Directory", () => ({
  useDirectoryMachines: () => ({ machines: [] }),
  useProjectDirectory: () => ({
    sources: [{ online: true, items: [1, 3, 4, 2].map(id => ({
      logicalProjectId: String(id), name: "Project " + id, createdAt: id, updatedAt: 10 - id,
      coordinatorRef: { chatId: id }, archived: id === 4,
    })) }],
  }),
  useBotDirectory: () => ({ sources: [], bots: [2, 1, 3].map(id => ({ source: { online: true }, bot: { id, name: "Bot " + id, createdAt: id } })) }),
}))

afterEach(() => {
  useNavigationStore.getState().showWorkbench()
  vi.unstubAllGlobals()
})

it("keeps Projects and Bots in creation order on selection and hides sidebar counts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const host = document.createElement("div")
  const root = createRoot(host)
  try {
    await act(async () => root.render(
      <IntlProvider locale="en">
        <SidebarProjectsGroup onNavigate={vi.fn()} />
        <SidebarBotsGroup onNavigate={vi.fn()} />
      </IntlProvider>,
    ))
    for (const group of ["project", "bot"]) {
      const heading = host.querySelector(`[data-testid="sidebar-group-${group}s"]`)
      expect(heading?.textContent?.toLowerCase()).toBe(group + "s")
      const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>(`[data-testid^="sidebar-${group}-"]`))
      const ids = () => rows().map(row => row.dataset.testid)
      const expected = [3, 2, 1].map(id => `sidebar-${group}-${id}`)
      expect(ids()).toEqual(expected)
      await act(async () => rows()[2].click())
      expect(ids()).toEqual(expected)
      expect(rows()[2].getAttribute("aria-current")).toBe("page")
    }
    const state = () => host.querySelector('[data-testid="sidebar-bot-1"] .bot-presence')?.getAttribute("data-state")
    const runs = useChatRunningStore.getState()
    await act(async () => runs.set({ chatId: 12, nodeId: "other" }, true, { botId: 1 }))
    expect(state()).toBe("idle")
    await act(async () => runs.sync("local", [{ chatId: 12, botId: 1 }, { chatId: 13, botId: 1 }]))
    expect(state()).toBe("working")
    await act(async () => runs.set({ chatId: 12 }, false))
    expect(state()).toBe("working")
    await act(async () => runs.set({ chatId: 13 }, false))
    expect(state()).toBe("idle")
    await act(async () => runs.sync("other", []))
  } finally {
    await act(async () => root.unmount())
  }
})
