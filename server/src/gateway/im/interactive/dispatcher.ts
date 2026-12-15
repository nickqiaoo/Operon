import { AgentInbox } from '../../../storage/agent-inbox.js'
import { isChatTurnBusy, onChatTurnCommit, onChatTurnFinished } from '../../../services/ai/chat-turn-lifecycle.js'
import { ChatBusyError } from '../../../services/ai/chat-flow.js'
import { pairing, claimCode, access, privateKey } from '../pairing.js'
import { randomUUID } from 'crypto'
import type { TextStreamPart, ToolSet, UIMessage } from 'ai'
import type { SqliteStorage } from '../../../storage/sqlite.js'
import type { DiffPreviewService } from '../../diff-preview-service.js'
import type { ChannelRef, IMEvent, IMProvider } from '../types.js'
import type { SlashCommandRegistry } from '../slash-commands/registry.js'
import { consumeFullStream } from './chat-consumer.js'
import { parseCommand } from './parse-command.js'
import type { PermissionHandler } from '../permission-handler.js'
import type { SessionConfig, SessionConfigStore } from './session-config.js'
import { runChatTurn } from '../../../services/ai.js'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { loadInlineImages, MAX_INLINE_IMAGE_BYTES } from '../attachment-loader.js'

export interface InteractiveDispatcherDeps {
  storage: SqliteStorage
  diffPreviewService: DiffPreviewService
  permissionHandler: PermissionHandler
  sessionConfigStore: SessionConfigStore
  slashRegistry: SlashCommandRegistry
}

interface Input {
  id: number
  revision: string
  event: IMEvent
}

export function ordinaryChat(storage: SqliteStorage, id: number) {
  const chat = storage.getChatMeta(id)
  return (
    !!chat?.workspaceId &&
    chat.tp === 'chat' &&
    !chat.metadata?.externalAgent &&
    !chat.metadata?.workflowAgent &&
    !storage.coordinators.owner(id) &&
    !storage.getChatScope(id)
  )
}

export class InteractiveDispatcher {
  private readonly storage: SqliteStorage
  private readonly diffPreviewService: DiffPreviewService
  private readonly sessionConfigStore: SessionConfigStore
  private readonly permissionHandler: PermissionHandler
  private readonly slashRegistry: SlashCommandRegistry
  private readonly providers = new Map<number, IMProvider>()
  private inbox: AgentInbox
  private running = new Set<number>()
  private turns = new Map<string, Input>()
  private live = new Set<number>()

  constructor(deps: InteractiveDispatcherDeps) {
    this.storage = deps.storage
    this.diffPreviewService = deps.diffPreviewService
    this.sessionConfigStore = deps.sessionConfigStore
    this.permissionHandler = deps.permissionHandler
    this.slashRegistry = deps.slashRegistry
    const db = this.storage.getDatabase()
    this.inbox = new AgentInbox(db)
    this.inbox.recover('im')
    db.prepare("UPDATE im_outbox SET state='uncertain' WHERE state='sending'").run()
    onChatTurnCommit(({ chatId, turnId, message, status }) => {
      const input = this.turns.get(turnId)
      if (!input) return
      const { id, revision, event } = input
      const text =
        status === 'completed'
          ? message?.parts.filter((p) => p.type === 'text').at(-1)?.text
          : status === 'failed'
            ? 'Turn failed. Open Operon for details.'
            : undefined
      if (text?.trim() && this.valid(input, chatId)) {
        db.prepare(
          `INSERT OR IGNORE INTO im_outbox
          (request_id,connection_id,revision,chat_id,reply_to,payload,state,updated_at)
          VALUES(?,?,?,?,?,?,'pending',?)`,
        ).run(
          turnId,
          id,
          revision,
          chatId,
          JSON.stringify({
            sourceChannel: event.sourceChannel,
            threadRef: event.threadRef,
            room: event.isDM === false,
          }),
          text,
          Date.now(),
        )
      }
      this.inbox.settle('im', chatId, turnId, status === 'completed' ? 'done' : status)
    })
    onChatTurnFinished(({ chatId }) => {
      if (db.open && this.live.size) this.pump(chatId)
    })
  }

