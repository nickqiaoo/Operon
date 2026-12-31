// The reply a turn stream has produced so far, kept as the shortest UI chunk
// sequence that rebuilds it.
//
// A viewer that attaches mid-turn needs the reply as it stands, then the chunks
// that follow. It cannot be handed the assembled `UIMessage`: the AI SDK keys
// every later delta by the stream id of the part it extends (`text-delta { id }`),
// and a `UIMessage`'s parts do not record those ids, so the next delta would
// have nowhere to go. A chunk sequence keeps them. Folded as chunks arrive, it
// stays about the size of the reply itself:
//
//   - the deltas of one text / reasoning / tool-input part collapse into one, at
//     the position of the part's first delta (the part stays open if it is);
//   - a preliminary tool output is dropped once a later output of that call
//     replaces it (the SDK keeps only the latest);
//   - a data part with an id replaces the earlier one in place (the SDK updates
//     the part it already has).
//
// Everything else is kept as it came, in order. The head is never dropped: the
// SDK rejects a delta whose part it never saw start, and needs `start` to know
// which message it is rebuilding.

import type { UIMessageChunk } from 'ai'
import { isSupersededPart } from '../../../../shared/superseded-part.js'

type Field = 'delta' | 'inputTextDelta'

/** What a chunk folds into, if it is a delta. */
function deltaTarget(chunk: UIMessageChunk): { key: string; field: Field } | undefined {
  switch (chunk.type) {
    case 'text-delta':
      return { key: `text:${chunk.id}`, field: 'delta' }
    case 'reasoning-delta':
      return { key: `reasoning:${chunk.id}`, field: 'delta' }
    case 'tool-input-delta':
      return { key: `tool:${chunk.toolCallId}`, field: 'inputTextDelta' }
    default:
      return undefined
  }
}

/** The part a chunk opens or closes, ending any fold into it. */
function boundaryKey(chunk: UIMessageChunk): string | undefined {
  switch (chunk.type) {
    case 'text-start':
    case 'text-end':
      return `text:${chunk.id}`
    case 'reasoning-start':
    case 'reasoning-end':
      return `reasoning:${chunk.id}`
    case 'tool-input-start':
    case 'tool-input-available':
    case 'tool-input-error':
      return `tool:${chunk.toolCallId}`
    default:
      return undefined
  }
}

function isToolOutput(
  chunk: UIMessageChunk,
): chunk is Extract<UIMessageChunk, { type: 'tool-output-available' | 'tool-output-error' | 'tool-output-denied' }> {
  return (
    chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error' || chunk.type === 'tool-output-denied'
  )
}

/** A persistent data part (`data-*` with an id): the SDK replaces it by type + id. */
function dataPartKey(chunk: UIMessageChunk): string | undefined {
  if (!chunk.type.startsWith('data-')) return undefined
  const { id, transient } = chunk as { id?: unknown; transient?: unknown }
  if (typeof id !== 'string' || transient === true) return undefined
  return `${chunk.type}:${id}`
}

type Mutable = Record<string, unknown>

/** One part of the assembled message, as the chunks kept for it. */
interface FoldedPart {
  /** Indices into `slots`. */
  slots: number[]
  /** A text or reasoning part whose end has not come. */
  open: boolean
  /** A step boundary. The SDK looks for a tool call within the current step first, so a reader needs all of them. */
  boundary: boolean
}

export class ChunkFold {
  /** Folded chunks in stream order; null where a chunk was superseded. Owned copies — never shared out. */
  private slots: Array<UIMessageChunk | null> = []
  /** The part each slot belongs to; -1 for a chunk about the message as a whole. */
  private slotParts: number[] = []
  /** The parts these chunks build, in the order the SDK adds them to the message. */
  private parts: FoldedPart[] = []
  private openDeltas = new Map<string, number>()
  private preliminaryOutputs = new Map<string, number>()
  private dataParts = new Map<string, number>()
  private openBlocks = new Map<string, number>()
  private toolParts = new Map<string, number>()
  private approvals = new Map<string, number>()
  private stepStart = -1
  /** A retry took parts back, so positions counted here no longer match those saved earlier. */
  private retracted = false

