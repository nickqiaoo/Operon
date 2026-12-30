// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useChatNotifications } from './useNotification'
import { useNotificationStore } from '@/stores/notification-store'

const api = {
  isWindowFocused: vi.fn(async () => false),
  showNotification: vi.fn(),
}
const bot = { id: 7, name: 'Mira', avatarId: 'fox:hearts' } as const
const agent = { providerId: 'codex', modelLabel: 'Test model', providerGroup: 'Codex' }
const answer: UIMessage = {
  id: 'reply',
  role: 'assistant',
  parts: [
    { type: 'text', text: 'Internal progress' },
    { type: 'dynamic-tool', toolCallId: 'a', toolName: 'read', state: 'output-available', input: {}, output: 'secret' },
    { type: 'text', text: '## **Review** ready\n\nSee the [draft](https://example.com)' },
  ],
}
type Context = Parameters<typeof useChatNotifications>[2]
let root: ReturnType<typeof createRoot>
function Observer({ status, reply, ctx }: { status: 'streaming' | 'ready'; reply: UIMessage; ctx: Context }) {
  useChatNotifications(status, [reply], ctx)
  return null
}
async function complete(ctx: Context, reply = answer) {
  for (const status of ['streaming', 'ready'] as const) {
    await act(async () => root.render(<Observer status={status} reply={reply} ctx={ctx} />))
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('electronAPI', api)
  api.isWindowFocused.mockResolvedValue(false)
  api.showNotification.mockClear()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  useNotificationStore.getState().setNotifyOnComplete(true)
  vi.unstubAllGlobals()
})

it('uses the Bot name, exact avatar, and final visible reply in both home and activity chats', async () => {
  await complete({ ...agent, bot, botHome: true })
  await complete({ ...agent, bot })
  expect(api.showNotification).toHaveBeenCalledTimes(2)
  for (const [payload] of api.showNotification.mock.calls) {
    expect(payload).toEqual({ title: 'Mira', body: 'Review ready See the draft', icon: 'ic_bot_15' })
  }
})

it('uses the tab title on an older Bot server, and preserves ordinary agent copy', async () => {
  await complete({ ...agent, botName: 'Mira', botHome: true })
  expect(api.showNotification).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Mira' }))
  await complete(agent)
  expect(api.showNotification).toHaveBeenLastCalledWith({
    title: 'Response Complete',
    body: 'Test model (Codex) has finished its response.',
    icon: 'ic_provider_openai',
  })
})

it('keeps workers, unfinished replies, focused windows and opted-out completions silent', async () => {
  await complete({ bot, botWorker: true })
  await complete({ bot }, { ...answer, parts: answer.parts.slice(0, 2) })
  await complete({ bot }, { ...answer, parts: [{ type: 'text', text: 'draft', state: 'streaming' }] })
  await complete(
    { bot },
    { ...answer, parts: [{ type: 'text', text: 'old', providerMetadata: { runtime: { superseded: true } } }] },
  )
  api.isWindowFocused.mockResolvedValue(true)
  await complete({ bot })
  api.isWindowFocused.mockResolvedValue(false)
  act(() => useNotificationStore.getState().setNotifyOnComplete(false))
  await complete({ bot })
  expect(api.showNotification).not.toHaveBeenCalled()
})
