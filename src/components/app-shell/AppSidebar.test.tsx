// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useAppShellStore } from "@/stores/app-shell-store"
import { startNewChat } from "@/lib/new-chat"
import { AppSidebar } from "./AppSidebar"
import {
  HISTORY_BUTTONS_MIN_LEFT,
  HISTORY_BUTTONS_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH,
  NEW_CHAT_BUTTON_LEFT,
  TITLEBAR_TOGGLE_CLEARANCE,
} from "./constants"

vi.mock("@/components/project/ProjectSidebar", () => ({
  ProjectSidebar: () => <div data-testid="mock-project-sidebar" />,
}))

vi.mock("@/lib/new-chat", () => ({
  startNewChat: vi.fn(() => Promise.resolve()),
}))

vi.mock("./use-sidebar-attention", () => ({
  useSidebarAttention: () => null,
}))

describe("AppSidebar collapsed titlebar New chat button", () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.mocked(startNewChat).mockClear()
    useAppShellStore.setState({ sidebarCollapsed: false })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <IntlProvider locale="en">
          <AppSidebar onOpenSpec={vi.fn()} onOpenNotification={vi.fn()} onOpenChat={vi.fn()}>
            <div>content</div>
          </AppSidebar>
        </IntlProvider>,
      )
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it("places New chat after Back / Forward and keeps clearance below the minimum open sidebar width", () => {
    expect(NEW_CHAT_BUTTON_LEFT).toBeGreaterThan(HISTORY_BUTTONS_MIN_LEFT + HISTORY_BUTTONS_WIDTH)
    expect(TITLEBAR_TOGGLE_CLEARANCE).toBeGreaterThan(NEW_CHAT_BUTTON_LEFT)
    expect(TITLEBAR_TOGGLE_CLEARANCE).toBeLessThan(LEFT_SIDEBAR_MIN_WIDTH)
  })

  it("only shows New chat in the titlebar when the sidebar is collapsed and starts a new chat on click", async () => {
    expect(container.querySelector('[data-testid="titlebar-new-chat"]')).toBeNull()

    await act(async () => {
      useAppShellStore.setState({ sidebarCollapsed: true })
    })

    const button = container.querySelector<HTMLButtonElement>('[data-testid="titlebar-new-chat"]')
    expect(button).not.toBeNull()
    expect(button?.getAttribute("aria-label")).toBe("New chat")
    expect(button?.parentElement?.style.left).toBe(`${NEW_CHAT_BUTTON_LEFT}px`)

    await act(async () => {
      button?.click()
    })
    expect(startNewChat).toHaveBeenCalledTimes(1)

    await act(async () => {
      useAppShellStore.setState({ sidebarCollapsed: false })
    })
    expect(container.querySelector('[data-testid="titlebar-new-chat"]')).toBeNull()
  })
})
