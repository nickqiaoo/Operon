// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { expect, it, vi } from "vitest"
import type { ActiveEntry } from "@/lib/active-conversations"
import { MobileFocus } from "./MobileFocus"
import { isMobileTab, MOBILE_TABS, MobileTabBar } from "./MobileTabBar"

vi.mock("@/components/active/ActiveConversations", () => ({
  AgentIcon: () => null,
  activeEntryTitle: (row: ActiveEntry) => row.title,
  useLocationLabel: () => () => "main",
}))
vi.mock("@/components/active/FocusApproval", () => ({
  FocusApproval: ({ entry }: { entry: ActiveEntry }) => <span>Review on {entry.machine}</span>,
}))
vi.mock("@/stores/chat-pending-input-store", () => ({
  useChatPendingInputStore: () => new Map([["air:7", [{}]], ["offline:7", [{}]]]),
}))
vi.mock("@/lib/chat-queries", () => ({
  useChatHistoryList: () => ({ items: [{ id: 7, title: "Local duplicate", updatedAt: 1 }, { id: 10, title: "Older chat", updatedAt: 1 }] }),
}))

it("keeps same-number chats separate, hides offline actions and deduplicates history on its own machine", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  const local: ActiveEntry = {
    group: "running", key: "chat:7", chatId: 7, machine: "Studio", title: "Build", at: Date.now(),
    workspaceId: 1, projectId: 1,
  }
  const air: ActiveEntry = { ...local, key: "air/chat:7", nodeId: "air", machine: "Air", group: "needs", title: "Tests" }
  const offline: ActiveEntry = { ...air, key: "offline/chat:7", nodeId: "offline", machine: "Mini", offline: true }
  const focus = { rows: [local, air, offline], multiple: true, hasMore: false, loading: false, loadMore: vi.fn() }
  const onOpen = vi.fn()
  try {
    await act(async () => root.render(<IntlProvider locale="en">
      <MobileFocus focus={focus} onOpen={onOpen} onAccount={vi.fn()} />
    </IntlProvider>))
    expect(container.textContent).toContain("Review on Air")
    expect(container.textContent).not.toContain("Review on Mini")
    expect(container.textContent).not.toContain("Older chat")
    const buttons = Array.from(container.querySelectorAll("button"))
    buttons.find(b => b.textContent?.includes("Mini"))!.click()
    expect(onOpen).not.toHaveBeenCalled()
    buttons.find(b => b.textContent?.includes("Air"))!.click()
    expect(onOpen).toHaveBeenCalledWith(air)
    await act(async () => buttons.find(b => b.textContent === "Recent")!.click())
    expect(container.textContent).toContain("Older chat")
    expect(container.textContent).not.toContain("Local duplicate")
    expect(container.textContent).toContain("Build")
    expect(container.textContent).toContain("Air")
  } finally {
    await act(async () => root.unmount())
  }
})

it("renders the same five navigation targets on Web and native shells", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  const change = vi.fn()
  try {
    await act(async () => root.render(<IntlProvider locale="en">
      <MobileTabBar active="projects" onChange={change} pending={1} />
    </IntlProvider>))
    expect(MOBILE_TABS).toEqual(["focus", "chats", "projects", "bots", "channel"])
    expect(["assistant", "changes", "more"].some(isMobileTab)).toBe(false)
    const buttons = Array.from(container.querySelectorAll("button"))
    expect(buttons.map(b => b.textContent)).toEqual(["Focus", "Chats", "Projects", "Bots", "Board"])
    expect(container.querySelector('[aria-current="page"]')?.textContent).toBe("Projects")
    buttons[3].click()
    expect(change).toHaveBeenCalledWith("bots")
  } finally {
    await act(async () => root.unmount())
  }
})
