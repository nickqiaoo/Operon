import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStreamPart } from '@operon/agent-runtime'

const workerMeta = vi.hoisted(() => vi.fn())
const chatActor = vi.hoisted(() => vi.fn())
const inbox = vi.hoisted(() => ({ notify: vi.fn(), settle: vi.fn((): number[] => []) }))
vi.mock('./state.js', () => ({
  getChatHistoryService: () => ({
    getChatMeta: () => ({ title: 'Child chat', workspaceId: 42, metadata: workerMeta(), botId: chatActor() }),
  }),
  getChatStorage: () => ({
    coordinators: {
      owner: (id: number) => (id === 88 ? { kind: 'bot', botId: 18 } : undefined),
      storage: { get: () => undefined, getAgent: (id: number) => ({ id, name: 'Astra', avatarId: 'fox:hearts' }) },
    },
  }),
  getNotificationStorage: () => ({ notificationSettleNeedsInput: inbox.settle, notificationGet: () => undefined }),
}))
vi.mock('../notification-service.js', () => ({ notify: inbox.notify, emitCounts: vi.fn() }))
vi.mock('../channel-bus.js', () => ({ emitInboxEvent: vi.fn() }))

const registry = await import('./chat-pending-input.js')
await import('./approval-inbox.js')

const request = (approvalId: string, toolName: string, input?: unknown) =>
  ({
    type: 'tool-approval-request',
    approvalId,
    toolCall: { toolCallId: `call-${approvalId}`, toolName, input },
  }) as unknown as RuntimeStreamPart

