/**
 * The conversation behind a call to a first-party MCP route.
 *
 * Most clients get a server entry per conversation, so the chat id rides the
 * URL. OpenCode cannot: it shares one MCP client per server name across every
 * session in a directory. Its URL carries no chat id; instead a plugin adds the
 * calling OpenCode session to the tool arguments (agent-runtime
 * caller-identity.ts), and this resolves that session to the chat that owns it.
 *
 * The argument is removed here, before the MCP SDK parses the body, so no tool
 * ever sees it. An unknown session is an error, never a fall back to the URL:
 * guessing is exactly how results used to land in another tab.
 */
import type { HttpBindings } from '@hono/node-server'
import type { Context } from 'hono'
import { OPENCODE_CALLER_ARG, OPENCODE_SESSION_META, resolveOpencodeCaller } from '@operon/agent-runtime/opencode'
import { readJsonBody } from './mcp-http.js'
import {
  ASSISTANT_KEY_PARAM,
  ASSISTANT_WORKER_PARAM,
  isAssistantId,
  isAssistantMountKey,
  parseAssistantConversation,
  worksWithServices,
  type AssistantCaller,
} from '../services/assistant/node-repl-bridge.js'

export const UNKNOWN_CALLER_MESSAGE =
  'Operon could not tell which conversation made this call. Send the message again; if it keeps failing, restart the app.'

export type McpCallerResolution =
  /** `assistantWorker`: the call came from one of the personal assistant's workers, not a chat. */
  | { ok: true; chatId: number | null; body: unknown; assistantWorker?: string }
  | { ok: false; response: Response }

type JsonRpcMessage = { id?: unknown; method?: unknown; params?: { arguments?: unknown; _meta?: unknown } }

function parseChatId(raw: string | undefined): number | null {
  const value = Number(raw ?? '')
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function sessionFromMeta(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined
  const value = (meta as Record<string, unknown>)[OPENCODE_SESSION_META]
  return typeof value === 'string' && value ? value : undefined
}

/**
 * Remove the caller argument from every tools/call in the body; return its value and the call id.
 * Without the argument, the session OpenCode names in `_meta` stands in for it.
 */
export function takeCallerArg(body: unknown): { caller?: string; requestId?: unknown } {
  const messages = Array.isArray(body) ? body : [body]
  let found: { caller?: string; requestId?: unknown } = {}
  for (const message of messages as JsonRpcMessage[]) {
    if (!message || typeof message !== 'object' || message.method !== 'tools/call') continue
    const args = message.params?.arguments
    let caller = sessionFromMeta(message.params?._meta)
    if (args && typeof args === 'object' && OPENCODE_CALLER_ARG in args) {
      const record = args as Record<string, unknown>
      const value = record[OPENCODE_CALLER_ARG]
      delete record[OPENCODE_CALLER_ARG]
      caller = typeof value === 'string' ? value : ''
    }
    if (caller !== undefined && found.caller === undefined) found = { caller, requestId: message.id }
  }
  return found
}

/**
 * Which of the personal assistant's sessions made a call on one of its URLs (they carry the
 * process key — check that first). OpenCode names its calling session in the arguments, since it
 * shares one client per directory; every other client is the session whose URL this is.
 * `fromUrl` is the URL's own claim. Undefined: OpenCode named a session the assistant never bound.
 */
export function resolveAssistantCaller(body: unknown, fromUrl: AssistantCaller | undefined): { caller?: AssistantCaller; requestId?: unknown; unknown: boolean } {
  const { caller, requestId } = takeCallerArg(body)
  if (caller === undefined) return { ...(fromUrl ? { caller: fromUrl } : {}), unknown: false }
  const resolved = caller ? parseAssistantConversation(resolveOpencodeCaller(caller)) : undefined
  return resolved ? { caller: resolved, requestId, unknown: false } : { requestId, unknown: true }
}

/**
 * Resolve the chat for this request. `urlParam` names the query parameter the
 * route has always read the chat id from; it still wins for every client that
 * does not tag its calls.
 */
export async function resolveMcpCallerChat(c: Context, urlParam: string): Promise<McpCallerResolution> {
  const urlChatId = parseChatId(c.req.query(urlParam))
  const { incoming } = c.env as HttpBindings
  if (incoming.method !== 'POST') return { ok: true, chatId: urlChatId, body: undefined }

  const body = await readJsonBody(incoming)
  if (isAssistantMountKey(c.req.query(ASSISTANT_KEY_PARAM))) {
    // Calls through the assistant's URLs name a worker or nobody — never a chat.
    const worker = c.req.query(ASSISTANT_WORKER_PARAM)
    const resolved = resolveAssistantCaller(body, isAssistantId(worker) ? { role: 'worker', id: worker } : undefined)
    if (resolved.unknown) return unknownCaller(c, resolved.requestId)
    const assistantWorker = worksWithServices(resolved.caller?.role) ? resolved.caller?.id : undefined
    return { ok: true, chatId: null, body, ...(assistantWorker ? { assistantWorker } : {}) }
  }
  const { caller, requestId } = takeCallerArg(body)
  if (caller === undefined) return { ok: true, chatId: urlChatId, body }

  const chatId = caller ? parseChatId(resolveOpencodeCaller(caller)) : null
  if (chatId != null) return { ok: true, chatId, body }
  return unknownCaller(c, requestId)
}

export function unknownCaller(c: Context, requestId: unknown): { ok: false; response: Response } {
  return {
    ok: false,
    response: c.json({
      jsonrpc: '2.0',
      id: requestId ?? null,
      result: { content: [{ type: 'text', text: UNKNOWN_CALLER_MESSAGE }], isError: true },
    }),
  }
}
