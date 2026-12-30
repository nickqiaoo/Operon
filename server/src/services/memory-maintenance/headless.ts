import { randomUUID } from 'node:crypto'
import type { ModelMessage } from 'ai'
import { getSessionManager } from '../ai/state.js'
import { latestUserInput } from '../ai/message-utils.js'
import { runAgentTurn } from '../ai/agent-turn.js'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { subagentMode } from '../agents/subagent-mode.js'
import { resolveSessionMcp, type McpServerEntry } from '../mcp-config.js'
import { operonMcpApprovals } from '../mcp-approval.js'
import { createMaintenanceLogger } from './logger.js'
import { MAINTENANCE_ORIGIN } from './extraction-source.js'

const logger = createMaintenanceLogger('memory-headless')

export interface HeadlessRunParams {
  providerId: string
  cwd: string
  modelId?: string
  systemPrompt: string
  messages: ModelMessage[]
  signal?: AbortSignal
}

export interface MemoryToolCallRecord {
  toolName: string
  input: unknown
  ok: boolean
  error?: string
}

export interface HeadlessRunResult {
  /** Memory tool calls seen on the stream — for the run log only. Writes are counted from the database. */
  toolCalls: MemoryToolCallRecord[]
  finishReason: 'done' | 'error' | 'aborted'
  error?: string
}

// Providers name MCP tools differently — `mcp__memory__memory_upsert` (Claude),
// `memory_memory_upsert` (OpenCode), bare `memory_upsert` — so match the suffix.
// Only used to log the calls; writes are counted from the database by the
// extractor (see countRunWrites), never inferred from the stream.
const MEMORY_TOOL_PATTERN = /memory_(search|get|upsert|timeline)$/

function isMemoryTool(name: string | undefined): boolean {
  return !!name && MEMORY_TOOL_PATTERN.test(name)
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  return `${s.slice(0, max)}…[+${s.length - max} chars]`
}

function stringifyOutput(output: unknown): string {
  if (output == null) return ''
  if (typeof output === 'string') return output
  try {
    return JSON.stringify(output)
  } catch {
    return String(output)
  }
}

/**
 * Mark the memory server URL as the extractor's. The marker is the same for
 * every extractor session, so a provider that reuses one MCP connection across
 * sessions still sends it; which conversation is being read is looked up
 * server-side (extraction-source.ts).
 */
function withMaintenanceOrigin(server: McpServerEntry | undefined): McpServerEntry | undefined {
  if (!server || !('url' in server)) return server
  const sep = server.url.includes('?') ? '&' : '?'
  return { ...server, url: `${server.url}${sep}origin=${MAINTENANCE_ORIGIN}` }
}

/**
 * Run a headless LLM session that can call memory_* tools directly.
 *
 * The session is created via the shared SessionManager factory, so it goes
 * through the provider's normal session construction (including MCP tool
 * injection). It never writes to our `chat_history` table — we simply don't
 * pass a chatId and the session is disposed immediately after streaming.
 */
