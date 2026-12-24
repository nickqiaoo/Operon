import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useCoordinatorUiStore } from "@/stores/coordinator-ui-store"
import { useAppShellStore } from "@/stores/app-shell-store"
import { useTabsStore } from "@/stores/tabs-store"

const manager = vi.hoisted(() => ({
  ensure: vi.fn(),
  setBrowserUseActive: vi.fn(),
  setBrowserUseCursor: vi.fn(),
  setBrowserUseViewport: vi.fn(),
  setCaptureSurface: vi.fn(),
}))

vi.mock("./BrowserManager", () => ({ browserManager: manager }))

import { installBrowserUseBridge } from "./browser-use-bridge"

interface BrowserUseRequest {
  id: number
  action: string
  payload?: unknown
}

type RequestHandler = (request: BrowserUseRequest) => Promise<void>

let requestHandler: RequestHandler | null = null
const respond = vi.fn()

beforeEach(() => {
  requestHandler = null
  respond.mockReset()
  manager.ensure.mockReset()
  manager.setBrowserUseActive.mockReset()
  manager.setBrowserUseCursor.mockReset()
  manager.setBrowserUseViewport.mockReset()
  manager.setCaptureSurface.mockReset()
  useTabsStore.setState({
    right: { tabs: [], activeTabId: null },
    bottom: { tabs: [], activeTabId: null },
    byWorkspace: {},
    currentWorkspaceId: null,
    coordinator: undefined,
  })

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      electronAPI: {
        browser: {
          onRequest: (handler: RequestHandler) => {
            requestHandler = handler
            return () => {
              requestHandler = null
            }
          },
          respond,
        },
      },
    },
  })
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window")
})

