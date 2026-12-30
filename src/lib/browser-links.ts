import type { UIMessage } from 'ai'
import { createContext } from 'react'
import { unwrapToolEnvelope } from '@shared/tool-rendering/toolName'

export const ReplyBrowserUrls = createContext<ReadonlySet<string> | undefined>(undefined)

export function webUrl(value: string): string | undefined {
  if (/^https?:\/\//i.test(value) && URL.canParse(value)) return new URL(value).href
}

export function browserLinkUrl(href: string): string | undefined {
  const prefix = '#operon-browser:'
  if (href.startsWith(prefix)) return webUrl(href.slice(prefix.length))
}

/** `operonrepl` is what the server was called before; saved replies still say it. */
const BROWSER_TOOLS = new Set(['mcp__operon_cua_repl__js', 'mcp__operonrepl__js'])

// Older replies used plain URLs. Only infer a destination for a literal URL
// explicitly shown by a completed Operon browser call in this same reply.
export function shownBrowserUrls(parts: UIMessage['parts']) {
  let urls: Set<string> | undefined
  for (const part of parts) {
    if (part.type !== 'dynamic-tool' || part.state !== 'output-available') continue
    if (!part.input || typeof part.input !== 'object') continue
    const { toolName, input } = unwrapToolEnvelope(part.toolName, part.input as Record<string, unknown>)
    if (!BROWSER_TOOLS.has(toolName) || typeof input.code !== 'string') continue
    const calls =
      /cua\.createBrowserTab\(\s*["']iab["']\s*,\s*["']([^"'\s]+)["']\s*,\s*\{\s*visible:\s*true\s*,?\s*\}\s*\)/g
    for (const match of input.code.matchAll(calls)) {
      const url = webUrl(match[1])
      if (url) (urls ??= new Set()).add(url)
    }
  }
  return urls
}