export async function runHeadlessMemoryAgent(params: HeadlessRunParams): Promise<HeadlessRunResult> {
  const manager = getSessionManager()

  // Standalone sessions get no MCP servers on their own (only chats inject them), so hand over
  // the one this run is about. Just `memory`: the extractor has no use for the browser, tasks…
  const mounts = resolveSessionMcp(params.providerId, { vectorMemory: true })
  const memory = mounts?.servers.memory
  const memoryServer = withMaintenanceOrigin(memory)
  const mcpAutoApprove =
    memory && operonMcpApprovals(params.providerId, { servers: { memory }, builtins: mounts.builtins })
  const session = await manager.createStandaloneSession(params.providerId, {
    cwd: params.cwd,
    model: params.modelId,
    // Nobody is there to approve a tool call: each provider's own non-interactive mode. (An
    // invented id falls back to the provider's ask-first mode, and the run hangs.)
    mode: subagentMode(params.providerId),
    ...(memoryServer ? { mcpServers: { memory: memoryServer }, mcpAutoApprove } : {}),
    // The extraction prompt rides as session instructions — providers ignore
    // system-role messages in `messages`.
    instructions: params.systemPrompt,
    ...(params.providerId === 'custom' ? { operon: { standingPrompts: false as const } } : {}),
  })

  const toolCalls: MemoryToolCallRecord[] = []
  const pendingCalls = new Map<string, MemoryToolCallRecord>()
  let finishReason: HeadlessRunResult['finishReason'] = 'done'
  let errorMessage: string | undefined
  let textBuffer = ''
  let reasoningBuffer = ''

  // Tool telemetry from the raw parts as they stream; the assembled reply is not needed.
  const observe = (part: RuntimeStreamPart): void => {
    switch (part.type) {
      case 'text-delta': {
        const p = part as unknown as { text?: string; delta?: string }
        const chunk = p.text ?? p.delta ?? ''
        if (chunk) textBuffer += chunk
        break
      }

      case 'reasoning-delta': {
        const p = part as unknown as { text?: string; delta?: string }
        const chunk = p.text ?? p.delta ?? ''
        if (chunk) reasoningBuffer += chunk
        break
      }

      case 'tool-call': {
        const p = part as unknown as {
          toolName?: string
          toolCallId?: string
          input?: unknown
          args?: unknown
        }
        const name = p.toolName
        if (!isMemoryTool(name)) break
        const id = p.toolCallId ?? randomUUID()
        const input = p.input ?? p.args
        const record: MemoryToolCallRecord = { toolName: name!, input, ok: true }
        toolCalls.push(record)
        pendingCalls.set(id, record)
        logger.info(`tool-call ${name} ${truncate(JSON.stringify(input ?? {}), 400)}`)
        break
      }

      case 'tool-result': {
        const p = part as unknown as {
          toolCallId?: string
          toolName?: string
          output?: unknown
          error?: unknown
        }
        const id = p.toolCallId
        const record = id ? pendingCalls.get(id) : undefined
        if (!record) break
        const err = p.error instanceof Error ? p.error.message : typeof p.error === 'string' ? p.error : undefined
        if (err) {
          record.ok = false
          record.error = err
          logger.warn(`tool-result ${record.toolName} error: ${err}`)
        } else {
          logger.info(`tool-result ${record.toolName} ok ${truncate(stringifyOutput(p.output), 300)}`)
        }
        if (id) pendingCalls.delete(id)
        break
      }

      case 'tool-error': {
        const p = part as unknown as { toolCallId?: string; error?: unknown }
        const record = p.toolCallId ? pendingCalls.get(p.toolCallId) : undefined
        if (!record) break
        record.ok = false
        record.error = p.error instanceof Error ? p.error.message : typeof p.error === 'string' ? p.error : 'tool error'
        logger.warn(`tool-error ${record.toolName}: ${record.error}`)
        if (p.toolCallId) pendingCalls.delete(p.toolCallId)
        break
      }

      case 'error': {
        const p = part as unknown as { error?: unknown }
        errorMessage =
          p.error instanceof Error ? p.error.message : typeof p.error === 'string' ? p.error : 'unknown stream error'
        finishReason = 'error'
        break
      }

      default:
        break
    }
  }

  try {
    // Same shared turn core as chat/workflow.
    const { error } = await runAgentTurn(session, {
      requestId: randomUUID(),
      input: latestUserInput(params.messages),
      signal: params.signal ?? new AbortController().signal,
      assistantMessageId: randomUUID(),
      originalMessages: [],
      onPart: observe,
    }).done
    if (error !== undefined && !errorMessage) {
      finishReason = 'error'
      errorMessage = error instanceof Error ? error.message : String(error)
    }
    if (params.signal?.aborted) finishReason = 'aborted'
  } catch (err) {
    finishReason = params.signal?.aborted ? 'aborted' : 'error'
    errorMessage = err instanceof Error ? err.message : String(err)
  } finally {
    await session.close().catch(() => {})
  }

  if (reasoningBuffer.trim()) {
    logger.info(`reasoning: ${truncate(reasoningBuffer.trim(), 800)}`)
  }
  if (textBuffer.trim()) {
    logger.info(`assistant: ${truncate(textBuffer.trim(), 1200)}`)
  } else if (toolCalls.length === 0 && finishReason === 'done') {
    logger.info('assistant: <no text, no tool calls>')
  }
  if (errorMessage) {
    logger.warn(`finish=${finishReason} error=${errorMessage}`)
  }

  return {
    toolCalls,
    finishReason,
    error: errorMessage,
  }
}
