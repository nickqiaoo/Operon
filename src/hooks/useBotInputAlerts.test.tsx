// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { toast } from "sonner"
import { useBotInputAlerts } from "./useBotInputAlerts"
import { watchChatStatus } from "@/lib/chat-status-events"
import { useNavigationStore } from "@/stores/navigation-store"
import { useNotificationStore } from "@/stores/notification-store"

let emit: (event: unknown) => void
vi.mock("@/lib/event-stream", () => ({
  subscribeEvents: (_name: string, handlers: { onEvent: typeof emit }) => {
    emit = handlers.onEvent
    return { close() {} }
  },
}))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(() => 1), { dismiss: vi.fn() }) }))

function Alerts() {
  useBotInputAlerts()
  return null
}

it("alerts once per live Bot request, respects visibility and quiet hours, and targets the right remote chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const api = { isWindowFocused: vi.fn(async () => true), showNotification: vi.fn() }
  vi.stubGlobal("electronAPI", api)
  const root = createRoot(document.createElement("div"))
  const release = watchChatStatus("remote")
  const bot = { id: 4, homeChatId: 12, name: "Alex", quiet: false }
  const input = { bot, toolName: "Bash", inputPreview: "private command", userFacing: true, approvalId: "a" }
  const send = async (...pending: typeof input[]) => {
    emit({ type: "pending-input", chatId: 14, pending })
    await Promise.resolve()
  }
  try {
    await act(async () => root.render(<Alerts />))
    emit({ type: "sync", turns: [], pendingInput: [{ chatId: 14, pending: [input] }], backgroundTasks: [], promptSuggestions: [] })
    await send(input)
    expect(toast).not.toHaveBeenCalled()
    const next = { ...input, approvalId: "b" }
    await send(input, next)
    await send(next)
    expect(toast).toHaveBeenCalledTimes(1)
    const action = vi.mocked(toast).mock.calls[0][1]?.action
    if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Review")
    action.onClick({} as React.MouseEvent<HTMLButtonElement>)
    expect(useNavigationStore.getState().botReview).toEqual({ botId: 4, nodeId: "remote", chatId: 14, approvalId: "b" })
    await send(input)
    expect(toast.dismiss).toHaveBeenCalledWith(1)
    expect(toast).toHaveBeenCalledTimes(1)
    api.isWindowFocused.mockResolvedValue(false)
    await send({ ...input, approvalId: "quiet", bot: { ...bot, quiet: true } })
    useNotificationStore.getState().setNotifyOnApproval(false)
    await send(input)
    expect(api.showNotification).not.toHaveBeenCalled()
    useNotificationStore.getState().setNotifyOnApproval(true)
    await send({ ...next, toolName: "AskUserQuestion" })
    expect(api.showNotification).toHaveBeenCalledTimes(1)
    expect(api.showNotification).toHaveBeenCalledWith({
      title: "Alex", body: "Question for you", review: { botId: 4, nodeId: "remote", chatId: 14, approvalId: "b" },
    })
  } finally {
    release()
    await act(async () => root.unmount())
    useNavigationStore.getState().showWorkbench()
    useNotificationStore.getState().setNotifyOnApproval(true)
    vi.unstubAllGlobals()
  }
})