describe("Browser Use renderer bridge", () => {
  it("moves a background worker page into its Bot without taking over the repository", async () => {
    const store = useTabsStore.getState()
    store.setActiveWorkspace("64")
    store.openTab("right", { tabId: "files", title: "Files", isClosable: true,
      payload: { type: "workspace-browser", rootPath: "/blog", selectedPath: null } })
    const uninstall = installBrowserUseBridge()
    try {
      await requestHandler?.({ id: 1, action: "createTab", payload: { chatId: "178" } })
      const instanceId = respond.mock.calls[0][0].result
      await requestHandler?.({ id: 2, action: "selectTab", payload: { instanceId } })
      expect(useTabsStore.getState().right.activeTabId).toBe("files")
      const key = "coordinator/bot/7"
      store.setActiveWorkspace(key, { key, sections: ["activity"], chatId: 177 })
      store.setActiveWorkspace(key, { key, sections: ["activity"], chatId: 178 })
      expect(useTabsStore.getState().right.tabs.at(-1)?.payload).toMatchObject({ instanceId, chatId: 178 })
      expect(useTabsStore.getState().byWorkspace["64"].right.tabs.map(t => t.tabId)).toEqual(["files"])
    } finally {
      uninstall()
    }
  })

  it("puts a page's new tab in its opener's place, and goes back when it closes", async () => {
    const uninstall = installBrowserUseBridge()
    const request = async (action: string, payload: object) => {
      await requestHandler?.({ id: 1, action, payload })
      return (respond.mock.calls.at(-1)?.[0] as { result: string }).result
    }
    const active = () => useTabsStore.getState().right.activeTabId
    try {
      const opener = await request("createTab", { url: "https://a.example/" })
      const other = await request("createTab", { url: "https://b.example/" })
      const open = (background: boolean) =>
        request("createTab", { url: "https://c.example/", opener: { instanceId: opener, background } })
      // The opener is not the page on screen.
      await open(false)
      expect(active()).toBe(`browser:${other}`)
      useTabsStore.getState().activateTab("right", `browser:${opener}`)
      await open(true)
      expect(active()).toBe(`browser:${opener}`)
      const shown = await open(false)
      expect(active()).toBe(`browser:${shown}`)
      // Starts empty; the main process loads the address with its referrer.
      expect(manager.ensure).toHaveBeenLastCalledWith(shown, "about:blank", undefined, "https://c.example/")
      await request("closeTab", { instanceId: shown, returnTo: opener })
      expect(active()).toBe(`browser:${opener}`)
    } finally {
      uninstall()
    }
  })

  it("shows a requested Activity page without giving other threads control of the panel", async () => {
    const store = useTabsStore.getState()
    store.setActiveWorkspace("coordinator/bot/7", { key: "coordinator/bot/7", sections: ["activity"], chatId: 177 })
    useCoordinatorUiStore.setState({ embeddedBrowserChatId: 178 })
    const uninstall = installBrowserUseBridge()
    const request = async (action: string, payload: object) => {
      await requestHandler?.({ id: 1, action, payload })
      return respond.mock.calls.at(-1)?.[0] as { ok: boolean; result: unknown }
    }
    try {
      const { result: instanceId } = await request("createTab", { chatId: "178", url: "about:blank" })
      expect((await request("getBrowserVisibility", { instanceId })).result).toBe(false)
      expect((await request("setBrowserVisibility", { instanceId, visible: true })).ok).toBe(true)
      expect(useAppShellStore.getState().rightPanelOpen).toBe(true)
      expect(useTabsStore.getState().right.activeTabId).toBe(`browser:${instanceId}`)
      expect((await request("getBrowserVisibility", { instanceId })).result).toBe(true)
      const next = await request("createTab", { chatId: "178", url: "about:blank" })
      expect(useTabsStore.getState().right.activeTabId).toBe(`browser:${next.result}`)
      store.activateTab("right", "coordinator/bot/7/activity")
      expect((await request("getBrowserVisibility", { instanceId: next.result })).result).toBe(false)
      useCoordinatorUiStore.setState({ embeddedBrowserChatId: 179 })
      expect((await request("setBrowserVisibility", { instanceId, visible: true })).ok).toBe(false)
      expect(useTabsStore.getState().right.activeTabId).toBe("coordinator/bot/7/activity")
    } finally {
      useCoordinatorUiStore.setState({ embeddedBrowserChatId: undefined })
      uninstall()
    }
  })

  it("parks a webview first, then writes background-conversation tabs into the UI store", async () => {
    const order: string[] = []
    manager.ensure.mockImplementation(() => {
      order.push("ensure")
      return {}
    })
    const unsubscribeStore = useTabsStore.subscribe(() => order.push("store"))
    const uninstall = installBrowserUseBridge()

    try {
      expect(requestHandler).not.toBeNull()
      await requestHandler?.({
        id: 1,
        action: "createTab",
        payload: { url: "about:blank", chatId: "4242" },
      })

      const response = respond.mock.calls[0]?.[0] as
        | { id: number; ok: boolean; result?: unknown }
        | undefined
      expect(response).toMatchObject({ id: 1, ok: true })
      expect(typeof response?.result).toBe("string")
      expect(manager.ensure).toHaveBeenCalledWith(
        response?.result,
        "about:blank",
        "4242"
      )
      expect(order.slice(0, 2)).toEqual(["ensure", "store"])
      expect(useTabsStore.getState().right.tabs[0]?.payload).toMatchObject({
        type: "browser",
        instanceId: response?.result,
        url: "about:blank",
        chatId: 4242,
      })
    } finally {
      uninstall()
      unsubscribeStore()
    }
  })

  it("returns the genuinely selected browser tab for each conversation", async () => {
    useTabsStore.setState({
      right: {
        tabs: [
          {
            tabId: "browser:a1",
            title: "A1",
            isClosable: true,
            payload: { type: "browser", instanceId: "a1", url: "", chatId: 1 },
          },
          {
            tabId: "browser:a2",
            title: "A2",
            isClosable: true,
            payload: { type: "browser", instanceId: "a2", url: "", chatId: 1 },
          },
          {
            tabId: "browser:b1",
            title: "B1",
            isClosable: true,
            payload: { type: "browser", instanceId: "b1", url: "", chatId: 2 },
          },
        ],
        activeTabId: "browser:a1",
      },
      bottom: { tabs: [], activeTabId: null },
    })
    const uninstall = installBrowserUseBridge()

    try {
      await requestHandler?.({ id: 2, action: "getTabPresentation", payload: {} })
      expect(respond).toHaveBeenCalledWith({
        id: 2,
        ok: true,
        result: { activeInstanceIds: ["a1", "b1"] },
      })
    } finally {
      uninstall()
    }
  })

  it("routes cursor and viewport commands to a separate BrowserManager host", async () => {
    const uninstall = installBrowserUseBridge()

    try {
      await requestHandler?.({
        id: 3,
        action: "setBrowserUseCursor",
        payload: { instanceId: "tab-a", cursor: { x: 12, y: 34 } },
      })
      await requestHandler?.({
        id: 4,
        action: "setBrowserViewport",
        payload: { instanceId: "tab-a", size: { width: 1280, height: 800 } },
      })
      await requestHandler?.({
        id: 5,
        action: "setBrowserViewport",
        payload: { instanceId: "tab-a", size: null },
      })

      expect(manager.setBrowserUseCursor).toHaveBeenCalledWith("tab-a", { x: 12, y: 34 })
      expect(manager.setBrowserUseViewport).toHaveBeenNthCalledWith(1, "tab-a", {
        width: 1280,
        height: 800,
      })
      expect(manager.setBrowserUseViewport).toHaveBeenNthCalledWith(2, "tab-a", null)
    } finally {
      uninstall()
    }
  })
})
