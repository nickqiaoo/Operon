import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { AcpSteering } from './types.js'

type SessionUpdate = acp.SessionNotification['update']

export interface SteeredInput {
  /** The caller's id for the message. */
  id: string
  text: string
}

/**
 * Works out where in the stream the model read a steered message.
 *
 * ACP agents say when they *accept* one, never when the model sees it — that is
 * the first model request made after acceptance. A request already in flight (or
 * streaming) was built without the message, so the marker waits for that response
 * to end and goes ahead of whatever the next one produces. A message the turn ends
 * without reading gets no marker: the host still lists it under the prompt.
 *
 * Where a response ends: at the tool calls it makes, or at whatever signal the
 * agent gives for it (see `AcpSteering`) when it makes none.
 */
export class SteerReadTracker {
  private pending: Array<SteeredInput & { ready: boolean }> = []
  /** `requested`: a model request is out, nothing back yet. `idle`: between responses (tools running). */
  private model: 'requested' | 'streaming' | 'idle' = 'requested'
  /** Anything at all came back in this turn; before that a usage report is about the last one. */
  private started = false
  private responseId: string | undefined

  constructor(private readonly signals: Pick<AcpSteering, 'responseId' | 'usageEndsResponse'>) {}

  /** Call as it is sent: the agent may act on it before its answer is handled. */
  accept(input: SteeredInput): void {
    this.pending.push({ ...input, ready: this.model === 'idle' })
  }

  /** The agent did not take it after all. */
  forget(id: string): void {
    this.pending = this.pending.filter((input) => input.id !== id)
  }

  /** Messages the model had read by the time it produced `update`. Call before mapping the update. */
  before(update: SessionUpdate, meta: Record<string, unknown> | undefined): SteeredInput[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const read = this.nextResponse(meta)
        this.model = 'streaming'
        this.started = true
        return [...read, ...this.takeReady()]
      }
      case 'tool_call': {
        // A response that went straight to tools: it read what was waiting for it.
        const read = this.nextResponse(meta)
        if (this.model === 'requested') read.push(...this.takeReady())
        this.markReady()
        this.started = true
        return read
      }
      case 'usage_update':
        if (!this.signals.usageEndsResponse || !this.started || this.model === 'idle') return []
        return this.endResponse()
      default:
        return []
    }
  }

  /** Call after mapping: with its last tool call settled, the agent goes back to the model. */
  after(update: SessionUpdate, toolsRunning: boolean): void {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return
    if (this.model === 'idle' && !toolsRunning) this.model = 'requested'
  }

  /** Where the agent numbers its responses, a new number ends the one that was streaming. */
  private nextResponse(meta: Record<string, unknown> | undefined): SteeredInput[] {
    const id = this.signals.responseId?.(meta)
    if (id === undefined || id === this.responseId) return []
    this.responseId = id
    if (this.model !== 'streaming') return []
    const read = this.endResponse()
    this.model = 'requested'
    return read
  }

  private endResponse(): SteeredInput[] {
    const read = this.takeReady()
    this.markReady()
    return read
  }

  private markReady(): void {
    for (const input of this.pending) input.ready = true
    this.model = 'idle'
  }

  private takeReady(): SteeredInput[] {
    const read = this.pending.filter((input) => input.ready)
    this.pending = this.pending.filter((input) => !input.ready)
    return read.map(({ id, text }) => ({ id, text }))
  }
}
