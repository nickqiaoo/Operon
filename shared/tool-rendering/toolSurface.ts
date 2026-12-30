/**
 * What an `operon_cua_repl` call acted on, and the MCP result it came back in.
 * The packages report it as `codex/toolSurface` in the result's `_meta`; agents
 * that drop `_meta` leave a call with no surface.
 */

export type ToolSurface = { kind: 'app'; appId: string } | { kind: 'browser'; chrome: boolean; url?: string }

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** The MCP result in a tool part's output. Codex wraps it in the call it belongs to. */
export function mcpResultOf(output: unknown): Record<string, unknown> | undefined {
  const outer = asRecord(output)
  const inner = typeof outer?.server === 'string' && typeof outer.tool === 'string' ? asRecord(outer.result) : undefined
  return Array.isArray(inner?.content) ? inner : outer
}

export function toolSurfaceOf(output: unknown): ToolSurface | undefined {
  const meta = asRecord(mcpResultOf(output)?._meta)
  const surface = asRecord(meta?.['codex/toolSurface'])
  if (surface?.kind === 'computerUse') {
    const appId = asRecord(surface.app)?.appId
    return typeof appId === 'string' && appId ? { kind: 'app', appId } : undefined
  }
  if (surface?.kind === 'browserUse') {
    const url = asRecord(meta?.browser_use)?.url
    return { kind: 'browser', chrome: surface.backend === 'chrome', ...(typeof url === 'string' ? { url } : {}) }
  }
  return undefined
}

const INLINE_DATA = /(data:[a-z]+\/[a-z0-9.+-]+;base64,)[A-Za-z0-9+/=]{200,}/giu

/** A tool part's data as JSON to read, with inline images cut down to their size. */
export function readableJson(value: unknown): string {
  const json = JSON.stringify(
    value,
    (key, item: unknown) => {
      if (typeof item !== 'string') return item
      // MCP image blocks carry bare base64 under `data`.
      if (key === 'data' && item.length > 200 && /^[A-Za-z0-9+/=]+$/u.test(item)) return sizeNote(item.length)
      return item.replace(INLINE_DATA, (match, head: string) => head + sizeNote(match.length - head.length))
    },
    2,
  )
  return json ?? String(value)
}

const sizeNote = (base64Length: number): string => `… (${Math.max(1, Math.round((base64Length * 0.75) / 1024))} KB)`
