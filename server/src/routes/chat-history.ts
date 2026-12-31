import crypto from 'node:crypto'
import { isChatTurnBusy } from '../services/ai/chat-turn-lifecycle.js'
import { listPendingApprovals } from '../services/ai/chat-pending-input.js'
import { Hono } from 'hono'
import { ChatHistoryService } from '../services/chat-history.js'
import type { ChatStorageAdapter, ProjectStorageAdapter } from '../storage/interface.js'
import type { ChatType, StoredChatMessage } from '../types/chat.js'
import type { SshEnvironmentRef } from '../../../shared/ssh-environment.js'
import { getOperonHarness, loadedOperonSession } from '../services/operon-runtime/index.js'
import { linkMessageImages } from '../services/chat-images.js'
import { getSshEnvironment } from '../services/ssh-environments.js'
import { forgetComputerUseChatApprovals } from '../services/computer-use-config.js'

async function sshEnvironmentForHistory(ref: SshEnvironmentRef | undefined, sessionId: string | undefined) {
  if (!ref) return undefined
  if (sessionId) {
    const cwd =
      loadedOperonSession(sessionId)?.workDir ??
      (
        await getOperonHarness()
          .then((harness) => harness.sessions.summary(sessionId))
          .catch(() => undefined)
      )?.workDir
    if (cwd) return { ...ref, cwd }
  }
  if (ref.cwd) return ref
  try {
    return { ...ref, cwd: getSshEnvironment(ref.id).cwd }
  } catch {
    return ref
  }
}

/** Identifies a message's content, so a client can say which ones it already has. */
function messageDigest(message: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(message)).digest('base64url').slice(0, 16)
}