  attach(provider: IMProvider) {
    const id = provider.providerId
    this.providers.set(id, provider)
    const dispose = provider.onEvent((event) => this.handle(provider, event))
    return () => {
      dispose()
      this.live.delete(id)
      this.providers.delete(id)
    }
  }

  ready(provider: IMProvider) {
    this.live.add(provider.providerId)
    const pending = this.storage
      .getDatabase()
      .prepare("SELECT DISTINCT recipient_chat_id FROM agent_inbox WHERE policy='im' AND state='pending'")
      .pluck()
      .all() as number[]
    for (const chatId of pending) this.pump(chatId)
    void this.flush(provider)
  }

  private valid({ id, revision, event }: Input, chatId: number) {
    const p = this.storage.getIMProvider(id)
    if (!p?.enabled) return false
    if (!p.agentId) return revision === 'legacy' && ordinaryChat(this.storage, chatId)
    const owner = pairing(this.storage, id)
    const scope = this.storage.getChatScope(chatId)
    const allowed = access(p.configJson)
    const bot = this.storage.getAgent(p.agentId)
    if (!bot || bot.hidden || !owner?.confirmed || owner.revision !== revision || event.senderId !== owner.senderId)
      return false
    if (event.isDM === false) {
      return (
        allowed.rooms.includes(event.sourceChannel) &&
        scope &&
        scope.closedAt == null &&
        scope.scopeKind === p.source &&
        scope.agentId === bot.id &&
        scope.imProviderInstanceId === id &&
        scope.scopeKey === privateKey(revision, event) &&
        scope.channelKind === 'channel'
      )
    }
    return (
      event.sourceChannel === owner.channel &&
      ((allowed.workspaces && ordinaryChat(this.storage, chatId)) ||
        (allowed.shareMain
          ? this.storage.coordinators.botChat(bot.id) === chatId
          : scope &&
            scope.closedAt == null &&
            scope.scopeKind === p.source &&
            scope.agentId === bot.id &&
            scope.imProviderInstanceId === id &&
            scope.scopeKey === privateKey(revision, event)))
    )
  }

