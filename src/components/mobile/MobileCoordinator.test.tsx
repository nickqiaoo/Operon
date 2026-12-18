// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { expect, it, vi } from "vitest"
import { usePhoneTitle } from "@/components/coordinator/PhonePanels"
import { MobileHeaderContext, type MobileHeaderShell } from "./MobileHeader"
import { MobileCoordinator } from "./MobileCoordinator"
import { useNavigationStore } from "@/stores/navigation-store"
import { dispatchBack } from "@/hooks/useAndroidBackButton"

vi.mock("@/stores/workspace-sync", () => ({ switchPanelOwner: vi.fn() }))
vi.mock("@/stores/coordinator-ui-store", () => ({ useCoordinatorUiStore: () => false }))
vi.mock("@/components/coordinator/CoordinatorPanels", () => ({
  CoordinatorPanelProvider: ({ children }: { children: ReactNode }) => children,
  CoordinatorSlot: ({ section }: { section: string }) => <div>{section}</div>,
}))
vi.mock("@/components/bot/BotHomePage", () => ({
  BotHomePage: () => { usePhoneTitle("Alex", "Air"); return null },
}))
vi.mock("@/components/logical-project/LogicalProjectPage", () => ({
  LogicalProjectPage: () => { usePhoneTitle("Operon", "Studio"); return null },
}))

it.each([
  { project: true, title: "Operon", primary: "overview", details: "context", other: "pulls" },
  { project: false, title: "Alex", primary: "activity", details: "bot", other: "bot-files" },
])("routes the floating $title header to its own panels and back", async ({ project, title, primary, details, other }) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  const onBack = vi.fn()
  const publishHeader = vi.fn<MobileHeaderShell["publishHeader"]>()
  const shell: MobileHeaderShell = {
    native: true, nativeRootHeaders: true, topInset: "0px", barHeight: 44, tabBarOverlay: 0,
    projectName: null, workspaceName: null, openContext: vi.fn(), bell: null, publishHeader, clearHeader: vi.fn(),
  }
  const header = () => publishHeader.mock.calls.at(-1)![1]
  try {
    await act(async () => root.render(<IntlProvider locale="en"><MobileHeaderContext.Provider value={shell}>
      <MobileCoordinator project={project} keyboardOpen={false} onBack={onBack} onOpenChat={vi.fn()} />
    </MobileHeaderContext.Provider></IntlProvider>))
    expect(container.querySelector("header")).toBeNull()
    expect(header().navigation?.title).toBe(title)
    await act(async () => header().actions?.[0].onClick())
    expect(container.textContent).toBe(primary)
    await act(async () => header().menu?.onSelect(other))
    expect(container.textContent).toBe(other)
    await act(async () => header().navigation?.onBack())
    expect(onBack).not.toHaveBeenCalled()
    expect(header().navigation?.onTitlePress).toBeUndefined()
    expect(header().menu?.nodes.map(node => node.id)).toContain(details)
    await act(async () => header().menu?.onSelect(details))
    expect(container.textContent).toBe(details)
    await act(async () => header().navigation?.onBack())
    const owner = project ? { kind: "project", logicalProjectId: "test" } as const : { kind: "bot", botId: 7 } as const
    useNavigationStore.getState().showMain({ ...owner, thread: { chatId: 9, title: "Worker" } })
    expect(dispatchBack()).toBe(true)
    expect(useNavigationStore.getState().main).toEqual(owner)
    expect(onBack).not.toHaveBeenCalled()
    expect(dispatchBack()).toBe(true)
    expect(onBack).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    useNavigationStore.getState().showWorkbench()
  }
})
