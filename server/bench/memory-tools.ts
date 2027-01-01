/**
 * In-process memory tools for the operon (`custom`) extraction provider.
 *
 * CLI providers (claude/codex/gemini/kimi) get the memory
 * tools from the memory MCP server (buildMcpServersForCli). The `custom` provider
 * runs the in-process `operon-agents` harness, which has no MCP wiring — so without
 * this its extraction agent has NO memory tools and writes nothing.
 *
 * These are operon-agents tools that dispatch straight to the same
 * `dispatchMemoryTool` the MCP server uses, against the sandboxed engine. The bench
 * adapter registers them via `registerOperonRuntimeTools` before extraction runs.
 * Descriptions and parameters come from MEMORY_MCP_TOOLS, so the model sees the
 * same contract.
 */

import { defineTool, type Tool } from 'operon-agents'
import { z } from 'zod'
import { MEMORY_MCP_TOOLS, dispatchMemoryTool } from '../src/services/memory/operations.js'
import type { MemoryEngine } from '../src/services/memory/engine.js'
import { getExtraction } from '../src/services/memory-maintenance/extraction-source.js'

export function buildOperonMemoryTools(engine: MemoryEngine): Tool[] {
  return MEMORY_MCP_TOOLS.map(({ name, description, inputSchema }) =>
    defineTool({
      name,
      description,
      parameters: z.fromJSONSchema(inputSchema) as z.ZodObject,
      execute: (args) => dispatchMemoryTool(engine, name, args as Record<string, unknown>, getExtraction() ?? {}),
    }),
  )
}