  private async handle(provider: IMProvider, event: IMEvent) {
    if (
      event.isDM == null ||
      event.senderIsBot ||
      event.kind !== 'message' ||
      (!event.text && !event.attachments?.length)
    )
      return
    const { providerId: id, agentId, source } = provider
    const ref = { sourceChannel: event.sourceChannel, threadRef: event.threadRef }
    const parsed = parseCommand(event.text)
    if (!event.isDM) {
      // The SDK only passes explicit mentions here. Group messages cannot select
      // a workspace, invoke a command, attach a file or use a private chat.
      const record = this.storage.getIMProvider(id)
      const owner = pairing(this.storage, id)
      if (
        !agentId ||
        parsed.isCommand ||
        !event.text.trim() ||
        !record?.enabled ||
        record.agentId !== agentId ||
        !owner?.confirmed ||
        owner.senderId !== event.senderId ||
        !access(record.configJson).rooms.includes(event.sourceChannel) ||
        (source !== 'telegram' && source !== 'slack')
      )
        return
      const bot = this.storage.coordinators.bot(agentId)
      const key = JSON.stringify([id, event.sourceChannel, event.sourceTs])
      const chatId = this.storage.coordinators.write(() => {
        const scope = this.storage.ensureScopedChat({
          scopeKind: source,
          scopeKey: privateKey(owner.revision, event),
          agentId,
          imProviderInstanceId: id,
          channelKind: 'channel',
          scopeDisplayName: bot.name,
        })
        this.storage.updateChatConfig(scope.id, {
          providerId: bot.provider,
          model: bot.model === 'default' ? undefined : bot.model,
        })
        this.inbox.enqueue('im', scope.id, key, {
          id,
          revision: owner.revision,
          event: { ...event, attachments: [], raw: null },
        })
        return scope.id
      })
      this.pump(chatId)
      return
    }
    if (agentId && parsed.commandName === 'pair') {
      if (claimCode(this.storage, id, event, parsed.commandArgs?.trim() ?? '')) {
        await provider.sendPlain(ref, 'In Operon, open your Bot and confirm this account under Details → Connections.')
      }
      return
    }
    const owner = pairing(this.storage, id)
    if (agentId && (!owner?.confirmed || owner.channel !== event.sourceChannel || owner.senderId !== event.senderId))
      return
    const record = this.storage.getIMProvider(id)
    if (!record?.enabled || record.agentId !== agentId) return
    const allowed = access(record.configJson)
    if (agentId && !allowed.workspaces && ['new', 'continue'].includes(parsed.commandName ?? '')) {
      await provider.sendPlain(ref, 'Workspace access is disabled. Pair again in Operon to grant access.')
      return
    }
    const revision = owner?.revision ?? 'legacy'
    const channelKey = this.channelKey(provider, ref)
    const externalId = channelKey + ':' + revision
    let chatId = this.storage.getIMInteractiveChat(source, externalId)?.chatId
    if (!chatId || parsed.commandName === 'home') {
      if (agentId) {
        const bot = this.storage.coordinators.bot(agentId)
        if (allowed.shareMain) chatId = this.storage.coordinators.openBot(agentId)
        else {
          if (source !== 'telegram' && source !== 'slack') return
          const scope = this.storage.ensureScopedChat({
            scopeKind: source,
            scopeKey: privateKey(revision, event),
            agentId,
            imProviderInstanceId: id,
            channelKind: 'dm',
            scopeDisplayName: bot.name,
          })
          chatId = scope.id
          this.storage.updateChatConfig(chatId, {
            providerId: bot.provider,
            model: bot.model === 'default' ? undefined : bot.model,
          })
        }
        this.storage.upsertIMInteractiveChat({ source, externalId, chatId })
      }
    }
    const input: Input = { id, revision, event: { ...event, raw: null } }
    if (chatId && !this.valid(input, chatId)) {
      this.storage.deleteIMInteractiveChat(source, externalId)
      await provider.sendPlain(ref, 'Selection unavailable. Use /home or /continue.')
      return
    }
    this.sessionConfigStore.delete(channelKey)
    if (chatId) this.resolveConfigForChat(channelKey, chatId)
    if (parsed.isCommand || !chatId) {
      if (parsed.commandName === 'home') {
        await provider.sendPlain(ref, agentId ? 'Back in your Bot chat.' : 'In Operon, open a Bot and link this account under Details → Connections.')
        return
      }
      if (
        chatId &&
        ['mode', 'model'].includes(parsed.commandName ?? '') &&
        (!ordinaryChat(this.storage, chatId) || isChatTurnBusy(chatId))
      ) {
        await provider.sendPlain(ref, 'Use this command in an idle workspace chat.')
        return
      }
      if (
        parsed.commandName === 'stop' &&
        ![...this.turns.values()].some(
          (t) =>
            t.id === id &&
            t.revision === revision &&
            t.event.sourceChannel === event.sourceChannel &&
            t.event.threadRef === event.threadRef,
        )
      ) {
        await provider.sendPlain(ref, 'No running turn from this conversation.')
        return
      }
      provider.cancelPendingChoice(ref, 'Superseded')
      void this.slashRegistry
        .dispatch(parsed.isCommand ? event.text : '/new', (commandName, args) => ({
          provider,
          ref,
          channelKey,
          externalId,
          source,
          commandName,
          args,
        }))
        .catch(() => console.warn('[IM] Command failed', id))
      return
    }
    const key = JSON.stringify([id, event.sourceChannel, event.sourceTs])
    this.inbox.enqueue('im', chatId, key, input)
    this.pump(chatId)
  }

  private pump(chatId: number) {
    if (this.running.has(chatId) || isChatTurnBusy(chatId)) return
    this.running.add(chatId)
    void this.drain(chatId)
      .catch(() => console.warn('[IM] Inbox unavailable', chatId))
      .finally(() => this.running.delete(chatId))
  }