  /** Add the next chunk. Returns the part it belongs to, -1 for the message as a whole. */
  add(chunk: UIMessageChunk): number {
    const part = this.partOf(chunk)
    const delta = deltaTarget(chunk)
    if (delta) {
      const piece = (chunk as Mutable)[delta.field]
      const index = this.openDeltas.get(delta.key)
      if (index !== undefined && typeof piece === 'string') {
        const slot = this.slots[index] as Mutable
        slot[delta.field] = `${slot[delta.field] as string}${piece}`
        // The SDK keeps the latest provider metadata a delta carries.
        const providerMetadata = (chunk as Mutable).providerMetadata
        if (providerMetadata != null) slot.providerMetadata = providerMetadata
        return part
      }
      this.openDeltas.set(delta.key, this.slots.length)
      this.push(chunk, part)
      return part
    }

    const boundary = boundaryKey(chunk)
    if (boundary) this.openDeltas.delete(boundary)

    if ((chunk.type === 'text-end' || chunk.type === 'reasoning-end') && isSupersededPart(chunk)) {
      if (part !== -1) {
        for (const slot of this.parts[part]!.slots) this.slots[slot] = null
        this.retracted = true
      }
      return part
    }

    if (isToolOutput(chunk)) {
      const earlier = this.preliminaryOutputs.get(chunk.toolCallId)
      if (earlier !== undefined) this.slots[earlier] = null
      if (chunk.type === 'tool-output-available' && chunk.preliminary === true) {
        this.preliminaryOutputs.set(chunk.toolCallId, this.slots.length)
      } else {
        this.preliminaryOutputs.delete(chunk.toolCallId)
      }
    }

    const dataKey = dataPartKey(chunk)
    if (dataKey) {
      const index = this.dataParts.get(dataKey)
      if (index !== undefined) {
        this.slots[index] = { ...chunk }
        return part
      }
      this.dataParts.set(dataKey, this.slots.length)
    }

    this.push(chunk, part)
    return part
  }

  private push(chunk: UIMessageChunk, part: number): void {
    if (part !== -1) this.parts[part]!.slots.push(this.slots.length)
    this.slots.push({ ...chunk })
    this.slotParts.push(part)
  }

  private newPart(kind: Partial<Pick<FoldedPart, 'open' | 'boundary'>> = {}): number {
    return this.parts.push({ slots: [], open: false, boundary: false, ...kind }) - 1
  }

  /**
   * The part of the message a chunk changes, opened if the chunk is the one that
   * adds it. The same rules as the SDK's `processUIMessageStream`: that is what
   * makes a position here the position in the saved message.
   */
  private partOf(chunk: UIMessageChunk): number {
    switch (chunk.type) {
      case 'text-start':
      case 'reasoning-start': {
        const part = this.newPart({ open: true })
        this.openBlocks.set(boundaryKey(chunk)!, part)
        return part
      }
      case 'text-delta':
      case 'reasoning-delta':
        return this.openBlocks.get(deltaTarget(chunk)!.key) ?? -1
      case 'text-end':
      case 'reasoning-end': {
        const key = boundaryKey(chunk)!
        const part = this.openBlocks.get(key) ?? -1
        if (part !== -1) this.parts[part]!.open = false
        this.openBlocks.delete(key)
        return part
      }
      case 'start-step':
        this.stepStart = this.newPart({ boundary: true })
        return this.stepStart
      case 'tool-input-start':
      case 'tool-input-available':
      case 'tool-input-error': {
        // Another call under an id already used in an earlier step is a part of its own.
        const known = this.toolParts.get(chunk.toolCallId)
        if (known !== undefined && known > this.stepStart) return known
        const part = this.newPart()
        this.toolParts.set(chunk.toolCallId, part)
        return part
      }
      case 'tool-approval-request': {
        const part = this.toolParts.get(chunk.toolCallId) ?? -1
        if (part !== -1) this.approvals.set(chunk.approvalId, part)
        return part
      }
      case 'tool-approval-response':
        return this.approvals.get(chunk.approvalId) ?? -1
      case 'tool-input-delta':
      case 'tool-output-available':
      case 'tool-output-error':
      case 'tool-output-denied':
        return this.toolParts.get(chunk.toolCallId) ?? -1
      case 'file':
      case 'reasoning-file':
      case 'source-url':
      case 'source-document':
      case 'custom':
        return this.newPart()
      default: {
        if (!chunk.type.startsWith('data-') || (chunk as { transient?: unknown }).transient === true) return -1
        const key = dataPartKey(chunk)
        const slot = key === undefined ? undefined : this.dataParts.get(key)
        return slot === undefined ? this.newPart() : this.slotParts[slot]!
      }
    }
  }

  /** How many parts the reply has. */
  get partCount(): number {
    return this.retracted
      ? this.parts.filter((part) => part.slots.some((slot) => this.slots[slot])).length
      : this.parts.length
  }

  /**
   * The parts a reader may take from the saved message instead: `isSaved` says
   * whether a position is there in its final form. None once a retry took a part
   * back, which moved every position after it.
   */
  savedParts(isSaved: (position: number) => boolean): Set<number> {
    const saved = new Set<number>()
    if (this.retracted) return saved
    this.parts.forEach((part, position) => {
      if (!part.boundary && !part.open && isSaved(position)) saved.add(position)
    })
    return saved
  }

  /**
   * The folded sequence, as copies: an open fold keeps growing after this
   * returns, and a reader still holding the copy must not see text it will
   * also receive as a later delta.
   */
  chunks(without?: ReadonlySet<number>): UIMessageChunk[] {
    const out: UIMessageChunk[] = []
    this.slots.forEach((slot, index) => {
      if (slot && !without?.has(this.slotParts[index]!)) out.push({ ...slot })
    })
    return out
  }

  /** One part's chunks, as copies. */
  partChunks(part: number): UIMessageChunk[] {
    return this.parts[part]!.slots.flatMap((slot) => {
      const chunk = this.slots[slot]
      return chunk ? [{ ...chunk }] : []
    })
  }
}
