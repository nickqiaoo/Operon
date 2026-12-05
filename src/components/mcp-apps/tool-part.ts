import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { record, type McpAppInfo } from '@shared/mcp-apps'
import { getToolDisplayName, unwrapToolEnvelope, type ToolPartLike } from '@shared/tool-rendering/toolName'
import { resultText } from '@/components/editor/components/TaskCreatedRenderer'

export type AppToolPart = ToolPartLike & {
  output?: unknown
  result?: unknown
  resultProviderMetadata?: unknown
  toolCallId?: string
}
function nativeAppResult(part: AppToolPart) {
  return record(record(part.resultProviderMetadata)?.operon)?.mcpAppResult
}

export function matchApp(part: AppToolPart, apps?: McpAppInfo[]) {
  if (part.output === undefined && part.result === undefined && nativeAppResult(part) === undefined) return
  const raw = getToolDisplayName(part)
  const args = part.args ?? part.input ?? {}
  const { toolName, input } = raw === 'use_tool' ? unwrapToolEnvelope(raw, args) : { toolName: raw, input: args }
  const matches = (apps ?? []).flatMap((app) =>
    app.tools
      .filter(
        (tool) =>
          toolName === tool.qualifiedName ||
          toolName === `mcp__${app.mount}__${tool.name}` ||
          toolName === `${app.mount}_${tool.name}`,
      )
      .map((tool) => ({
        id: app.id,
        name: tool.name,
        uri: tool.uri,
        // Codex wraps MCP arguments with the mount and tool identifiers.
        input: input.server === app.mount && input.tool === tool.name ? (record(input.arguments) ?? input) : input,
      })),
  )
  return matches.length === 1 ? matches[0] : undefined
}

export function appToolResult(part: AppToolPart): CallToolResult {
  const raw = nativeAppResult(part) ?? part.output ?? part.result
  const envelope = record(raw)
  const payload = envelope?.content ? raw : (envelope?.result ?? envelope?.output ?? raw)
  const result = Array.isArray(payload) ? { content: payload } : record(payload)
  // Codex serializes absent optional MCP fields as null. Keep content block boundaries.
  if (Array.isArray(result?.content)) {
    const parsed = CallToolResultSchema.safeParse({
      ...result,
      _meta: result._meta ?? undefined,
      structuredContent: result.structuredContent ?? undefined,
    })
    if (parsed.success) return parsed.data
  }
  return { content: [{ type: 'text', text: resultText(part) }] }
}
