import { isBotAvatarId } from '../../../shared/bot-avatars.js'
import { Hono, type Handler } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ScopedChatStorageAdapter, ChannelStorageAdapter, ProjectStorageAdapter } from '../storage/interface.js'
import {
  emitInboxEvent,
  onChannelEvent,
  onProjectEvent,
  publishChannelMessage,
  publishChannelUnread,
  workingAgentIds,
} from '../services/channel-bus.js'
import { routeMessageToAgents } from '../services/channel/agent-orchestrator.js'
import {
  channelSessionsWaiting,
  ensureThreadForHumanReply,
  removeThreadMember,
  resolveThreadRoot,
  threadView,
} from '../services/channel/threads.js'
import { listChannelUnreadWithAttention } from '../services/channel/channel-attention.js'
import { sanitizeChannelAttachments } from '../services/channel/channel-attachments.js'
import { resetScopedChat } from '../services/channel/scoped-chat-reset.js'
import { handleChannelSlashCommand } from '../services/channel/channel-commands.js'
import { abortChat } from '../services/ai.js'
import type { CreateAgentInput, CreateChannelInput, CreateMessageInput, UpdateAgentInput } from '../types/channel.js'

type ChannelStorage = ChannelStorageAdapter & Pick<ProjectStorageAdapter, 'getProject'> & ScopedChatStorageAdapter

export function agentRoutes(storage: ChannelStorage) {
  const router = new Hono()

  // Hidden agents (e.g. the implicit `Workspace Assistant` a workspace chat
  // acts as) are excluded from this list — it feeds every
  // user-facing agent picker (channel members, dispatch assignee, @mention).
  // Server-side callers that need them resolve by id via getAgent().
  router.get('/', (c) => c.json({ agents: storage.listAgents().filter((a) => !a.hidden) }))

  router.post('/', async (c) => {
    const input = await c.req.json<CreateAgentInput>()
    if (
      [input.workerModel, input.backgroundModel].some(
        (m) => m !== undefined && (typeof m !== 'string' || m.length > 256 || m !== m.trim()),
      )
    )
      return c.json({ error: 'Invalid worker model' }, 400)
    if (input.canDelegate !== undefined && typeof input.canDelegate !== 'boolean')
      return c.json({ error: 'Invalid delegation setting' }, 400)
    if (input.avatarId !== undefined && !isBotAvatarId(input.avatarId)) return c.json({ error: 'Invalid avatar' }, 400)
    const agent = storage.createAgent(input)
    return c.json({ agent })
  })

  router.get('/:id', (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const agent = storage.getAgent(id)
    if (!agent) return c.json({ error: 'Not found' }, 404)
    return c.json({ agent })
  })

  router.put('/:id', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const raw = (await c.req.json<Record<string, unknown>>()) ?? {}
    // A provider change is safe for existing chats: each hands its session over
    // to the new provider on its next turn instead of resuming it there.
    if ('provider' in raw && (typeof raw.provider !== 'string' || !raw.provider.trim() || raw.provider.length > 64)) {
      return c.json({ error: 'Invalid provider' }, 400)
    }
    if (
      [raw.workerModel, raw.backgroundModel].some(
        (m) => m !== undefined && (typeof m !== 'string' || m.length > 256 || m !== m.trim()),
      )
    )
      return c.json({ error: 'Invalid worker model' }, 400)
    if ('canDelegate' in raw && typeof raw.canDelegate !== 'boolean')
      return c.json({ error: 'Invalid delegation setting' }, 400)
    if ('avatarId' in raw && !isBotAvatarId(raw.avatarId)) return c.json({ error: 'Invalid avatar' }, 400)
    storage.updateAgent(id, raw as UpdateAgentInput)
    return c.json({ agent: storage.getAgent(id) })
  })

  router.delete('/:id', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const chats = storage.listScopedChats({ agentId: id })
    storage.deleteAgent(id)
    await Promise.all(chats.map((chat) => resetScopedChat(storage, chat, false)))
    return c.json({ success: true })
  })

  // Stop all active channel and thread sessions of the agent in a project (every project without ?projectId=)
  router.post('/:id/stop', async (c) => {
    const agentId = parseInt(c.req.param('id'), 10)
    const projectId = parseInt(c.req.query('projectId') ?? '0', 10)
    const bindings = (['app', 'thread'] as const).flatMap((scopeKind) =>
      storage.listScopedChats({
        scopeKind,
        agentId,
        projectId: projectId > 0 ? projectId : undefined,
        status: 'active',
      }),
    )
    let stoppedAny = false
    for (const b of bindings) {
      if (b.firstStartedAt == null) continue
      if (abortChat(b.id)) {
        storage.updateScopedChat(b.id, { status: 'idle' })
        stoppedAny = true
      }
    }
    return c.json({ success: stoppedAny })
  })

  // Reset all of the agent's app bindings in a project, or every project without ?projectId=
  // (mark offline, clear chats, dispose runtime)
  router.post('/:id/reset', async (c) => {
    const agentId = parseInt(c.req.param('id'), 10)
    const projectId = parseInt(c.req.query('projectId') ?? '0', 10)
    const bindings = (['app', 'thread'] as const).flatMap((scopeKind) =>
      storage.listScopedChats({ scopeKind, agentId, projectId: projectId > 0 ? projectId : undefined }),
    )
    for (const b of bindings) {
      await resetScopedChat(storage, b)
    }
    return c.json({ success: true })
  })

  // List all bindings (across scope kinds) for an agent
  router.get('/:id/sessions', (c) => {
    const agentId = parseInt(c.req.param('id'), 10)
    return c.json({ sessions: storage.listScopedChats({ agentId }) })
  })

  return router
}

