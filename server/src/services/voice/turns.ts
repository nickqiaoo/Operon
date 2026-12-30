import type { UIMessageChunk } from 'ai'
import {
  getChatTurnStatus,
  getChatTurnStream,
  onChatTurnFinished,
  onChatTurnStatus,
  type ChatTurnFinished,
} from '../ai/chat-turn-lifecycle.js'
import { subscribePendingInput } from '../ai/chat-pending-input.js'
import { observeTypedInput } from './background.js'
import { messageText } from './transcript.js'
import type { VoiceUpdate } from './provider.js'
import { hasSentMark } from '../../../../shared/sent-text.js'
import { isSupersededPart } from '../../../../shared/superseded-part.js'

/** A request can contain several steers. Only injected-input tells us when each reached the runtime. */
export class VoiceTurn {
  private children = new Set<string>()
  private sealedSegment = ''
  private openSegments = new Map<string, string>()
  private current?: string
  private ids: string[] = []
  private lastProgress = ''
  /** A Bot can send its answer and still use a tool afterwards. That answer remains its reply. */
  private readonly sentIds = new Set<string>()
  private lastSent = ''

  constructor(
    private mapping: Map<string, string>,
    turnId: string,
    private send: (update: VoiceUpdate) => void,
  ) {
    this.select(turnId)
  }

  private select(messageId: string) {
    this.current = this.mapping.get(messageId)
    if (this.current) this.ids.push(this.current)
  }

  private takeSegment(): string {
    const text = (this.sealedSegment + [...this.openSegments.values()].join('')).trim()
    this.sealedSegment = ''
    this.openSegments.clear()
    return text
  }

  private flush() {
    const text = this.takeSegment()
    if (text && text !== this.lastProgress) {
      this.lastProgress = text
      this.send({ kind: 'progress', text, delegationId: this.current })
    }
  }

  chunk(part: UIMessageChunk) {
    if (part.type === 'data-injected-input') {
      this.flush()
      this.select(part.id ?? (part.data as { id: string }).id)
      return
    }
    if (part.type === 'tool-input-start' || part.type === 'tool-input-available') {
      this.flush()
      return
    }
    if (part.type !== 'text-start' && part.type !== 'text-delta' && part.type !== 'text-end') return
    if (Object.values(part.providerMetadata ?? {}).some((meta) => meta.parentToolCallId)) this.children.add(part.id)
    if (this.children.has(part.id)) return
    if (part.type === 'text-start') {
      if (hasSentMark(part)) this.sentIds.add(part.id)
      this.openSegments.set(part.id, '')
      return
    }
    if (part.type === 'text-delta') {
      this.openSegments.set(part.id, (this.openSegments.get(part.id) ?? '') + part.delta)
      return
    }
    const piece = this.openSegments.get(part.id) ?? ''
    this.openSegments.delete(part.id)
    if (isSupersededPart(part)) return
    if (this.sentIds.has(part.id)) {
      this.lastSent = piece
      if (this.sealedSegment) this.sealedSegment += '\n\n'
    }
    this.sealedSegment += piece
  }

  get delegationId() {
    return this.ids.at(-1)
  }

  finish(event: ChatTurnFinished) {
    const completed = event.status === 'completed'
    const result = completed
      ? this.takeSegment() || this.lastSent || 'The turn ended without a text reply.'
      : event.status === 'cancelled'
        ? 'Task cancelled.'
        : 'Task failed. ' + (event.error ?? '')
    const scope = this.ids.length > 1 ? ' (covers ' + this.ids.length + ' requests this turn)' : ''
    this.send({
      kind: completed ? 'result' : 'error',
      delegationId: this.delegationId,
      completedIds: this.ids.slice(0, -1),
      text: 'Agent final message: ' + result + scope,
    })
  }
}

export function watchTurns(
  chatId: number,
  mapping: Map<string, string>,
  send: (update: VoiceUpdate) => void,
  typed: (text: string, messageId: string) => void,
) {
  let closed = false
  const turns = new Map<
    string,
    { turn: VoiceTurn; reader: ReadableStreamDefaultReader<UIMessageChunk>; drained: Promise<void> }
  >()
  const attach = (status: ReturnType<typeof getChatTurnStatus>) => {
    if (status.chatId !== chatId || !status.turnId || turns.has(status.turnId)) return
    const stream = getChatTurnStream(chatId)
    if (!stream || stream.turnId !== status.turnId) return
    const reader = stream.subscribe().getReader()
    const turn = new VoiceTurn(mapping, status.turnId, send)
    const drained = (async () => {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        turn.chunk(value)
      }
    })().catch(() => undefined)
    turns.set(status.turnId, { turn, reader, drained })
  }
  const offStatus = onChatTurnStatus(attach)
  attach(getChatTurnStatus(chatId))
  const offFinish = onChatTurnFinished((event) => {
    if (event.chatId !== chatId) return
    const state = turns.get(event.turnId)
    if (!state) return
    turns.delete(event.turnId)
    void state.drained.then(() => {
      if (!closed) state.turn.finish(event)
    })
  })
  const offPending = subscribePendingInput((change) => {
    if (change.chatId !== chatId || change.reason !== 'requested') return
    const name = change.approval.toolName
    const what =
      name === 'AskUserQuestion' ? 'a question' : name === 'ExitPlanMode' ? 'a plan to review' : 'an approval request'
    send({
      kind: 'result',
      ongoing: true,
      text: 'Please check Chat for ' + what + '.',
      delegationId: turns.get(getChatTurnStatus(chatId).turnId ?? '')?.turn.delegationId,
    })
  })
  const offTyped = observeTypedInput(chatId, (message) => {
    const text = messageText(message)
    if (text) typed(text, message.id)
  })
  return () => {
    closed = true
    offStatus()
    offFinish()
    offPending()
    offTyped()
    for (const { reader } of turns.values()) void reader.cancel().catch(() => undefined)
    turns.clear()
  }
}
