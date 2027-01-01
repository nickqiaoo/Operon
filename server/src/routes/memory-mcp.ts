/**
 * Memory MCP Server.
 *
 * Exposes the memory agent tools as a standalone MCP server the agent runtime
 * connects to via mcp-config.ts. Tool names, descriptions, and JSON schemas come from
 * services/memory/operations.ts. Transport is the official MCP SDK Streamable HTTP
 * (see ./mcp-http.ts) — strict clients (Codex's rmcp) require its SSE framing.
 *
 * Mounted at /api/memory-mcp in app.ts. Only the memory extractor's sessions
 * get it; chats don't (see services/memory/in-chats.ts).
 */

import { Hono, type Context } from 'hono'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { MemoryService, type MemoryEngine } from '../services/memory/index.js'
import { MEMORY_MCP_TOOLS, dispatchMemoryTool, type MemoryToolContext } from '../services/memory/operations.js'
import { createRuntimeLogger } from '@operon/agent-runtime'
import { MAINTENANCE_ORIGIN, getExtraction } from '../services/memory-maintenance/extraction-source.js'
import { chatMemorySource, chatOfMemorySource } from '../services/memory/types.js'
import { findMcpCallerChat } from './mcp-caller.js'
import { serveMcpOverHono, withCodexElicitationFallback } from './mcp-http.js'

const logger = createRuntimeLogger('memory-mcp')

function buildMemoryMcpServer(caller: MemoryCaller): Server {
  const server = new Server({ name: 'memory', version: '1.0.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MEMORY_MCP_TOOLS as Tool[],
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params

    let engine
    try {
      engine = MemoryService.getInstance().getEngine()
    } catch {
      return { content: [{ type: 'text', text: 'Memory service not available.' }] }
    }

    if (!MEMORY_MCP_TOOLS.find((t) => t.name === name)) {
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true }
    }

    try {
      const ctx: MemoryToolContext = { ...caller, project: projectOf(engine, caller) }
      const text = await dispatchMemoryTool(engine, name, args ?? {}, ctx)
      return { content: [{ type: 'text', text }] }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error(`tools/call error for ${name}: ${err instanceof Error ? (err.stack ?? message) : message}`)
      return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
    }
  })

  return withCodexElicitationFallback(server)
}

interface MemoryCaller {
  /** The conversation a write comes from. */
  source?: string
  /** The project the caller's URL names, as mcp-config.ts put it there. */
  project?: string
  /** When it was said, in a conversation that is read afterwards. */
  learnedAt?: number
}

/**
 * Who calls: a chat, or, over a connection marked `?origin=maintenance`, the background
 * extractor, which writes for the conversation it is reading.
 */
function callerOf(c: Context, chatId: number | null): MemoryCaller {
  if (c.req.query('origin') === MAINTENANCE_ORIGIN) return getExtraction() ?? {}
  return { source: chatId === null ? undefined : chatMemorySource(chatId), project: c.req.query('project') }
}

function projectOf(engine: MemoryEngine, { source, project }: MemoryCaller): string | null {
  if (project !== undefined) return project
  const chatId = source === undefined ? null : chatOfMemorySource(source)
  return chatId === null ? null : engine.projectOfChat(chatId)
}

// ---- Hono router ----

export function memoryMcpRoutes() {
  const router = new Hono()
  const handle = async (c: Context) => {
    const { chatId, body } = await findMcpCallerChat(c, 'chatId')
    return serveMcpOverHono(c, buildMemoryMcpServer(callerOf(c, chatId)), body)
  }
  router.post('/', handle)
  router.get('/', handle)
  router.delete('/', handle)
  return router
}