// The old Chat id is never re-used, so stale reset requests fail closed.
export function scopedChatRoutes(storage: ChannelStorage) {
  const router = new Hono()

  router.post('/:id/reset', async (c) => {
    const executionChatId = parseInt(c.req.param('id'), 10)
    if (!Number.isFinite(executionChatId)) return c.json({ error: 'Invalid chat id' }, 400)
    const binding = storage.getScopedChat(executionChatId)
    if (!binding) return c.json({ error: 'Chat not found' }, 404)
    await resetScopedChat(storage, binding)
    const next = storage.findScopedChat(
      binding.scopeKind,
      binding.scopeKey,
      binding.agentId,
      binding.imProviderInstanceId,
    )
    if (!next || next.metadata?.waitingForStop)
      return c.json({ error: 'The previous execution has not stopped. Retry reset.' }, 409)
    return c.json({ success: true, chatId: next.id })
  })

  return router
}

export function channelRoutes(storage: ChannelStorage) {
  const router = new Hono()

  // ---- Agent sessions (before /:id/* to avoid wildcard conflict) ----

  // No projectId → every project's (the global board and Channels view).
  router.get('/agents/sessions', (c) => {
    const projectId = parseInt(c.req.query('projectId') ?? '0', 10)
    return c.json({
      sessions: storage.listScopedChats({ scopeKind: 'app', projectId: projectId > 0 ? projectId : undefined }),
    })
  })

  // ---- Channels CRUD ----

  router.get('/', (c) => {
    const projectId = parseInt(c.req.query('projectId') ?? '0', 10)
    const project = projectId > 0 ? projectId : undefined
    return c.json({ channels: storage.listChannels(project), archivedChannels: storage.listChannels(project, true) })
  })

  // Older clients still send DELETE. Keep their channels recoverable too.
  const setArchived =
    (archived: boolean): Handler =>
    (c) => {
      const id = Number(c.req.param('id'))
      if (!storage.setChannelArchived(id, archived)) return c.json({ error: 'Channel not found' }, 404)
      if (archived) {
        emitInboxEvent({ type: 'channel_unread', unread: { channelId: id, unread: 0, threads: {}, attention: 0 } })
      } else {
        publishChannelUnread(storage, id)
      }
      return c.json({ success: true })
    }
  router.delete('/:id', setArchived(true))
  router.post('/:id/archive', setArchived(true))
  router.post('/:id/restore', setArchived(false))

  // A stale client must restore the channel before posting or changing members.
  router.use('/:id/*', async (c, next) => {
    if (c.req.method !== 'GET' && !storage.getChannel(Number(c.req.param('id')))) {
      return c.json({ error: 'Channel is archived or unavailable.' }, 409)
    }
    await next()
  })

  // ---- The person's unread ----

  /** Every channel with unread (main timeline or threads); the sidebar's snapshot. */
  router.get('/unread', (c) => c.json({ channels: listChannelUnreadWithAttention(storage) }))

  /** Read up to `upTo` (default: the latest message). Never moves backwards. */
  router.post('/:id/read', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const upTo = await readUpTo(c.req.raw)
    storage.markChannelRead(channelId, upTo)
    publishChannelUnread(storage, channelId)
    return c.json({ success: true })
  })

  router.post('/:id/threads/:rootId/read', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const rootId = parseInt(c.req.param('rootId'), 10)
    const resolved = resolveThreadRoot(storage, channelId, rootId)
    if ('error' in resolved) return c.json({ error: resolved.error }, 404)
    storage.markThreadRead(rootId, await readUpTo(c.req.raw))
    publishChannelUnread(storage, channelId)
    return c.json({ success: true })
  })

  router.post('/', async (c) => {
    const input = await c.req.json<CreateChannelInput>()
    // Channel names must be unique within a project (see migration 0032):
    // agent routing resolves #name to a single channel, so a duplicate name
    // would shadow the newer channel. Reject early with a clear 409 instead of
    // letting the UNIQUE index throw a raw SQLite error.
    const duplicate = storage.listChannels(input.projectId ?? null).some((ch) => ch.name === input.name)
    if (duplicate) {
      return c.json({ error: `A channel named "${input.name}" already exists.` }, 409)
    }
    if (storage.listChannels(input.projectId ?? null, true).some((ch) => ch.name === input.name)) {
      return c.json({ error: `#${input.name} is archived. Restore it from Archived channels.` }, 409)
    }
    const channel = storage.createChannel(input)
    return c.json({ channel })
  })

  // ---- Members ----

  router.get('/:id/members', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    return c.json({ members: storage.listMembers(channelId) })
  })

  router.post('/:id/members', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const { agentId } = await c.req.json<{ agentId: number }>()
    const member = storage.addMember(channelId, agentId)
    // Emit system join message
    const joinMsg = storage.createMessage({
      channelId,
      senderType: 'system',
      senderName: 'system',
      content: `${storage.getAgent(agentId)?.name ?? 'Agent'} joined the channel`,
    })
    publishChannelMessage(storage, joinMsg)
    return c.json({ member })
  })

  router.delete('/:id/members/:agentId', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const agentId = parseInt(c.req.param('agentId'), 10)
    const sessions = storage
      .listScopedChats({ agentId })
      .filter((b) =>
        b.scopeKind === 'app'
          ? b.scopeKey === String(channelId)
          : b.scopeKind === 'thread' && storage.getThread(Number(b.scopeKey))?.channelId === channelId,
      )
    storage.removeMember(channelId, agentId)
    await Promise.all(sessions.map((b) => resetScopedChat(storage, b, false)))
    return c.json({ success: true })
  })

  // ---- Messages ----

  router.get('/:id/messages', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const beforeStr = c.req.query('before')
    const limitStr = c.req.query('limit')
    const before = beforeStr ? parseInt(beforeStr, 10) : undefined
    const limit = limitStr ? parseInt(limitStr, 10) : undefined
    const result = storage.listMessages(channelId, { before, limit })
    return c.json(result)
  })

  router.post('/:id/messages', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const body = await c.req.json<Omit<CreateMessageInput, 'channelId'>>()
    // Only images already in this node's attachment store (POST /api/attachments first).
    const attachments = sanitizeChannelAttachments(body.attachments)
    if (!body.content?.trim() && attachments.length === 0)
      return c.json({ error: 'A message needs text or an image' }, 400)
    // Thread replies go through /replies, which checks the root.
    const message = storage.createMessage({
      ...body,
      content: body.content ?? '',
      channelId,
      threadRootId: null,
      senderChatId: null,
      attachments,
    })
    console.log(
      `[Channel] Message created: id=${message.id} channel=${channelId} sender=${message.senderName} type=${message.senderType}`,
    )
    publishChannelMessage(storage, message)
    // Writing in the channel means you have seen it up to here.
    if (message.senderType === 'human') {
      storage.markChannelRead(channelId, message.id)
      publishChannelUnread(storage, channelId)
    }
    // Intercept human slash commands (/reset) before routing — parity with IM.
    // When handled, the command is NOT forwarded to the model.
    const handled = await handleChannelSlashCommand(storage, channelId, message, (m) =>
      publishChannelMessage(storage, m),
    )
    if (!handled) {
      // Route to agents asynchronously — do not block the HTTP response
      routeMessageToAgents(channelId, message).catch((err) => {
        console.error('[Channel] routeMessageToAgents error:', err)
      })
    }
    return c.json({ message })
  })

  // ---- Thread replies ----

  router.get('/:id/messages/:mid/replies', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const mid = parseInt(c.req.param('mid'), 10)
    const resolved = resolveThreadRoot(storage, channelId, mid)
    if ('error' in resolved) return c.json({ error: resolved.error }, 404)
    return c.json({ replies: storage.listThreadReplies(mid) })
  })

  router.post('/:id/messages/:mid/replies', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const threadRootId = parseInt(c.req.param('mid'), 10)
    // The root must be a top-level message of this channel: a reply under
    // anything else would be stored where no thread shows it.
    const resolved = resolveThreadRoot(storage, channelId, threadRootId)
    if ('error' in resolved) return c.json({ error: resolved.error }, 400)
    const body = await c.req.json<Omit<CreateMessageInput, 'channelId' | 'threadRootId'>>()
    const attachments = sanitizeChannelAttachments(body.attachments)
    if (!body.content?.trim() && attachments.length === 0)
      return c.json({ error: 'A reply needs text or an image' }, 400)
    ensureThreadForHumanReply(storage, resolved.root)
    const message = storage.createMessage({
      channelId,
      threadRootId,
      senderType: body.senderType,
      senderId: body.senderId ?? null,
      senderName: body.senderName,
      content: body.content ?? '',
      attachments,
    })
    const posted = publishChannelMessage(storage, message)
    if (message.senderType === 'human') {
      storage.markThreadRead(threadRootId, message.id)
      publishChannelUnread(storage, channelId)
    }
    // Same slash commands as the main channel; in a thread they act on the thread's sessions.
    const handled = await handleChannelSlashCommand(storage, channelId, message, (m) =>
      publishChannelMessage(storage, m),
    )
    if (!handled) {
      routeMessageToAgents(channelId, message).catch((err) => {
        console.error('[Channel] routeMessageToAgents error:', err)
      })
    }
    return c.json(posted)
  })

  // ---- Threads ----

  router.get('/:id/threads', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const threads = storage.listThreads(channelId).map((t) => threadView(storage, t))
    return c.json({ threads })
  })

  // Take an agent out of a thread: its thread session stops, and it no longer hears the thread.
  router.delete('/:id/threads/:rootId/members/:agentId', async (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    const rootId = parseInt(c.req.param('rootId'), 10)
    const agentId = parseInt(c.req.param('agentId'), 10)
    const thread = storage.getThread(rootId)
    if (!thread || thread.channelId !== channelId) return c.json({ error: 'No such thread in this channel' }, 404)
    const removed = await removeThreadMember(storage, rootId, agentId, (b) => resetScopedChat(storage, b, false))
    if (!removed) return c.json({ error: 'That agent is not in this thread' }, 404)
    return c.json({ success: true })
  })

  // Channel sessions waiting on a person (thread sessions' come with their thread).
  router.get('/:id/waiting', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    return c.json({ waiting: channelSessionsWaiting(storage, channelId) })
  })

  // Members whose channel session is running a turn (thread sessions' come with their thread).
  router.get('/:id/working', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    return c.json({ agentIds: workingAgentIds(storage.listChatsInScope('app', String(channelId))) })
  })

  // ---- SSE stream ----

  router.get('/:id/stream', (c) => {
    const channelId = parseInt(c.req.param('id'), 10)
    return streamSSE(c, async (stream) => {
      let closed = false
      stream.onAbort(() => {
        closed = true
      })

      const unsubChannel = onChannelEvent(channelId, (event) => {
        if (closed) return
        stream.writeSSE({ data: JSON.stringify(event) }).catch(() => {})
      })

      // Also forward agent_status events from the channel's project
      const channel = storage.getChannel(channelId)
      const unsubProject =
        channel?.projectId != null
          ? onProjectEvent(channel.projectId, (event) => {
              if (closed) return
              stream.writeSSE({ data: JSON.stringify(event) }).catch(() => {})
            })
          : undefined

      while (!closed) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1000))
      }

      unsubChannel()
      unsubProject?.()
    })
  })

  return router
}

/** `{ upTo?: number }` from a read request; a missing or malformed body reads everything. */
async function readUpTo(request: Request): Promise<number | undefined> {
  const body = (await request.json().catch(() => null)) as { upTo?: unknown } | null
  const upTo = body?.upTo
  return typeof upTo === 'number' && Number.isSafeInteger(upTo) && upTo > 0 ? upTo : undefined
}