  private async drain(chatId: number) {
    while (!isChatTurnBusy(chatId)) {
      const turnId = 'im:' + randomUUID()
      const [row] = this.inbox.claim('im', chatId, turnId)
      if (!row) return
      const input = JSON.parse(row.payload) as Input
      const { id, event } = input
      if (!this.valid(input, chatId)) {
        this.inbox.settle('im', chatId, turnId, 'cancelled', 'revoked')
        continue
      }
      const provider = this.providers.get(id)
      if (!provider || !this.live.has(id)) {
        this.inbox.settle('im', chatId, turnId, 'pending')
        return
      }
      const ref = { sourceChannel: event.sourceChannel, threadRef: event.threadRef }
      const channelKey = this.channelKey(provider, ref)
      this.turns.set(turnId, input)
      try {
        const config = this.resolveConfigForChat(channelKey, chatId)
        if (!config) throw new Error('Chat unavailable')
        const parts = await this.buildUserMessageParts(provider, event)
        await this.runStream(
          provider,
          ref,
          channelKey,
          config,
          chatId,
          [{ role: 'user', id: 'im:' + row.key, parts }],
          turnId,
        )
        this.inbox.settle('im', chatId, turnId, 'uncertain', 'no_commit')
        await this.flush(provider)
      } catch (error) {
        if (error instanceof ChatBusyError) {
          this.inbox.settle('im', chatId, turnId, 'pending')
          setTimeout(() => this.pump(chatId), 500).unref()
          return
        }
        this.inbox.settle('im', chatId, turnId, 'failed', 'turn_failed')
      } finally {
        this.turns.delete(turnId)
      }
    }
  }

  private async flush(provider: IMProvider) {
    const db = this.storage.getDatabase()
    const id = provider.providerId
    while (this.live.has(id)) {
      const row = db
        .prepare(
          `UPDATE im_outbox SET state='sending' WHERE request_id=(
        SELECT request_id FROM im_outbox WHERE connection_id=? AND state='pending' ORDER BY updated_at LIMIT 1)
        RETURNING request_id AS key,reply_to AS ref,revision,payload`,
        )
        .get(id) as { key: string; ref: string; revision: string; payload: string } | undefined
      if (!row) return
      const owner = pairing(this.storage, id)
      const ref = JSON.parse(row.ref) as ChannelRef & { room?: boolean }
      const record = this.storage.getIMProvider(id)
      const valid =
        record?.enabled &&
        record.agentId === provider.agentId &&
        (!provider.agentId
          ? row.revision === 'legacy'
          : owner?.confirmed &&
            owner.revision === row.revision &&
            (ref.room
              ? access(record.configJson).rooms.includes(ref.sourceChannel)
              : owner.channel === ref.sourceChannel))
      const result = valid ? await provider.send(ref, row.payload).catch(() => null) : null
      db.prepare('UPDATE im_outbox SET state=?,remote_id=?,payload=NULL,updated_at=? WHERE request_id=?').run(
        !valid ? 'cancelled' : result?.sourceTs ? 'done' : 'uncertain',
        result?.sourceTs ?? null,
        Date.now(),
        row.key,
      )
    }
  }

  /**
   * Build the user-message UI parts for one inbound IMEvent: text first, then
   * each successfully-loaded image as a `file` part with a base64 data URL.
   * Dropped attachments degrade to placeholder text so the model still sees
   * that *something* was sent. Images persist into chat_history along with the
   * rest of the conversation (ai-sdk's standard FileUIPart shape).
   */
  private async buildUserMessageParts(provider: IMProvider, ev: IMEvent): Promise<UIMessage['parts']> {
    const parts: UIMessage['parts'] = []
    if (ev.text) parts.push({ type: 'text', text: ev.text })

    const attachments = ev.attachments ?? []
    if (attachments.length === 0) return parts

    const result = await loadInlineImages(provider, attachments, MAX_INLINE_IMAGE_BYTES)
    for (const img of result.loaded) {
      parts.push({
        type: 'file',
        mediaType: img.mimeType,
        filename: img.attachment.name,
        url: `data:${img.mimeType};base64,${img.data.toString('base64')}`,
      })
    }
    for (const d of result.dropped) {
      const name = d.attachment.name ?? d.attachment.url
      const reason =
        d.reason === 'over-budget'
          ? 'too large'
          : d.reason === 'fetch-failed'
            ? 'fetch failed'
            : d.reason === 'no-fetcher'
              ? 'fetch unsupported'
              : 'non-image'
      parts.push({ type: 'text', text: `[image omitted: ${name} — ${reason}]` })
    }
    return parts
  }

