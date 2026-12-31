// A reply cut down to what a workflow run's panel shows of a sub-agent: its
// text, one line per tool call, and the messages people sent it. What the tools
// returned is nearly all of a long reply's bytes and is not shown there, so it
// is not sent either.

import type { UIMessageChunk } from 'ai'
import { isSupersededPart } from '../../../../shared/superseded-part.js'
import { formatToolDescription } from '../../../../shared/tool-description.js'

interface AnyChunk {
  type?: string
  id?: string
  delta?: unknown
  toolCallId?: string
  toolName?: string
  input?: unknown
  preliminary?: boolean
  errorText?: unknown
  data?: { text?: unknown; notice?: unknown }
}

export function outlineToolCall(toolCallId: string | undefined, toolName: string | undefined, input: unknown): unknown {
  const description =
    typeof input === 'object' && input !== null ? formatToolDescription(input as Record<string, unknown>) : ''
  return { type: 'tool-input-available', toolCallId, toolName, description }
}

/** What the panel needs of a chunk; undefined when it shows nothing of it. */
export function outlineChunk(value: unknown): unknown {
  const chunk = value as AnyChunk
  switch (chunk.type) {
    case 'text-delta':
      return { type: chunk.type, id: chunk.id, delta: chunk.delta }
    case 'text-end':
      return isSupersededPart(chunk) ? chunk : undefined
    case 'tool-input-available':
      return outlineToolCall(chunk.toolCallId, chunk.toolName, chunk.input)
    case 'tool-output-available':
      // Output so far of a call that is still running.
      return chunk.preliminary ? undefined : { type: chunk.type, toolCallId: chunk.toolCallId }
    case 'tool-output-error':
    case 'tool-output-denied':
      return { type: 'tool-output-error', toolCallId: chunk.toolCallId }
    case 'data-injected-input':
      // An automated notice is not a steer anyone sent.
      return chunk.data?.notice !== true && typeof chunk.data?.text === 'string' && chunk.data.text
        ? { type: 'data-steer', data: { text: chunk.data.text } }
        : undefined
    case 'data-steer':
    case 'data-replaced':
    case 'error':
      return chunk
    default:
      return undefined
  }
}

export const outlineChunks = (chunks: readonly unknown[]): unknown[] =>
  chunks.map(outlineChunk).filter((chunk) => chunk !== undefined)

/** A live turn's chunks as the panel reads them. */
export function outlineStream(): TransformStream<UIMessageChunk, UIMessageChunk> {
  return new TransformStream({
    transform(chunk, controller) {
      const outline = outlineChunk(chunk)
      if (outline !== undefined) controller.enqueue(outline as UIMessageChunk)
    },
  })
}
