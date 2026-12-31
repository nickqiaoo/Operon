import { Chat } from '@ai-sdk/react'
import type { ChatInit, UIMessage, UIMessageChunk } from 'ai'
import { REPLY_PARTS_CHUNK, type ReplyParts } from '@shared/reply-parts'
import { isSettledPart } from '@shared/settled-part'
import { stripSupersededParts } from '@shared/superseded-part'
import { shallow } from 'zustand/shallow'

type Part = UIMessage['parts'][number]

/** Reads parts of a saved message by position. Leaves out the ones it does not have. */
export type LoadParts = (
  messageId: string,
  positions: number[],
) => Promise<Array<{ position: number; part: UIMessage['parts'][number] }>>

/** The steps of a running reply that its stream does not bring. */
interface HeldReply {
  messageId: string
  metadata: UIMessage['metadata']
  /** By position. Where the stream has the step, an older copy to show until it arrives, if there is one. */
  parts: Array<Part | undefined>
  /** Where the stream's first steps go. The ones after them are new. */
  positions: number[]
  /** Position of each tool call, for one the stream brings again because it changed. */
  tools: Map<string, number>
  /** The SDK's own message for the stream: only what the stream brought. */
  streamed?: UIMessage
}

const readReplyParts = (chunk: UIMessageChunk): ReplyParts | undefined =>
  chunk.type === REPLY_PARTS_CHUNK ? ((chunk as { data: unknown }).data as ReplyParts) : undefined

/** Drops an older copy of the reply that is not the last message (a steer was sent after it). */
const withoutStaleCopy = (messages: UIMessage[], messageId: string): UIMessage[] => {
  const index = messages.findIndex((message) => message.id === messageId)
  if (index === -1 || index === messages.length - 1) return messages
  return messages.filter((message) => message.id !== messageId)
}

function joinParts({ parts, positions, tools }: HeldReply, streamed: Part[]): Part[] {
  const joined = [...parts]
  streamed.forEach((part, i) => {
    const position = i < positions.length ? positions[i] : 'toolCallId' in part ? tools.get(part.toolCallId) : undefined
    if (position === undefined) joined.push(part)
    else joined[position] = part
  })
  return joined.filter((part): part is Part => part !== undefined)
}

/**
 * A chat that can join a running turn without replaying it.
 *
 * The SDK rebuilds a resumed reply from nothing, so a long turn used to be sent
 * and drawn again from its first step each time the chat was opened. The node now
 * streams only the steps history does not have in their final form; the others are
 * here already or read from history, and are put back in as the SDK writes the
 * message. Everything that reads `messages` sees the whole reply throughout.
 */
export class ReplyChat extends Chat<UIMessage> {
  private held?: HeldReply
  private copies = new WeakMap<Part, Part>()

  constructor(init: ChatInit<UIMessage>) {
    super(init)
    const { state } = this
    // Every write of a streamed message goes through one of these two.
    const { pushMessage } = state
    state.pushMessage = (message) => pushMessage(this.joined(message))
    state.replaceMessage = (index, message) => {
      const joined = this.joined(message)
      const copy = { ...joined, parts: joined.parts.map(this.copyOf) }
      state.messages = state.messages.map((current, i) => (i === index ? copy : current))
    }
  }

  /**
   * A copy of a part the SDK goes on changing in place: the last one made of it
   * for as long as nothing changed. The SDK's own write copies every part each
   * time, so each chunk drew every step of the reply again, hundreds in a long turn.
   */
  private copyOf = (part: Part): Part => {
    const last = this.copies.get(part)
    if (last && shallow(last, part)) return last
    const copy = { ...part }
    this.copies.set(part, copy)
    return copy
  }

  /**
   * The stream of a resumed reply, as the SDK should read it.
   *
   * `loadParts` reads steps from history; it is asked only once the stream is
   * open, so a step finished in between is in one or the other. `openWhole`
   * opens the stream with every step, for when history lacks one.
   */
  follow(
    source: ReadableStream<UIMessageChunk>,
    options: { loadParts: LoadParts; openWhole: () => Promise<ReadableStream<UIMessageChunk> | null> },
  ): ReadableStream<UIMessageChunk> {
    let reader = source.getReader()
    let opened = false
    let cancelled = false

    /** The first chunk of the reply itself. */
    const open = async (): Promise<UIMessageChunk | undefined> => {
      const { value: first } = await reader.read()
      const sent = first && readReplyParts(first)
      const held = sent?.messageId
        ? await this.hold({ ...sent, messageId: sent.messageId }, options.loadParts)
        : undefined
      let next = first
      if (sent?.messageId && !held) {
        await reader.cancel()
        const whole = cancelled ? null : await options.openWhole()
        if (!whole) return undefined
        reader = whole.getReader()
        next = (await reader.read()).value
      } else if (sent) {
        next = (await reader.read()).value
      }
      // A stream given up on meanwhile must not touch what its successor set.
      if (cancelled) {
        await reader.cancel()
        return undefined
      }
      this.held = held
      if (next?.type === 'start' && next.messageId) {
        const messages = withoutStaleCopy(this.messages, next.messageId)
        if (messages !== this.messages) this.messages = messages
      }
      return next
    }

    return new ReadableStream<UIMessageChunk>({
      pull: async (controller) => {
        const chunk = opened
          ? (await reader.read()).value
          : await open().catch((error: unknown) => {
              // Failing this stream does not close the one it reads.
              void reader.cancel().catch(() => {})
              throw error
            })
        opened = true
        if (cancelled) return
        if (chunk) controller.enqueue(chunk)
        else controller.close()
      },
      cancel: (reason) => {
        cancelled = true
        return reader.cancel(reason)
      },
    })
  }

  /** Every step the stream leaves out, from the screen or else from history. Undefined when one is in neither. */
  private async hold(
    { messageId, count, sent }: ReplyParts & { messageId: string },
    loadParts: LoadParts,
  ): Promise<HeldReply | undefined> {
    const shown = this.messages.find((message) => message.id === messageId)
    const own = shown ? stripSupersededParts(shown).parts : []
    const parts = Array.from({ length: count }, (_, position): Part | undefined => own[position])
    const streamed = new Set(sent)
    const missing = new Set<number>()
    parts.forEach((part, position) => {
      if (!streamed.has(position) && !(part && isSettledPart(part))) missing.add(position)
    })
    if (missing.size > 0) {
      for (const { position, part } of await loadParts(messageId, [...missing])) {
        if (missing.delete(position)) parts[position] = part
      }
      if (missing.size > 0) return undefined
    }
    const tools = new Map<string, number>()
    parts.forEach((part, position) => {
      if (part && 'toolCallId' in part) tools.set(part.toolCallId, position)
    })
    return { messageId, metadata: shown?.metadata, parts, positions: sent, tools }
  }

  private joined(message: UIMessage): UIMessage {
    const { held } = this
    if (!held || message.id !== held.messageId) return message
    // The stream's message first arrives empty and stays the same object. Any other
    // write of the reply (an approval answered here) is of the whole one already.
    if (!held.streamed && message.parts.length === 0) held.streamed = message
    if (message !== held.streamed) return message
    return {
      ...message,
      metadata: mergeMetadata(held.metadata, message.metadata),
      parts: joinParts(held, message.parts),
    }
  }
}

const mergeMetadata = (saved: unknown, streamed: unknown): unknown =>
  saved && streamed ? { ...saved, ...streamed } : (streamed ?? saved)