  private async runStream(
    provider: IMProvider,
    ref: ChannelRef,
    channelKey: string,
    sessionConfig: SessionConfig,
    startChatChatId: number,
    messages: UIMessage[],
    turnId?: string,
  ) {
    const streamAbort = new AbortController()
    const input = turnId ? this.turns.get(turnId) : undefined
    const scope = this.storage.getChatScope(startChatChatId)
    const room = input?.event.isDM === false
    const bot = scope && this.storage.getAgent(scope.agentId)
    const canSend = () =>
      this.providers.get(provider.providerId) === provider && (!input || !!this.valid(input, startChatChatId))
    if (!canSend()) throw new Error('Connection revoked')
    const feed = partFeed()
    let sawError = false
    const ctx = await runChatTurn(
      {
        chatId: startChatChatId > 0 ? startChatChatId : undefined,
        messages,
        requestId: turnId,
        instructions: room
          ? 'Reply to this public conversation using only its messages. You have no access to private chats or tools.'
          : bot?.instructions,
        thinkingLevel: bot?.thinkingLevel || undefined,
        providerId: sessionConfig.providerId,
        modelId: sessionConfig.modelId,
        modeId: sessionConfig.modeId,
        workspaceId: sessionConfig.workspaceId,
        skipSnapshot: true,
      },
      {
        imConnectionId: provider.providerId,
        admission: 'idle-only',
        userFacing: true,
        userText: input?.event.text,
        beforeSend:
          turnId && input
            ? () => {
                if (!this.valid(input, startChatChatId) || !this.inbox.mark('im', startChatChatId, turnId, 'start'))
                  throw new Error('IM authorization revoked')
              }
            : undefined,
        signal: streamAbort.signal,
        onPart: (part) => {
          if (part.type === 'error') sawError = true
          if (!room) feed.push(part)
        },
      },
    )
    if (room) {
      await ctx.ended
      return
    }
    void ctx.ended.finally(feed.end)

    await consumeFullStream({
      provider,
      ref,
      channelKey,
      deferred: !!turnId,
      canSend,
      allowDiff: !provider.agentId || access(this.storage.getIMProvider(provider.providerId)?.configJson ?? null).diff,
      fullStream: feed.parts as AsyncIterable<TextStreamPart<ToolSet>>,
      internalChatId: ctx.chatId,
      signal: streamAbort.signal,
      permissionHandler: this.permissionHandler,
      diffPreviewService: this.diffPreviewService,
    })

    const completion = await ctx.ended
    // A stream that failed outright, rather than reporting an error part the consumer already relayed.
    if (completion.status === 'failed' && !sawError && completion.error) throw new Error(completion.error)
  }

