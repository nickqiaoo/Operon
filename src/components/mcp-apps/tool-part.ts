import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { record, type McpAppInfo } from '@shared/mcp-apps'
import {
  antigravityMcpCall,
  getToolDisplayName,
  unwrapToolEnvelope,
  type ToolPartLike,
} from '@shared/tool-rendering/toolName'
import { resultText } from '@/components/editor/components/TaskCreatedRenderer'

export type AppCallState = 'streaming' | 'running' | 'done'

export type AppToolPart = ToolPartLike & {
  output?: unknown
  result?: unknown
  resultProviderMetadata?: unknown
  toolCallId?: string
  state?: string
}
function nativeAppResult(part: AppToolPart) {
  return record(record(part.resultProviderMetadata)?.operon)?.mcpAppResult
}

export function matchApp(part: AppToolPart, apps?: McpAppInfo[], options: { live?: boolean } = {}) {
  const done = part.output !== undefined || part.result !== undefined || nativeAppResult(part) !== undefined
  let state: AppCallState
  if (done) state = 'done'
  else if (!options.live) return
  else if (part.state === 'input-streaming') state = 'streaming'
  else if (part.state === 'input-available') state = 'running'
  else return
  const raw = getToolDisplayName(part)
  const args = part.args ?? part.input ?? {}
  const { toolName, input } =
    raw === 'use_tool' ? unwrapToolEnvelope(raw, args) : (antigravityMcpCall(args) ?? { toolName: raw, input: args })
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
        state,
      })),
  )
  return matches.length === 1 ? matches[0] : undefined
}

/** A whole MCP result, possibly one layer down (the gateway's `result`, Codex's `output`). */
function callResult(value: unknown) {
  if (Array.isArray(value)) return { content: value }
  const result = record(value)
  return Array.isArray(result?.content) ? result : undefined
}

function jsonObject(value: unknown) {
  if (typeof value !== 'string') return record(value)
  try {
    return record(JSON.parse(value))
  } catch {
    return undefined
  }
}

/**
 * An ACP agent's result: every text block run together in `{ output, raw }`. An App reads the first
 * block as JSON, so take that JSON back out of the front and leave the rest as a second block.
 */
function joinedResult(raw: unknown): CallToolResult | undefined {
  const { output: text, raw: _raw, ...rest } = record(raw) ?? {}
  if (typeof text !== 'string' || Object.keys(rest).length) return
  const json = leadingJsonObject(text)
  if (!json) return { content: [{ type: 'text', text }] }
  const note = text.slice(json.text.length).trim()
  return {
    content: [{ type: 'text', text: json.text }, ...(note ? [{ type: 'text' as const, text: note }] : [])],
    structuredContent: json.value,
  }
}

function leadingJsonObject(text: string) {
  if (!text.startsWith('{')) return
  let depth = 0
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '\\') i++
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) {
      const json = text.slice(0, i + 1)
      const value = jsonObject(json)
      return value && { text: json, value }
    }
  }
}

export function appToolResult(part: AppToolPart): CallToolResult {
  const raw = nativeAppResult(part) ?? part.output ?? part.result
  const envelope = record(raw)
  const result = callResult(raw) ?? callResult(envelope?.result) ?? callResult(envelope?.output)
  // Codex serializes absent optional MCP fields as null. Keep content block boundaries.
  if (result) {
    const parsed = CallToolResultSchema.safeParse({
      ...result,
      _meta: result._meta ?? undefined,
      structuredContent: result.structuredContent ?? undefined,
    })
    if (parsed.success) return parsed.data
  }
  const joined = result ? undefined : joinedResult(raw)
  if (joined) return joined
  // Claude Code keeps only the tool's JSON: its structuredContent, or the text block MCP says
  // must mirror it. Rebuild the result so the app still receives structuredContent.
  const structured = result ? undefined : jsonObject(raw)
  if (structured)
    return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
  return { content: [{ type: 'text', text: resultText(part) }] }
}

/**
 * Where an App call goes instead of the conversation: its resource prefers fullscreen and the App
 * has a thread entrypoint (the right-side panel), as Codex shows fullscreen Apps in a side panel.
 */
export function panelEntry(apps: McpAppInfo[] | undefined, match: { id: string; uri: string }) {
  const app = apps?.find((a) => a.id === match.id)
  if (!app) return
  const modes = app.displayModes[match.uri]
  if (modes?.preferredDisplayMode !== 'fullscreen' || !modes.availableDisplayModes.includes('fullscreen')) return
  const entry = app.entrypoints.find((e) => e.type === 'thread')
  return entry ? { app, entry } : undefined
}
