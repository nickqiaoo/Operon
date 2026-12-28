import { isDeepStrictEqual } from 'node:util'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { record } from '../../../../shared/mcp-apps.js'
import { unwrapToolEnvelope } from '../../../../shared/tool-rendering/toolName.js'

/**
 * What an App tool really returned, for agents that report less. An ACP agent hands back one
 * string: content blocks run together, `structuredContent` gone, and Antigravity replaces a long
 * result with the path of a file it saved. The App can't draw from that, but the call went through
 * our gateway, so the turn picks the whole result up here and sends it along with the tool part.
 */
interface Recorded {
  mount: string
  tool: string
  args: Record<string, unknown>
  result: unknown
}

const turns = new Map<number, Set<Recorded[]>>()

/** Whether a turn of this chat is waiting for results; without one nothing is kept. */
export function wantsAppResult(chatId: number | undefined): chatId is number {
  return chatId !== undefined && turns.has(chatId)
}

export function recordAppResult(chatId: number, call: Recorded): void {
  for (const calls of turns.get(chatId) ?? []) calls.push(call)
}

/** Collects one turn's App results until `close`. `attach` puts them on the parts they belong to. */
export function trackAppResults(chatId: number) {
  const calls: Recorded[] = []
  const active = turns.get(chatId) ?? new Set()
  turns.set(chatId, active.add(calls))
  return {
    attach(part: RuntimeStreamPart): RuntimeStreamPart {
      // Agents that pass the result through (Claude, Codex, Operon's own) don't use this shape.
      if (part.type !== 'tool-result' || typeof record(part.output)?.output !== 'string') return part
      const call = unwrapToolEnvelope(part.toolName, inputObject(part.input))
      const index = calls.findIndex(
        ({ mount, tool, args }) =>
          [`mcp__${mount}__${tool}`, `${mount}__${tool}`, `${mount}_${tool}`].includes(call.toolName) &&
          isDeepStrictEqual(args, call.input),
      )
      if (index < 0) return part
      const [{ result }] = calls.splice(index, 1)
      const metadata = record(part.providerMetadata)
      return {
        ...part,
        providerMetadata: { ...metadata, operon: { ...record(metadata?.operon), mcpAppResult: result } },
      } as RuntimeStreamPart
    },
    close() {
      active.delete(calls)
      if (!active.size && turns.get(chatId) === active) turns.delete(chatId)
    },
  }
}

function inputObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'string') return record(input) ?? {}
  try {
    return record(JSON.parse(input)) ?? {}
  } catch {
    return {}
  }
}
