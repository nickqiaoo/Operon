import { describe, expect, it, vi } from 'vitest'
import type { ChannelMessage } from '../../types/channel.js'

vi.mock('../ai.js', () => ({ injectIntoChat: vi.fn() }))

const { WorkspaceChatService } = await import('./workspace-chat-service.js')

const AGENT = 5

function human(id: number, channelId: number): ChannelMessage {
  return {
    id,
    channelId,
    threadRootId: null,
    senderType: 'human',
    senderId: null,
    senderName: 'you',
    content: `m${id}`,
    replyCount: 0,
    lastReplyAt: null,
    senderChatId: null,
    attachments: [],
    createdAt: 0,
  }
}

/** Two channels (#a=1, #b=2) the agent is in, each with an active session and one unread human message. */
function fakeStorage() {
  const channels = [
    { id: 1, name: 'a', projectId: 3 },
    { id: 2, name: 'b', projectId: 3 },
  ]
  const messages = [human(10, 1), human(11, 2)]
  const settled = new Map<number, Set<number>>()
  let nextId = 100
  const storage = {
    listChannels: () => channels,
    listMembers: () => [{ agentId: AGENT }],
    getUnreadChannelMessages: (_agentId: number, channelId: number) =>
      messages.filter((m) => m.channelId === channelId && !settled.get(channelId)?.has(m.id) && m.senderId !== AGENT),
    settleStream: (chatId: number, ids: number[]) => {
      settled.set(chatId, new Set([...(settled.get(chatId) ?? []), ...ids]))
    },
    findScopedChat: (_kind: string, key: string) => ({ id: Number(key), status: 'active' }),
    listChatsInScope: () => [],
    getAgent: () => ({ name: 'luna-dev' }),
    getChannelMessage: () => null,
    // Agent posts publish the channel's unread for the person's sidebar.
    getChannelUnread: () => null,
    createMessage: (input: Omit<ChannelMessage, 'id'>) => {
      const m = { ...human(nextId++, input.channelId), ...input }
      messages.push(m)
      return m
    },
  }
  return { storage, settled }
}

describe('WorkspaceChatService scoped to its session channel', () => {
  it("check_messages reads only the session's channel", async () => {
    const { storage, settled } = fakeStorage()
    const service = new WorkspaceChatService(storage as never, 3, 1)
    const lines = await service.checkMessages(AGENT)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('target=#a')
    expect(settled.get(1)).toEqual(new Set([10]))
    expect(await service.checkMessages(AGENT)).toEqual([])
    expect(settled.get(2)).toBeUndefined()
  })

  it("posting into another channel neither holds nor marks that channel's messages read", async () => {
    const { storage, settled } = fakeStorage()
    const service = new WorkspaceChatService(storage as never, 3, 1)
    const result = await service.sendMessage({ target: '#b', content: 'fyi', agentId: AGENT })
    expect(result.status).toBe('sent')
    expect(settled.get(2)).toBeUndefined()
  })

  it('posting into its own channel with unread messages is held', async () => {
    const { storage, settled } = fakeStorage()
    const service = new WorkspaceChatService(storage as never, 3, 1)
    const result = await service.sendMessage({ target: '#a', content: 'hi', agentId: AGENT })
    expect(result.status).toBe('held')
    expect(settled.get(1)).toEqual(new Set([10]))
  })
})
