import { randomUUID } from 'node:crypto'
import type { UIMessage } from 'ai'
import {
  voiceProviders,
  type VoiceCallRecord,
  type VoiceClientEvent,
  type VoiceEvent,
  type VoiceSettings,
  type VoiceTranscript,
} from '@shared/voice'
import { deliverChatMessage } from '../ai/chat-delivery.js'
import { persistInjectedUserMessage } from '../ai/persistence.js'
import { getChatStorage } from '../ai/state.js'
import { getChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { listPendingApprovals } from '../ai/chat-pending-input.js'
import { connectLive, type LiveEvent, type VoiceUpdate } from './provider.js'
import { recentContext, TranscriptBuffer, voiceRequest } from './transcript.js'
import { savingVoiceCall } from './background.js'
import { watchTurns } from './turns.js'

export class VoiceSession {
  private readonly abort = new AbortController()
  private readonly startedAt = Date.now()
  private readonly transcript = new TranscriptBuffer()
  private readonly cancelledTools = new Set<string>()
  private readonly seen = new Set<string>()
  private readonly mapping = new Map<string, string>()
  private readonly waiting: VoiceUpdate[] = []
  private readonly review: NonNullable<VoiceCallRecord['review']> = []
  private connection?: Awaited<ReturnType<typeof connectLive>>
  private unwatch?: () => void
  private closing?: Promise<void>
  private deliveries = Promise.resolve()
  private usage?: VoiceCallRecord['usage']
  private lastProgressAt = 0
  private progressTimer?: NodeJS.Timeout
  private lastSpeechAt = 0
  private quietTimer?: NodeJS.Timeout
  private readonly captions = new Map<VoiceTranscript['role'], { text: string; endMs: number }>()
  private resolveClose!: () => void
  readonly ended = new Promise<void>((resolve) => {
    this.resolveClose = resolve
  })

  private disconnected = false
  private bindFailed = false
  private pendingChat?: { promise: Promise<number>; finish: (id?: number) => void }

  constructor(
    public chatId: number | undefined,
    readonly id: string,
    readonly settings: VoiceSettings,
    private emit: (event: VoiceEvent) => void,
  ) {}

  async start(key: string, sdp?: string) {
    const history = this.chatId === undefined ? '' : this.history(this.chatId)
    const timeout = setTimeout(() => this.abort.abort(), 25000)
    try {
      this.connection = await connectLive(
        this.settings,
        key,
        history,
        sdp,
        this.abort.signal,
        (event) => this.receive(event),
        (error) => {
          this.resolveClose()
          if (!this.closing && this.connection) {
            if (error) this.emit({ type: 'error', message: error })
            void this.stop(error ? 'error' : 'disconnected')
          }
        },
        this.emit,
      )
      if (this.closing) return
      if (this.chatId !== undefined) this.watch(this.chatId)
      this.emit(this.connection.start)
    } finally {
      clearTimeout(timeout)
    }
  }

  private history(chatId: number) {
    const messages = getChatStorage()?.getChatMessages(chatId, { limit: 30 })?.messages ?? []
    return (
      recentContext(messages as UIMessage[]) +
      '\nAgent running: ' +
      getChatTurnStatus(chatId).active +
      '. Pending user actions: ' +
      listPendingApprovals(chatId).length
    )
  }

  private watch(chatId: number) {
    this.unwatch = watchTurns(
      chatId,
      this.mapping,
      (update) => this.update(update),
      (text, messageId) => {
        const preceding = this.transcript.pending().filter((entry) => !entry.beforeMessageId)
        if (preceding.length) {
          for (const entry of preceding) entry.beforeMessageId = messageId
          this.emit({ type: 'voice.boundary', callId: this.id, messageId })
        }
        this.lastProgressAt = Date.now()
        this.connection?.update({ kind: 'progress', text: 'Already sent to the agent by keyboard: ' + text })
      },
    )
  }

  disconnect() {
    this.disconnected = true
    this.bindingFailed()
    void this.stop('disconnected')
  }

  // The tab owns the live agent selection. Ask for it only at the first
  // handoff or save. A simultaneous keyboard send can satisfy this request.
  private ensureChat() {
    if (this.disconnected || (this.closing && this.bindFailed)) return Promise.reject(Error('Voice chat unavailable.'))
    if (this.pendingChat) return this.pendingChat.promise
    let finish!: (id?: number) => void
    const promise = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => finish(), 30000)
      finish = (id) => {
        clearTimeout(timer)
        this.pendingChat = undefined
        if (id === undefined) {
          this.bindFailed = true
          reject(Error('Could not bind the voice chat.'))
        } else resolve(id)
      }
    })
    this.pendingChat = { promise, finish }
    this.emit({ type: 'chat.required' })
    return promise
  }

  bindingFailed() {
    this.pendingChat?.finish()
  }

  bind(create: () => number) {
    if (this.chatId !== undefined) return this.chatId
    // Storage creation and assignment are synchronous. No second caller
    // can create another row between the check and the assignment.
    let id: number
    try {
      id = create()
    } catch (error) {
      this.bindingFailed()
      throw error
    }
    this.chatId = id
    if (this.closing) savingVoiceCall(id, this.closing)
    else if (this.connection) this.watch(id)
    this.emit({ type: 'chat.bound', chatId: id })
    this.pendingChat?.finish(id)
    return id
  }

  private update(update: VoiceUpdate) {
    if (this.closing) return
    if (update.kind === 'receipt' && update.ongoing && this.settings.provider === 'gemini') {
      // A silent tool acknowledgement must not block the next speakable result.
      this.connection?.update(update)
      return
    }
    if (update.kind === 'progress') {
      // Coalesce a burst of short tool steps without losing its last progress message.
      clearTimeout(this.progressTimer)
      const delay = this.lastProgressAt + 3000 - Date.now()
      if (delay > 0) {
        this.progressTimer = setTimeout(() => this.update(update), delay)
        return
      }
      this.lastProgressAt = Date.now()
      this.connection?.update(update)
    } else {
      if (update.kind === 'error' || update.text.startsWith('Agent final message:')) clearTimeout(this.progressTimer)
      this.waiting.push(update)
      this.flush()
    }
  }

  speaking() {
    this.lastSpeechAt = Date.now()
    if (this.waiting.length) this.flush()
  }

  private flush() {
    clearTimeout(this.quietTimer)
    if (this.closing) return
    const delay = this.lastSpeechAt + 850 - Date.now()
    if (delay > 0) {
      this.quietTimer = setTimeout(() => this.flush(), delay)
      return
    }
    const next = this.waiting.shift()
    if (next) this.connection?.update(next)
    if (this.waiting.length) this.quietTimer = setTimeout(() => this.flush(), 3000)
  }

  receiveClient(event: VoiceClientEvent) {
    if (!this.connection) return
    if (
      this.settings.provider !== 'gemini' &&
      !(this.settings.provider === 'qwen' && event.type === 'transcript' && event.eventId)
    )
      return
    switch (event.type) {
      case 'transcript':
        this.receive({
          type: event.role === 'user' ? 'session.input_transcript.delta' : 'session.output_transcript.delta',
          event_id: event.eventId,
          delta: event.text,
          start_ms: event.startMs,
          end_ms: event.endMs,
        })
        break
      case 'delegate':
        this.receive({ type: 'session.delegation.created', delegation_id: event.id, summary: event.summary })
        break
      case 'cancel':
        // A cancelled tool may still be queued behind another receipt. Never abort a running chat turn.
        this.cancelledTools.add(event.id)
        break
      case 'usage':
        this.usage = { totalTokenCount: event.totalTokenCount }
        break
      case 'drained':
        if (this.closing) this.resolveClose()
        break
    }
  }

  receive(event: LiveEvent) {
    if (event.event_id) {
      if (this.seen.has(event.event_id)) return
      this.seen.add(event.event_id)
    }
    if (event.type === 'session.closed' || event.type === 'session.usage.updated') {
      if (event.usage) this.usage = event.usage
      if (event.type === 'session.closed') {
        this.resolveClose()
        if (!this.closing) void this.stop('disconnected')
      }
      return
    }
    if (event.type === 'session.input_transcript.delta' || event.type === 'session.output_transcript.delta') {
      if (!event.delta) return
      const role = event.type === 'session.input_transcript.delta' ? 'user' : 'assistant'
      if (role === 'user') this.speaking()
      const startMs = event.start_ms ?? Date.now() - this.startedAt
      const entry: VoiceTranscript = {
        role,
        id: event.event_id ?? randomUUID(),
        text: event.delta,
        source: 'voice',
        startMs,
        endMs: event.end_ms ?? startMs,
      }
      this.transcript.add(entry)
      // A delayed input transcript can land between two deltas of the same
      // spoken reply. Keep each speaker's caption until a pause in their audio.
      const previous = this.captions.get(role)
      const prefix = previous && startMs - previous.endMs < 1500 ? previous.text : ''
      const text = (prefix + event.delta).slice(-160)
      this.captions.set(role, { text, endMs: event.end_ms ?? startMs })
      this.emit({ type: 'caption', role, text, callId: this.id, entry })
      return
    }
    if (this.closing || event.type !== 'session.delegation.created') return
    if (event.delegation?.target && event.delegation.target !== 'client') return
    const id = event.delegation?.id ?? event.delegation_id
    if (!id) return
    const key = 'delegation:' + id
    if (this.seen.has(key) && !event.supplements?.length) return
    this.seen.add(key)
    // Capture the boundary now. Earlier pending receipts must settle before selecting the batch.
    const snapshot = new Set(this.transcript.pending(event.offset_ms))
    const summary = [
      ...new Set([event.summary || event.context?.summary, ...(event.supplements ?? []).map((item) => item.summary)]),
    ]
      .filter(Boolean)
      .join('\n')
    this.deliveries = this.deliveries.then(() => this.delegate(id, snapshot, summary))
  }

  private async delegate(id: string, snapshot: Set<VoiceTranscript>, summary: string) {
    if (this.cancelledTools.has(id)) return
    const batch = this.transcript.pending().filter((item) => snapshot.has(item))
    if (!batch.some((item) => item.role === 'user' && item.text.trim())) {
      this.update({
        kind: 'question',
        delegationId: id,
        text: 'Ask the user to repeat the request. No user speech was available.',
      })
      return
    }
    const text = voiceRequest(batch, summary)
    const messageId = randomUUID()
    this.mapping.set(messageId, id)
    try {
      const chatId = this.chatId ?? (await this.ensureChat())
      if (this.cancelledTools.has(id)) return
      const receipt = await deliverChatMessage(
        chatId,
        {
          id: messageId,
          role: 'user',
          metadata: { source: 'voice', delegationId: id, voiceCallId: this.id, voiceTranscript: batch },
          parts: [{ type: 'text', text }],
        },
        messageId,
        'auto',
      )
      const status = receipt.delivery
      if (status === 'unknown' || status === 'accepted') {
        // A stored prompt is not proof the runtime accepted it. Keep the actual receipt.
        let recorded = false
        try {
          const stored = getChatStorage()?.getChatMessages(chatId, { limit: 30 })?.messages as UIMessage[] | undefined
          recorded = !!stored?.some((item) => item.id === messageId)
        } catch {
          /* Preserve the request for manual review if storage is unavailable. */
        }
        if (!recorded) this.review.push({ messageId, delegationId: id, text, uncertain: true })
      } else if (status === 'cancelled') {
        this.review.push({ messageId, delegationId: id, text, uncertain: false })
      }
      // Even an uncertain request must not be silently sent a second time as part of the next handoff.
      this.transcript.commit(batch)
      this.emit({ type: 'delivery', status, draft: status === 'cancelled' ? text : undefined })
      const description = {
        started: 'Agent task started.',
        injected: 'Instruction added to the current task.',
        followup: 'Queued after the current step.',
        accepted: 'Received. Check Chat for delivery details.',
        unknown: 'Delivery uncertain. Check Chat before retrying.',
        cancelled: 'Not sent. The task stopped.',
      }[status]
      this.update({
        kind: 'receipt',
        delegationId: id,
        text: description,
        ongoing: status === 'started' || status === 'injected' || status === 'followup',
      })
    } catch {
      this.review.push({ messageId, delegationId: id, text, uncertain: false })
      this.transcript.commit(batch)
      this.emit({ type: 'delivery', status: 'failed', draft: text })
      this.update({ kind: 'error', delegationId: id, text: 'Not delivered. Review the draft in Chat.' })
    }
  }

  stop(reason: VoiceCallRecord['endReason']) {
    if (this.closing) return this.closing
    this.closing = Promise.resolve().then(async () => {
      clearTimeout(this.quietTimer)
      clearTimeout(this.progressTimer)
      this.unwatch?.()
      const endedAt = Date.now()
      if (!this.connection) {
        this.abort.abort()
        this.resolveClose()
        return
      }
      this.connection.close()
      await Promise.race([this.ended, new Promise((resolve) => setTimeout(resolve, 1800))])
      this.abort.abort()
      this.resolveClose()
      await this.deliveries
      const leftover = this.transcript.pending()
      if (
        this.chatId === undefined &&
        !leftover.some((item) => item.role === 'user' && item.text.trim()) &&
        !this.review.length
      ) {
        if (leftover.length) this.emit({ type: 'voice.discard', callId: this.id })
        return
      }
      const chatId = this.chatId ?? (await this.ensureChat().catch(() => undefined))
      if (chatId === undefined) {
        this.emit({ type: 'error', message: 'Could not save voice history.' })
        return
      }
      const data: VoiceCallRecord = {
        callId: this.id,
        provider: this.settings.provider,
        model: voiceProviders[this.settings.provider].model,
        startedAt: this.startedAt,
        endedAt,
        endReason: reason,
        usage: this.usage,
        leftover,
        review: this.review.length ? this.review : undefined,
      }
      const result = persistInjectedUserMessage(chatId, {
        id: 'voice-call-' + this.id,
        role: 'assistant',
        parts: [{ type: 'data-voice-call', data }],
      })
      this.emit(result.success ? { type: 'saved' } : { type: 'error', message: 'Could not save voice history.' })
    })
    if (this.chatId !== undefined) savingVoiceCall(this.chatId, this.closing)
    return this.closing
  }
}