  /**
   * Custom-provider permission flow. The custom runtime's resolvePermission()
   * is a no-op — approval is consumed by the *next* startChat round-trip
   * (chat-flow reads approval state off the latest assistant message). So
   * the dispatcher mutates + persists chat history first, then re-issues a
   * stream with empty messages so chat-flow finds the approval and continues.
   *
   * Public so the shared PermissionHandler (constructed in app.ts) can route
   * custom-provider approvals back into the dispatcher.
   */
  async runApprovalResponse(channelKey: string, approvalId: string, approved: boolean, reason?: string): Promise<void> {
    const providerId = parseProviderIdFromKey(channelKey)
    const provider = providerId != null ? this.providers.get(providerId) : undefined
    if (!provider) return

    const ref = parseRefFromKey(channelKey)
    if (!ref) return
    const source = provider.source
    const owner = pairing(this.storage, provider.providerId)
    if (provider.agentId && (!owner?.confirmed || owner.channel !== ref.sourceChannel)) return
    const externalId = channelKey + ':' + (owner?.revision ?? 'legacy')

    const mapping = this.storage.getIMInteractiveChat(source, externalId)
    if (!mapping || isChatTurnBusy(mapping.chatId) || !ordinaryChat(this.storage, mapping.chatId)) return
    if (provider.agentId && !access(this.storage.getIMProvider(provider.providerId)?.configJson ?? null).workspaces)
      return
    const sessionConfig = this.resolveConfigForChat(channelKey, mapping.chatId)
    if (!sessionConfig) return

    const chatEntry = this.storage.getChatEntry(mapping.chatId)
    if (!chatEntry) return
    const messages = chatEntry.messages as UIMessage[]

    let assistant: UIMessage | undefined
    for (let i = messages.length - 1; i >= 0 && !assistant; i--) {
      if (messages[i].role === 'assistant') assistant = messages[i]
    }
    if (!assistant) return
    const changed: number[] = []
    assistant.parts.forEach((part, i) => {
      const toolPart = part as {
        type: string
        approval?: { id: string; approved?: boolean; reason?: string }
        state?: string
      }
      if (
        (toolPart.type === 'dynamic-tool' || toolPart.type?.startsWith('tool-')) &&
        toolPart.approval?.id === approvalId
      ) {
        toolPart.state = 'approval-responded'
        toolPart.approval = { id: approvalId, approved, reason }
        changed.push(i)
      }
    })

    // Rewrites the stored assistant message's approval part(s) in place. No
    // `updatedAt`: nothing was added; the runStream below produces the real
    // next turn and stamps the time when it persists.
    if (!changed.length) return
    const written = this.storage.putChatMessage(mapping.chatId, { message: assistant, partIndices: changed })
    if (!written) {
      console.error('[Interactive] failed to patch approval response:', {
        chatId: mapping.chatId,
        approvalId,
      })
      return
    }

    await this.runStream(provider, ref, channelKey, sessionConfig, mapping.chatId, [])
  }

  private resolveConfigForChat(channelKey: string, chatId: number): SessionConfig | undefined {
    const entry = this.storage.getChatMeta(chatId)
    if (!entry?.providerId) return undefined
    const config: SessionConfig = {
      providerId: entry.providerId,
      modelId: entry.model,
      modeId: entry.metadata?.modeId,
      workspaceId: entry.workspaceId ?? undefined,
    }
    this.sessionConfigStore.set(channelKey, config)
    return config
  }

  private channelKey(provider: IMProvider, ref: ChannelRef): string {
    return `${provider.providerId}:${ref.sourceChannel}:${ref.threadRef ?? '0'}`
  }
}

function parseProviderIdFromKey(channelKey: string): number | undefined {
  const idx = channelKey.indexOf(':')
  if (idx < 0) return undefined
  const id = Number.parseInt(channelKey.slice(0, idx), 10)
  return Number.isFinite(id) ? id : undefined
}

function parseRefFromKey(channelKey: string): ChannelRef | undefined {
  const parts = channelKey.split(':')
  if (parts.length < 2) return undefined
  const sourceChannel = parts[1]
  const threadRef = parts[2] && parts[2] !== '0' ? parts[2] : undefined
  return { sourceChannel, threadRef }
}

/**
 * A running turn's parts, for a consumer that awaits between them (each IM send
 * is a network call). The turn does not wait for it: parts queue here until read.
 */
function partFeed(): {
  push: (part: RuntimeStreamPart) => void
  end: () => void
  parts: AsyncIterable<RuntimeStreamPart>
} {
  const queue: RuntimeStreamPart[] = []
  let ended = false
  let wake: (() => void) | undefined
  const notify = (): void => {
    const resolve = wake
    wake = undefined
    resolve?.()
  }
  return {
    push: (part) => {
      // Metadata and injected input are the reply's bookkeeping, not text for the chat.
      if (ended || part.type === 'message-metadata' || part.type === 'injected-input') return
      queue.push(part)
      notify()
    },
    end: () => {
      ended = true
      notify()
    },
    parts: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length > 0) yield queue.shift()!
          if (ended) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
      },
    },
  }
}
