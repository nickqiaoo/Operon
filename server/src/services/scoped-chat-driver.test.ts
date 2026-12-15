import { describe, expect, it, vi } from 'vitest'

const callbacks: Array<(chatId: number) => void> = []
vi.mock('./ai.js', () => ({ registerAgentFinishCallback: (cb: (chatId: number) => void) => callbacks.push(cb) }))
vi.mock('./message-router.js', () => ({ deliverToChat: vi.fn() }))
vi.mock('./channel/debounce-manager.js', () => ({ cancelDebounce: vi.fn() }))

const { initChatFinishDispatch } = await import('./scoped-chat-driver.js')

type DriverStorage = Parameters<typeof initChatFinishDispatch>[0]

/** A store whose lookup throws like a closed better-sqlite3 connection once it is closed. */
function store() {
  const state = { open: true }
  const getScopedChat = vi.fn(() => {
    if (!state.open) throw new TypeError('The database connection is not open')
    return null
  })
  return { state, getScopedChat, storage: { getScopedChat } as unknown as DriverStorage }
}

describe('initChatFinishDispatch', () => {
  it('keeps one finish callback and points it at the storage of the latest init', () => {
    const first = store()
    const second = store()
    initChatFinishDispatch(first.storage)
    first.state.open = false
    initChatFinishDispatch(second.storage)
    initChatFinishDispatch(second.storage)

    expect(callbacks).toHaveLength(1)
    expect(() => callbacks[0](7)).not.toThrow()
    expect(first.getScopedChat).not.toHaveBeenCalled()
    expect(second.getScopedChat).toHaveBeenCalledWith(7)
  })
})