describe('chat pending input', () => {
  let changes: Array<{ reason: string; chatId: number; pending: number; first?: boolean }>

  beforeEach(() => {
    registry.clearPendingApprovals(7)
    registry.clearPendingApprovals(8)
    inbox.notify.mockClear()
    chatActor.mockReset()
    inbox.settle.mockClear()
    changes = []
    return registry.subscribePendingInput((change) => {
      changes.push({
        reason: change.reason,
        chatId: change.chatId,
        pending: change.pending.length,
        ...(change.reason === 'requested' ? { first: change.first } : {}),
      })
    })
  })

  it('identifies a Bot asking in its activity chat without redirecting to its home', () => {
    chatActor.mockReturnValue(17)
    registry.observePendingInputPart(7, request('question', 'AskUserQuestion'), { userFacing: true })
    expect(inbox.notify).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'chat_needs_input',
        sourceKey: 'chat:7',
        agentId: 17,
        title: 'Astra',
        body: 'Question for you',
        icon: 'ic_bot_15',
        push: true,
      }),
    )
  })

  it('keeps approval rows for private workers but suppresses their push during quiet hours', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 23, 30))
      workerMeta.mockReturnValue({ externalAgent: { worker: 'private', parentChatId: 88 } })
      registry.observePendingInputPart(7, request('night', 'Bash'), { userFacing: true })
      expect(inbox.notify).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ chatId: 7, agentId: 18, push: false }),
      )
      registry.clearPendingApprovals(7)
      expect(inbox.settle).toHaveBeenLastCalledWith('chat:7', { markRead: true })
      vi.setSystemTime(new Date(2026, 11, 2, 8))
      registry.observePendingInputPart(7, request('day', 'Bash'), { userFacing: true })
      expect(inbox.notify).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ chatId: 7, push: true }),
      )
    } finally {
      workerMeta.mockReset()
      vi.useRealTimers()
    }
  })

  it("reports each chat's whole pending list as requests come and go", () => {
    registry.observePendingInputPart(7, request('a1', 'Bash', { command: 'rm -rf   build\n && ls' }), {
      userFacing: true,
    })
    registry.observePendingInputPart(7, request('a2', 'Edit', { file_path: '/w/x.ts', old_string: 'a' }), {
      userFacing: true,
    })

    expect(registry.listPendingApprovals(7).map((p) => p.inputPreview)).toEqual(['rm -rf build && ls', '/w/x.ts'])
    expect(registry.listChatsAwaitingInput()).toEqual([
      { chatId: 7, pending: registry.listPendingApprovals(7).map(registry.summarizePendingInput) },
    ])

    registry.resolvePendingApproval(7, 'a1')
    registry.resolvePendingApproval(7, 'unknown')
    registry.observePendingInputPart(7, { type: 'finish' } as RuntimeStreamPart, { userFacing: true })
    registry.observePendingInputPart(7, { type: 'finish' } as RuntimeStreamPart, { userFacing: true })

    expect(changes.filter((c) => c.chatId === 7)).toEqual([
      { reason: 'requested', chatId: 7, pending: 1, first: true },
      { reason: 'requested', chatId: 7, pending: 2, first: false },
      { reason: 'resolved', chatId: 7, pending: 1 },
      { reason: 'cleared', chatId: 7, pending: 0 },
    ])
    expect(registry.listChatsAwaitingInput()).toEqual([])
  })

  it('previews the command from JSON-text input and hides an empty placeholder', () => {
    registry.observePendingInputPart(7, request('a1', 'Bash', JSON.stringify({ command: 'git push', timeout: 5 })), {
      userFacing: true,
    })
    registry.observePendingInputPart(7, request('a2', 'Bash', {}), { userFacing: true })

    expect(registry.listPendingApprovals(7).map((p) => p.inputPreview)).toEqual(['git push', undefined])
  })

  it('keeps the full tool input off the stream summary', () => {
    registry.observePendingInputPart(8, request('q1', 'AskUserQuestion'), {
      userFacing: true,
      origin: 'agent-3',
      toolInput: { questions: [{ question: 'Which?' }] },
    })
    const [summary] = registry.listChatsAwaitingInput()[0].pending
    expect(summary).not.toHaveProperty('toolInput')
    expect(summary).toMatchObject({ approvalId: 'q1', origin: 'agent-3', userFacing: true })
  })

  it("keeps a conversation's own request input too, for surfaces that answer it away from the chat", () => {
    const questions = [{ question: 'Throw or Infinity?', options: [{ label: 'Throw' }, { label: 'Infinity' }] }]
    registry.observePendingInputPart(9, request('q2', 'AskUserQuestion', { questions }), { userFacing: true })
    expect(registry.listPendingApprovals(9)[0]).toMatchObject({ approvalId: 'q2', toolInput: { questions } })
    // Claude sends the input as its JSON text.
    registry.observePendingInputPart(10, request('q3', 'AskUserQuestion', JSON.stringify({ questions })), {
      userFacing: true,
    })
    expect(registry.listPendingApprovals(10)[0]).toMatchObject({ approvalId: 'q3', toolInput: { questions } })
  })

  it('lets the inbox announce user-facing requests and retire them once answered', () => {
    registry.observePendingInputPart(8, request('b1', 'Bash'), { userFacing: false })
    expect(inbox.notify).not.toHaveBeenCalled()

    registry.observePendingInputPart(7, request('a1', 'Bash'), { userFacing: true })
    registry.observePendingInputPart(7, request('a2', 'ExitPlanMode'), { userFacing: true })
    expect(inbox.notify.mock.calls.map(([, n]) => [n.push, n.body])).toEqual([
      [true, 'Waiting for approval · Bash'],
      [false, 'The agent proposed a plan for review'],
    ])
    expect(inbox.notify.mock.calls[0][1].workspaceId).toBe(42)

    registry.resolvePendingApproval(7, 'a1')
    expect(inbox.settle).not.toHaveBeenCalled()
    // Answering the last one settles the row and reads it.
    registry.resolvePendingApproval(7, 'a2')
    expect(inbox.settle).toHaveBeenCalledWith('chat:7', { markRead: true })

    // A turn that simply ends stops it asking too, but leaves it unread for chat_complete to replace.
    registry.observePendingInputPart(7, request('a3', 'Bash'), { userFacing: true })
    registry.clearPendingApprovals(7)
    expect(inbox.settle).toHaveBeenLastCalledWith('chat:7', { markRead: false })
  })

  it('preserves agent approval options on both pending approvals and stream summaries', () => {
    const options = [
      { id: 'allow-once', tone: 'allow' as const, scope: 'once' as const },
      {
        id: 'dont-ask-again',
        tone: 'allow' as const,
        scope: 'project' as const,
        rule: 'Bash(npm test *)',
        savedTo: '.claude/settings.local.json',
      },
      { id: 'reject', tone: 'reject' as const },
    ]
    const part = {
      type: 'tool-approval-request',
      approvalId: 'a-opts',
      toolCall: { toolCallId: 'call-a-opts', toolName: 'Bash', input: { command: 'npm test' } },
      options,
    } as unknown as RuntimeStreamPart
    registry.observePendingInputPart(7, part, { userFacing: true })
    expect(registry.listPendingApprovals(7)[0]?.options).toEqual(options)
    expect(registry.listChatsAwaitingInput().find((c) => c.chatId === 7)?.pending[0]?.options).toEqual(options)
  })
})
