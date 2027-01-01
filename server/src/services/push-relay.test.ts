import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../gateway/saas/config.js', () => ({
  getSaasConfig: () => ({ nodeToken: 'node-token' }),
}))

import { relayPush, relayPushNow, type PushMessage } from './push-relay.js'
import { isUserAtDesktop, setDesktopPresenceProbe } from './desktop-presence.js'

let sourceSeq = 0
function message(): PushMessage {
  sourceSeq += 1
  return { severity: 'action', sourceKey: `chat:${sourceSeq}`, title: 'Chat', body: 'Waiting for approval' }
}

function reply(): PushMessage {
  const chatId = ++sourceSeq
  return {
    severity: 'info',
    kind: 'chat_complete',
    sourceKey: `chat:${chatId}`,
    chatId,
    workspaceId: 7,
    title: 'Private chat',
    body: 'Private reply',
  }
}

const pushCases = [
  { kind: 'request', create: message },
  { kind: 'reply', create: reply },
]

describe('relayPush desktop presence', () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
  let present = false

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockClear()
    present = false
    setDesktopPresenceProbe(() => present)
  })

  afterEach(() => {
    setDesktopPresenceProbe(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('sends an unread reply with its deep link and keeps chat text out of the push', () => {
    const chat = reply()
    relayPush(chat)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ ...chat, title: 'Operon', body: 'Your agent replied.' }),
      }),
    )
  })

  it('sends what a phone can answer at once, also while the user is at the desktop', () => {
    present = true
    const request = message()
    relayPushNow(request)
    expect(fetchMock).toHaveBeenCalledOnce()
    // The next one within a minute does not ring again.
    relayPushNow(request)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('keeps task completion in the inbox and still delivers proactive bot messages', () => {
    relayPush({ ...message(), severity: 'info', kind: 'task_done' })
    expect(fetchMock).not.toHaveBeenCalled()
    relayPush({ ...message(), severity: 'info', kind: 'bot_message', chatId: 42 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: expect.stringContaining('"chatId":42') }),
    )
  })

  it('throttles repeated replies without suppressing an approval for the same chat', () => {
    const chat = reply()
    relayPush(chat)
    relayPush(chat)
    expect(fetchMock).toHaveBeenCalledOnce()
    relayPush({ ...chat, severity: 'action', kind: 'chat_needs_input' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('pushes immediately when nobody is at the desktop', () => {
    relayPush(message())
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('pushes immediately on a headless node with no presence probe', () => {
    present = true
    setDesktopPresenceProbe(null)
    relayPush(message())
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each(pushCases)('holds a $kind while the user is at the desktop and sends once they step away', ({ create }) => {
    present = true
    relayPush(create(), () => true)
    vi.advanceTimersByTime(90_000)
    expect(fetchMock).not.toHaveBeenCalled()

    present = false
    vi.advanceTimersByTime(30_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each(pushCases)('drops a held $kind once handled on the desktop', ({ create }) => {
    present = true
    let pending = true
    relayPush(create(), () => pending)
    pending = false
    present = false
    vi.advanceTimersByTime(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('gives up on a push held longer than the APNs expiration', () => {
    present = true
    relayPush(message(), () => true)
    vi.advanceTimersByTime(61 * 60_000)
    present = false
    vi.advanceTimersByTime(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps only one held push per source', () => {
    present = true
    const msg = message()
    relayPush(msg, () => true)
    relayPush(msg, () => true)
    present = false
    vi.advanceTimersByTime(30_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('isUserAtDesktop', () => {
  it('counts the user as present while they use another app', () => {
    // No focus input at all: switching to a terminal is not leaving the computer.
    expect(isUserAtDesktop({ windowOpen: true, idleState: 'active' })).toBe(true)
  })

  it('counts idle, locked, unknown, or a closed window as away', () => {
    expect(isUserAtDesktop({ windowOpen: true, idleState: 'idle' })).toBe(false)
    expect(isUserAtDesktop({ windowOpen: true, idleState: 'locked' })).toBe(false)
    expect(isUserAtDesktop({ windowOpen: true, idleState: 'unknown' })).toBe(false)
    expect(isUserAtDesktop({ windowOpen: false, idleState: 'active' })).toBe(false)
  })
})
