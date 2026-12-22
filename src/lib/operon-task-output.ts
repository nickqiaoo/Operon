import type { OperonOutputPage } from '@/components/editor/agent/agentControl'

const MAX_BYTES = 16 * 1024

/** Store text and its continuation together in the per-session query cache.
 * If the reader fell behind by more than a screen, get the latest window. */
export async function readTaskTail(
  fetch: (cursor?: string) => Promise<OperonOutputPage>,
  previous?: OperonOutputPage,
): Promise<OperonOutputPage> {
  const page = await fetch(previous?.nextCursor)
  if (page.hasMore) return fetch()
  if (page.replace || !previous) return page
  if (!page.output) return { ...page, output: previous.output }
  const bytes = new TextEncoder().encode(previous.output + page.output)
  let start = Math.max(0, bytes.length - MAX_BYTES)
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return { ...page, output: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(start)) }
}
