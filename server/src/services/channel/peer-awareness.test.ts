import { describe, expect, it, vi } from 'vitest'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type { ChannelMessage, MessageSenderType } from '../../types/channel.js'

vi.mock('../ai.js', () => ({ injectIntoChat: vi.fn() }))

const {
  buildPeerNudge,
  describeSenders,
  getFollowUps,
  planRewake,
  selectHeldMessages,
  selectWakeMessages,
  setFollowUps,
} = await import('./peer-awareness.js')

const PEER = 2

function msg(
  id: number,
  senderType: MessageSenderType,
  senderId: number | null = null,
  senderName?: string,
): ChannelMessage {
  return {
    id,
    channelId: 10,
    threadRootId: null,
    senderType,
    senderId,
    senderName: senderName ?? (senderType === 'agent' ? `agent${senderId}` : senderType),
    content: `m${id}`,
    replyCount: 0,
    lastReplyAt: null,
    senderChatId: null,
    attachments: [],
    createdAt: 0,
  }
}

describe('wake batch', () => {
  it('delivers deferred posts in order on the next turn, without starting one', () => {
    const first = { ...msg(1, 'human'), important: true, deferUntilNextTurn: true }
    const next = msg(2, 'human')
    const last = { ...msg(3, 'agent', PEER), deferUntilNextTurn: true }
    expect(planRewake([first, last], 0)).toEqual({ kind: 'skip', reason: 'nothing-new' })
    expect(selectHeldMessages([first, last])).toEqual([])
    expect(selectHeldMessages([first, next, last])).toEqual([next])
    expect(selectWakeMessages([first, next, last], 30).shown).toEqual([first, next, last])
    expect(planRewake([first, msg(4, 'agent', PEER)], 5)).toEqual({ kind: 'skip', reason: 'follow-up-limit' })
  })

  it('reserves room for the trigger even with a backlog of deferred human posts', () => {
    const backlog = Array.from({ length: 40 }, (_, i) => ({ ...msg(i + 2, 'human'), deferUntilNextTurn: true }))
    for (const trigger of [msg(1, 'agent', PEER), msg(1, 'human')]) {
      const { shown, omitted } = selectWakeMessages([trigger, ...backlog], 30)
      expect(shown).toEqual([trigger, ...backlog.slice(-29)])
      expect(omitted).toEqual(backlog.slice(0, 11))
    }
  })

  it('retains an old human message and a mention among forty passive replies', () => {
    const unread = [
      msg(51, 'human', null),
      { ...msg(52, 'agent', PEER), important: true },
      ...Array.from({ length: 40 }, (_, i) => msg(53 + i, 'agent', PEER)),
    ]
    const { shown, omitted } = selectWakeMessages(unread, 30)
    expect(shown).toHaveLength(30)
    expect(shown.slice(0, 2).map((m) => m.id)).toEqual([51, 52])
    expect(omitted).toEqual(unread.slice(2, 14))
  })

  it('never settles actionable overflow as omitted', () => {
    const unread = Array.from({ length: 35 }, (_, i) => msg(i + 1, 'human', null))
    const { shown, omitted } = selectWakeMessages(unread, 30)
    expect(shown).toEqual(unread.slice(0, 30))
    expect(omitted).toEqual([])
  })
})

describe('selectHeldMessages', () => {
  it('holds on an unread peer reply', () => {
    expect(selectHeldMessages([msg(1, 'agent', PEER)]).map((m) => m.id)).toEqual([1])
  })

  it('holds on an unread human message and shows system notices alongside', () => {
    expect(selectHeldMessages([msg(1, 'system'), msg(2, 'human')]).map((m) => m.id)).toEqual([1, 2])
  })

  it('does not hold on system notices alone, or with nothing unread', () => {
    expect(selectHeldMessages([msg(1, 'system')])).toEqual([])
    expect(selectHeldMessages([])).toEqual([])
  })
})

describe('planRewake', () => {
  it('wakes and resets the follow-up count for a human message', () => {
    expect(planRewake([msg(1, 'agent', PEER), msg(2, 'human')], 2)).toEqual({ kind: 'wake', followUp: 0 })
  })

  it('counts agent-only wakes up to the limit, then stops', () => {
    const peerOnly = [msg(1, 'agent', PEER)]
    expect(planRewake(peerOnly, 0, 2)).toEqual({ kind: 'wake', followUp: 1 })
    expect(planRewake(peerOnly, 1, 2)).toEqual({ kind: 'wake', followUp: 2 })
    expect(planRewake(peerOnly, 2, 2)).toEqual({ kind: 'skip', reason: 'follow-up-limit' })
  })

  it('skips when nothing is unread, or only system notices', () => {
    expect(planRewake([], 0)).toEqual({ kind: 'skip', reason: 'nothing-new' })
    expect(planRewake([msg(1, 'system')], 0)).toEqual({ kind: 'skip', reason: 'nothing-new' })
  })
})

describe('follow-up count in binding metadata', () => {
  function fakeStorage(metadata: Record<string, unknown> | null) {
    let binding = { id: 7, metadata } as ScopedChat
    const updateScopedChat = vi.fn((_id: number, updates: { metadata?: Record<string, unknown> | null }) => {
      binding = { ...binding, metadata: updates.metadata ?? null }
    })
    return { getScopedChat: () => binding, updateScopedChat, current: () => binding }
  }

  it('persists the count next to other metadata and clears it at zero', () => {
    const storage = fakeStorage({ other: 'x' })
    setFollowUps(storage, 7, 2)
    expect(getFollowUps(storage, 7)).toBe(2)
    expect(storage.current().metadata).toEqual({ other: 'x', peerFollowUps: 2 })
    setFollowUps(storage, 7, 0)
    expect(storage.current().metadata).toEqual({ other: 'x' })
  })

  it('skips the write when the count is unchanged', () => {
    const storage = fakeStorage(null)
    setFollowUps(storage, 7, 0)
    expect(storage.updateScopedChat).not.toHaveBeenCalled()
  })
})

describe('nudge text', () => {
  it('names distinct senders, skipping system notices', () => {
    const unread = [msg(1, 'human', null, 'Alice'), msg(2, 'agent', PEER), msg(3, 'agent', PEER), msg(4, 'system')]
    expect(describeSenders(unread)).toBe(' from Alice, agent2')
    expect(describeSenders([msg(1, 'system')])).toBe('')
  })

  it('collapses long sender lists', () => {
    const unread = ['a', 'b', 'c', 'd', 'e'].map((n, i) => msg(i + 1, 'human', null, n))
    expect(describeSenders(unread)).toBe(' from a, b and 3 others')
  })

  it('carries a count, never message content', () => {
    const text = buildPeerNudge(2, '#general', ' from agent2')
    expect(text).toContain('2 new message(s) in #general from agent2')
    expect(text).toContain('check_messages')
  })
})
