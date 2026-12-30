// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useBotInputAlerts } from './useBotInputAlerts'
import { watchChatStatus } from '@/lib/chat-status-events'
import { useNotificationStore } from '@/stores/notification-store'

let emit: (event: unknown) => void
vi.mock('@/lib/event-stream', () => ({
  subscribeEvents: (_name: string, handlers: { onEvent: typeof emit }) => {
    emit = handlers.onEvent
    return { close() {} }
  },
}))
vi.mock('sonner', () => ({ toast: vi.fn() }))

function Alerts() {
  useBotInputAlerts()
  return null
}

it('keeps foreground requests silent and sends one native alert per new background request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const api = { isWindowFocused: vi.fn(async () => true), showNotification: vi.fn() }
  vi.stubGlobal('electronAPI', api)
  const root = createRoot(document.createElement('div'))
  const release = watchChatStatus('remote')
  const bot = { id: 4, homeChatId: 12, name: 'Alex', avatarId: 'fox:hearts', quiet: false }
  const input = { bot, toolName: 'Bash', inputPreview: 'private command', userFacing: true, approvalId: 'a' }
  const send = async (...pending: (typeof input)[]) => {
    emit({ type: 'pending-input', chatId: 14, pending })
    await Promise.resolve()
  }
  try {
    await act(async () => root.render(<Alerts />))
    emit({
      type: 'sync',
      turns: [],
      pendingInput: [{ chatId: 14, pending: [input] }],
      backgroundTasks: [],
      promptSuggestions: [],
    })
    await send(input)
    expect(toast).not.toHaveBeenCalled()
    const next = { ...input, approvalId: 'b' }
    await send(input, next)
    await send(next)
    await send({ ...input, toolName: 'AskUserQuestion' })
    expect(toast).not.toHaveBeenCalled()
    expect(api.showNotification).not.toHaveBeenCalled()
    api.isWindowFocused.mockResolvedValue(false)
    await send({ ...input, approvalId: 'quiet', bot: { ...bot, quiet: true } })
    useNotificationStore.getState().setNotifyOnApproval(false)
    await send(input)
    expect(api.showNotification).not.toHaveBeenCalled()
    useNotificationStore.getState().setNotifyOnApproval(true)
    await send({ ...next, toolName: 'AskUserQuestion' })
    await send({ ...next, toolName: 'AskUserQuestion' })
    expect(api.showNotification).toHaveBeenCalledTimes(1)
    expect(api.showNotification).toHaveBeenCalledWith({
      title: 'Alex',
      icon: 'ic_bot_15',
      body: 'Question for you',
      review: { botId: 4, nodeId: 'remote', chatId: 14, approvalId: 'b' },
    })
    await send(input)
    expect(api.showNotification).toHaveBeenCalledTimes(2)
    expect(api.showNotification).toHaveBeenLastCalledWith({
      title: 'Alex',
      icon: 'ic_bot_15',
      body: 'Approval required',
      review: { botId: 4, nodeId: 'remote', chatId: 14, approvalId: 'a' },
    })
    expect(toast).not.toHaveBeenCalled()
  } finally {
    release()
    await act(async () => root.unmount())
    useNotificationStore.getState().setNotifyOnApproval(true)
    vi.unstubAllGlobals()
  }
})
