import type { SessionOptions } from '../types.js'

/** Claude-compatible SDKs use flattened names and bake the list in at startup. */
export function sdkAllowedTools({ mcpAutoApprove, mcpServers }: SessionOptions): string[] {
  const names: string[] = []
  for (const { server, tools, mode } of mcpAutoApprove ?? []) {
    if (mode !== undefined || !Object.hasOwn(mcpServers ?? {}, server)) continue
    // Never let an exact name turn into a pattern or a different server.
    if (!/^[a-zA-Z0-9_-]+$/.test(server) || server.includes('__')) continue
    if (tools === '*') {
      names.push(`mcp__${server}`)
    } else if (Array.isArray(tools)) {
      for (const tool of tools) {
        if (/^[a-zA-Z0-9_.-]+$/.test(tool) && !tool.includes('__')) names.push(`mcp__${server}__${tool}`)
      }
    }
  }
  return names
}
