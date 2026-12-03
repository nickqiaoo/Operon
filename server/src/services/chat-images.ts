import type { UIMessageChunk } from 'ai'
import { putDataUrl } from './attachment-store.js'

/**
 * Screenshots and other images tools return sit inline in a message as base64,
 * and are most of a transcript's bytes. What a client reads carries a link to
 * the attachment store instead, and loads the picture when it is shown. The
 * stored message keeps its inline copy; the attachment is a copy of it, made the
 * first time it is asked for and shared by everything with the same bytes.
 */

/** Smaller ones stay inline: a link and its own request cost more than they do. */
const MIN_INLINE_CHARS = 4096

/** A link to the image, or null for anything that should stay as it is. */
function linkFor(dataUrl: string): string | null {
  if (dataUrl.length < MIN_INLINE_CHARS || !/^data:image\/[\w.+-]+;base64,/i.test(dataUrl)) return null
  try {
    return putDataUrl(dataUrl)?.url ?? null
  } catch (error) {
    // A full disk, say: the image then travels inline as before.
    console.warn('[chat-images] could not store an inline image:', error)
    return null
  }
}

function base64Image(mediaType: unknown, data: unknown): string | null {
  return typeof mediaType === 'string' && typeof data === 'string' ? linkFor(`data:${mediaType};base64,${data}`) : null
}

/** The value with its inline images replaced by links; the same object when it has none. */
function linkImages(value: unknown): unknown {
  if (typeof value === 'string') return linkFor(value) ?? value
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) {
    const next = value.map(linkImages)
    return next.some((item, i) => item !== value[i]) ? next : value
  }
  const record = value as Record<string, unknown>
  if (record.type === 'image') {
    // MCP: { type, data, mimeType }. Anthropic: { type, source: { type: 'base64', media_type, data } }.
    const url = base64Image(record.mimeType, record.data)
    if (url) {
      const { data: _data, ...rest } = record
      return { ...rest, url }
    }
    const source = record.source as Record<string, unknown> | null | undefined
    if (source?.type === 'base64') {
      const sourceUrl = base64Image(source.media_type, source.data)
      if (sourceUrl) {
        const { source: _source, ...rest } = record
        return { ...rest, url: sourceUrl }
      }
    }
  }
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    next[key] = linkImages(item)
    if (next[key] !== item) changed = true
  }
  return changed ? next : value
}

/** Outputs already gone through, so every subscriber of a turn shares one result. */
const linked = new WeakMap<object, unknown>()

function linkOutput(output: unknown): unknown {
  if (typeof output !== 'object' || output === null) return linkImages(output)
  const cached = linked.get(output)
  if (cached !== undefined) return cached
  const next = linkImages(output)
  linked.set(output, next)
  return next
}

function isToolPart(part: unknown): part is { type: string; output: unknown } {
  if (typeof part !== 'object' || part === null || !('output' in part)) return false
  const { type } = part as { type?: unknown }
  return typeof type === 'string' && (type === 'dynamic-tool' || type.startsWith('tool-'))
}

/** A stored message as a client reads it. */
export function linkMessageImages<T>(message: T): T {
  const parts = (message as { parts?: unknown } | null)?.parts
  if (!Array.isArray(parts)) return message
  let changed = false
  const next = parts.map((part: unknown) => {
    if (!isToolPart(part)) return part
    const output = linkImages(part.output)
    if (output === part.output) return part
    changed = true
    return { ...part, output }
  })
  return changed ? { ...message, parts: next } : message
}

/** A live turn's chunks as a client reads them. */
export function linkChunkImages(): TransformStream<UIMessageChunk, UIMessageChunk> {
  return new TransformStream({
    transform(chunk, controller) {
      if (chunk.type !== 'tool-output-available') {
        controller.enqueue(chunk)
        return
      }
      const output = linkOutput(chunk.output)
      controller.enqueue(output === chunk.output ? chunk : { ...chunk, output })
    },
  })
}