export function chatHistoryRoutes(storage: ChatStorageAdapter & Partial<Pick<ProjectStorageAdapter, 'getWorkspace'>>) {
  const router = new Hono()
  const service = new ChatHistoryService(storage)

  const workspaceMeta = (workspaceId: number | undefined) => ({
    workspaceId: workspaceId ?? null,
    ...(workspaceId != null && storage.getWorkspace && !storage.getWorkspace(workspaceId)
      ? { workspaceRemoved: true as const }
      : {}),
  })

  // A mounted conversation can finish after the user switches Bots or machines.
  // Bind its sender to the chat, independently of the currently selected page.
  const chatBot = (chatId: number, actorId?: number) => {
    const store = storage.coordinators
    if (!store) return
    const owner = actorId == null ? store.owner(chatId) : undefined
    const id = actorId ?? (owner?.kind === 'bot' ? owner.botId : undefined)
    if (id == null) return
    const bot = store.storage.getAgent(id)
    return { id, name: bot?.name || 'Bot', avatarId: bot?.avatarId }
  }

  const parentChatMeta = (meta: ReturnType<ChatStorageAdapter['getChatMeta']>) => {
    const ext = meta?.metadata?.externalAgent
    const parentId =
      ext && !ext.remoteParent && !ext.assistantActivityId && ext.parentChatId > 0
        ? ext.parentChatId
        : (meta?.metadata?.workflowAgent?.parentChatId ?? null)
    if (parentId == null || parentId <= 0) return {}
    const parent = storage.getChatMeta(parentId)
    if (!parent) return {}
    return {
      parentChat: {
        chatId: parentId,
        ...(ext?.worker && { botWorker: true }),
        title: parent.title,
        workspaceId: parent.workspaceId ?? null,
        providerId: parent.providerId ?? null,
      },
    }
  }

  // GET /api/chat-history/search?q= - full-text search over this machine's chats.
  // Registered before '/:chatId' so 'search' isn't read as a chat id.
  router.get('/search', async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '', 10)
    return c.json(
      await storage.searchChats(c.req.query('q') ?? '', Number.isNaN(limit) ? undefined : limit, c.req.raw.signal),
    )
  })

  // GET /api/chat-history - list chats
  router.get('/', (c) => {
    const workspaceIdStr = c.req.query('workspaceId')
    const workspaceId = workspaceIdStr ? parseInt(workspaceIdStr, 10) : undefined
    const tp = c.req.query('tp')
    const withRemoteAgents = c.req.query('remoteAgents') === '1'
    const preview = c.req.query('preview') === '1'
    const limitStr = c.req.query('limit')
    const offsetStr = c.req.query('offset')
    const limit = limitStr ? parseInt(limitStr, 10) : undefined
    const offset = offsetStr ? parseInt(offsetStr, 10) : undefined
    // An empty cursor requests the first page. Existing callers still get an array.
    const cursor = c.req.query('cursor')
    if (cursor !== undefined) {
      const pageSize = limitStr === undefined ? 30 : Number(limitStr)
      if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
        return c.json({ error: 'limit must be an integer between 1 and 100' }, 400)
      }
      const match = /^(-?\d+):(\d+)$/.exec(cursor)
      const updatedAt = Number(match?.[1])
      const id = Number(match?.[2])
      if (cursor !== '' && (!Number.isSafeInteger(updatedAt) || !Number.isSafeInteger(id) || id < 1)) {
        return c.json({ error: 'Invalid chat history cursor' }, 400)
      }
      const rows = service.listChats(workspaceId, tp, {
        excludeCoordinators: true,
        withRemoteAgents,
        preview,
        limit: pageSize + 1,
        before: match ? { updatedAt, id } : undefined,
      })
      const items = rows.slice(0, pageSize).map(({ sessionId: _sessionId, ...entry }) => entry)
      const last = items.at(-1)
      return c.json({
        items,
        nextCursor: last && rows.length > pageSize ? `${last.updatedAt}:${last.id}` : null,
      })
    }
    if (preview && (limit == null || !(limit >= 1 && limit <= 100))) {
      return c.json({ error: 'Message previews require a limit between 1 and 100' }, 400)
    }
    const result = service.listChats(workspaceId, tp, {
      excludeCoordinators: true,
      withRemoteAgents,
      preview,
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
    })
    return c.json(result.map(({ sessionId: _sessionId, ...entry }) => entry))
  })

  // GET /api/chat-history/:chatId - get chat (full or paginated)
  router.get('/:chatId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const limitStr = c.req.query('limit')
    const beforeStr = c.req.query('before')

    // Paginated mode: return a page of messages
    if (limitStr) {
      const limit = parseInt(limitStr, 10)
      const before = beforeStr ? parseInt(beforeStr, 10) : undefined
      const result = storage.getChatMessages(chatId, { before, limit })
      if (!result) return c.json({ messages: [], total: 0, hasMore: false })
      // Messages the client already holds (by digest) go as a placeholder: the
      // client reads the tail again on every reconnect, and it rarely changed.
      const known = new Set((c.req.query('known') ?? '').split(',').filter(Boolean))
      const messages = result.messages.map(linkMessageImages)
      const digests = messages.map(messageDigest)
      // Include chat meta for the first page
      const meta = storage.getChatMeta(chatId)
      return c.json({
        messages: messages.map((message, i) => (known.has(digests[i] ?? '') ? null : message)),
        digests,
        total: result.total,
        hasMore: result.hasMore,
        nextCursor: result.nextCursor,
        model: meta?.model,
        providerId: meta?.providerId,
        bot: beforeStr ? undefined : chatBot(chatId, meta?.botId),
        thinkingLevel: meta?.thinkingLevel,
        // The mode the chat last ran (or was switched) in; the composer
        // reopens in it rather than the provider's default.
        modeId: meta?.metadata?.modeId,
        sshEnvironment: beforeStr
          ? meta?.metadata?.sshEnvironment
          : await sshEnvironmentForHistory(meta?.metadata?.sshEnvironment, meta?.sessionId),
        // When the last message landed. The client times prompt-cache expiry
        // from this so a conversation reopened from history knows it went cold
        // while it was closed.
        updatedAt: meta?.updatedAt,
        ...workspaceMeta(meta?.workspaceId),
        ...parentChatMeta(meta),
      })
    }

    // Full mode: return all messages (for AI context, backward compat)
    const result = service.getChat(chatId)
    const { sessionId: _sessionId, ...payload } = result
    const meta = storage.getChatMeta(chatId)
    return c.json({
      ...payload,
      bot: chatBot(chatId, meta?.botId),
      modeId: meta?.metadata?.modeId,
      sshEnvironment: await sshEnvironmentForHistory(meta?.metadata?.sshEnvironment, meta?.sessionId),
      ...workspaceMeta(meta?.workspaceId),
      ...parentChatMeta(meta),
    })
  })

  // POST /api/chat-history - create a chat, optionally with its first messages
  router.post('/', async (c) => {
    const {
      messages = [],
      tp,
      title,
      workspaceId,
      model,
      providerId,
      thinkingLevel,
      modeId,
    } = await c.req.json<{
      messages?: unknown[]
      tp?: string
      title?: string
      workspaceId?: number
      model?: string
      providerId?: string
      thinkingLevel?: string
      modeId?: string
    }>()

    if (!Array.isArray(messages) || !messages.every(isStoredChatMessage)) {
      return c.json({ success: false, error: 'messages must be an array of messages with an id and parts' }, 400)
    }

    const chatId = service.createChat({
      tp: (tp as ChatType) ?? 'chat',
      title,
      workspaceId,
      model,
      providerId,
      thinkingLevel,
      ...(typeof modeId === 'string' && modeId ? { metadata: { modeId } } : {}),
      messages,
    })
    return c.json({ success: true, chatId })
  })

  // POST /api/chat-history/side - open a side chat branched off `parentChatId`
  //
  // The row is created empty and up front, before the user has typed anything,
  // so the tab has an id to render against immediately. The provider session is
  // not forked here — that happens on the first turn, in chat-flow's
  // `resolveForkSource`, because forking a thread nobody talks to would burn a
  // thread for every side chat the user opens and abandons.
  router.post('/side', async (c) => {
    const { parentChatId, title } = await c.req.json<{ parentChatId?: number; title?: string }>()
    if (!Number.isInteger(parentChatId) || (parentChatId as number) <= 0) {
      return c.json({ success: false, error: 'parentChatId must be a positive integer' }, 400)
    }
    if (storage.coordinators?.storage.getChatScope(parentChatId as number))
      return c.json({ error: 'managed_chat' }, 409)
    const parent = storage.getChatMeta(parentChatId as number)
    if (!parent) {
      return c.json({ success: false, error: 'Parent chat not found' }, 404)
    }
    if (parent.tp === 'side') {
      return c.json({ success: false, error: 'Cannot open a side chat from a side chat' }, 400)
    }
    if (parent.metadata?.sshEnvironment) {
      return c.json({ success: false, error: 'Side chats are unavailable for SSH conversations.' }, 400)
    }

    const chatId = storage.createChat({
      tp: 'side',
      title: title?.trim() || 'Side chat',
      workspaceId: parent.workspaceId,
      model: parent.model,
      providerId: parent.providerId,
      thinkingLevel: parent.thinkingLevel,
      updatedAt: Date.now(),
      metadata: {
        parentChatId: parentChatId as number,
        // The side chat inherits the parent's runtime selections: a fork that ran
        // on a different model would not share the parent's cached prefix.
        ...(parent.metadata?.chatRuntimeOptions ? { chatRuntimeOptions: parent.metadata.chatRuntimeOptions } : {}),
      },
    })

    return c.json({ success: true, chatId })
  })

  // POST /api/chat-history/:chatId/messages/:messageId/parts - some parts of one
  // message, by position. A surface joining a running turn reads here what the
  // turn's stream leaves out (`?unsaved=1`). A read; the positions are a list
  // too long for a URL.
  router.post('/:chatId/messages/:messageId/parts', async (c) => {
    const { positions } = await c.req.json<{ positions?: unknown }>()
    if (!Array.isArray(positions) || !positions.every((p) => Number.isSafeInteger(p) && p >= 0)) {
      return c.json({ error: 'positions must be a list of part positions' }, 400)
    }
    const found = storage.getChatMessageParts(Number(c.req.param('chatId')), c.req.param('messageId'), positions)
    const { parts } = linkMessageImages({ parts: found.map(({ part }) => part) })
    return c.json({ parts: found.map(({ position }, i) => ({ position, part: parts[i] })) })
  })

  // DELETE /api/chat-history/:chatId - delete chat
  router.delete('/:chatId', (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    if (storage.coordinators?.storage.getChatScope(chatId)) return c.json({ error: 'managed_chat' }, 409)
    if (storage.coordinators?.owner(chatId)) return c.json({ error: 'coordinator_in_use' }, 409)
    if (
      storage.getChatMeta(chatId)?.metadata?.externalAgent?.operationId &&
      (isChatTurnBusy(chatId) || listPendingApprovals(chatId).length)
    )
      return c.json({ error: 'chat_busy' }, 409)
    const result = service.clearChat(chatId)
    forgetComputerUseChatApprovals(chatId)
    return c.json({ success: result })
  })

  return router
}

const isStoredChatMessage = (value: unknown): value is StoredChatMessage =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'string' &&
  (value as { id: string }).id !== '' &&
  Array.isArray((value as { parts?: unknown }).parts)
