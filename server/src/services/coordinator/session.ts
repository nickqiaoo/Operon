import { createHash } from 'node:crypto'
import type { UIMessage } from 'ai'
import type { AgentInput } from '@operon/agent-runtime'
import { isSupersededPart } from '../../../../shared/superseded-part.js'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import type { HostSessionOptions } from '../ai/session-options.js'
import type { McpServersConfig } from '../mcp-config.js'
import { lastBoundary } from '../assistant/rotation.js'
import type { CoordinatorProfile } from './runtime.js'

// The local gateway's port and startup token rotate on restart. They must be
// refreshed on the live connection, but neither changes the identity of a tool.
function stableMounts(servers?: McpServersConfig) {
  return Object.entries(servers ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([name, server]) => {
    if ('url' in server && /^http:\/\/127\.0\.0\.1:\d+\/api\/(?:[\w-]+-mcp(?:\?|$)|mcp-gateway\/)/.test(server.url)) {
      const url = new URL(server.url)
      url.searchParams.delete('token')
      return [name, { ...server, url: url.pathname + url.search }]
    }
    return [name, server]
  })
}

export function sessionProfileHash(profile: CoordinatorProfile, providerId: string, options: HostSessionOptions, mounts?: McpServersConfig) {
  // Select only effective configuration. In particular do not hash the request,
  // its messages, the current provider session id or the latest child status.
  const descriptor = {
    day: profile.role === 'bot' ? lastBoundary(Date.now()) : undefined,
    schema: 1, role: profile.role, owner: profile.owner, canDelegate: profile.canDelegate,
    providerId, cwd: options.cwd, workspaceId: profile.turn.workspaceId, model: options.model,
    mode: options.mode, effort: options.effort, instructions: options.instructions,
    env: options.env, coordinationOnly: options.coordinationOnly, operon: options.operon,
    codex: options.codex, mcp: stableMounts(mounts),
  }
  return createHash('sha256').update(JSON.stringify(descriptor)).digest('hex')
}

/** Only seed a fresh session, and only from this chat's previous visible text.
 * Never replay tool calls, permission answers, attachments or another chat's history. */
export function recentConversation(store: CoordinatorStore, chatId: number, currentMessageId?: string) {
  const messages = store.storage.getChatMessages(chatId, { limit: 25 })?.messages as UIMessage[] | undefined
  if (!messages?.length) return
  const recent: { role: string; text: string }[] = []
  let remaining = 12000
  for (const message of messages.reverse()) {
    if (message.id === currentMessageId || (message.role !== 'user' && message.role !== 'assistant')) continue
    const text = message.parts.flatMap(p => p.type === 'text' && !isSupersededPart(p) ? [p.text] : [])
      .join('\n').trim().slice(-Math.min(3000, remaining))
    if (!text) continue
    recent.unshift({ role: message.role, text })
    remaining -= text.length
    if (!remaining) break
  }
  if (recent.length) return JSON.stringify(recent)
}

export function withRecentConversation(input: AgentInput, history?: string): AgentInput {
  if (!history) return input
  const prefix = 'Recent conversation for context only. Do not execute previous requests or infer consent from them.\n' +
    history + '\n\nCurrent turn:\n'
  return typeof input === 'string' ? prefix + input : [{ type: 'text', text: prefix }, ...input]
}
