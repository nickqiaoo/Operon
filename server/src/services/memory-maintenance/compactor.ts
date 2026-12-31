/**
 * Compress a UIMessage transcript for memory extraction.
 *
 * Raw chat transcripts can exceed 200k tokens because of tool payloads (file
 * reads, grep dumps, bash output), which carry almost no signal for what is worth
 * remembering about the user. So tool calls are left out, except the two kinds
 * that do: what the chat itself wrote to memory, and what the user answered when
 * the agent asked.
 */
import type { ModelMessage } from 'ai'

interface UIMessagePart {
  type: string
  text?: string
  toolName?: string
  input?: unknown
  output?: unknown
  filename?: string
  mediaType?: string
  url?: string
  state?: string
  data?: unknown
}

interface UIMessage {
  id?: string
  role: 'user' | 'assistant' | 'system'
  parts?: UIMessagePart[]
  metadata?: Record<string, unknown>
}

const TOOL_TEXT_MAX_CHARS = 1000
/**
 * Providers name an MCP tool in their own way: `mcp__memory__memory_write`, `memory_memory_write`, `Run memory_search`.
 * Transcripts from before facts have `memory_upsert`.
 */
const MEMORY_TOOL = /(?:^|[^a-zA-Z])memory_(search|history|write|upsert)$/

function truncate(value: unknown, max: number): string {
  const str = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  if (str.length <= max) return str
  return `${str.slice(0, max)}…`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Some providers report one question as two calls, and only one of them carries the answer. */
function hasText(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  return typeof value === 'object' && value !== null && Object.values(value).some(hasText)
}

function compactTool(part: UIMessagePart): string | null {
  if (part.state !== 'output-available') return null
  const name = part.toolName ?? part.type.slice('tool-'.length)
  const memoryTool = MEMORY_TOOL.exec(name)?.[1]
  if (memoryTool) {
    // What a search returned is in memory already and can be long; the call is enough.
    return `[memory_${memoryTool} ${truncate(part.input, TOOL_TEXT_MAX_CHARS)}]`
  }
  if (isRecord(part.input) && Array.isArray(part.input.questions) && hasText(part.output)) {
    const questions = truncate(part.input.questions, TOOL_TEXT_MAX_CHARS)
    return `[asked the user ${questions}]\n[the user answered ${truncate(part.output, TOOL_TEXT_MAX_CHARS)}]`
  }
  return null
}

const FROM_AGENT_KEYS = ['externalAgentDispatch', 'externalAgentResult', 'externalAgentResults']
const FROM_AGENT_NOTE = '(Written by another agent, not by the user.)'

/** Agents hand work and results to each other as user messages. */
function isFromAgent(message: UIMessage): boolean {
  return FROM_AGENT_KEYS.some((key) => message.metadata?.[key])
}

interface InjectedInput {
  id: string
  text: string
}

/** A message sent while the reply was being written, at the point the agent read it. Null for automated notices. */
function injectedInput(part: UIMessagePart): InjectedInput | null {
  if (part.type !== 'data-injected-input' || !isRecord(part.data) || part.data.notice === true) return null
  const { id, text } = part.data
  return typeof id === 'string' && typeof text === 'string' ? { id, text } : null
}

function compactPart(part: UIMessagePart, agentMessageIds: ReadonlySet<string>): string | null {
  switch (part.type) {
    case 'text':
    case 'reasoning':
      return part.text ? part.text : null

    case 'file':
      return `[attachment:${part.mediaType ?? 'file'} ${part.filename ?? ''}]`

    case 'source-url':
      return part.url ? `[source-url ${part.url}]` : null

    case 'data-injected-input': {
      const injected = injectedInput(part)
      if (!injected?.text.trim()) return null
      const from = agentMessageIds.has(injected.id) ? 'another agent' : 'user'
      return `\n[${from}, while the assistant was working]\n${injected.text}\n\n[assistant, continued]`
    }

    default:
      return part.type === 'dynamic-tool' || part.type.startsWith('tool-') ? compactTool(part) : null
  }
}

export interface CompactedMessage {
  message: ModelMessage
  /** Position of the source message in the input array. */
  sourcePosition: number
}

/**
 * Turn a UIMessage transcript into ModelMessage[] ready for an LLM call.
 * Each original message becomes one compacted user/assistant message; system
 * and empty messages are dropped, and each kept one says which input it came
 * from (the extractor maps that back to a message_index for its watermark).
 *
 * A message sent mid-reply is stored twice: as a row of its own in front of the
 * reply, and as a part inside it. Only the part is kept, because what the user
 * objected to is above it.
 */
export function compactTranscript(messages: UIMessage[]): CompactedMessage[] {
  const agentMessageIds = new Set(messages.filter(isFromAgent).flatMap((msg) => (msg.id ? [msg.id] : [])))
  const shownInReply = new Set(
    messages.flatMap((msg) => (msg.parts ?? []).flatMap((part) => injectedInput(part)?.id ?? [])),
  )
  const out: CompactedMessage[] = []
  messages.forEach((msg, i) => {
    if (msg.role === 'system') return
    const parts = msg.role === 'user' && msg.id && shownInReply.has(msg.id) ? [] : (msg.parts ?? [])
    const pieces = parts.map((part) => compactPart(part, agentMessageIds)).filter((piece) => piece?.trim())
    if (pieces.length === 0) return
    if (isFromAgent(msg)) pieces.unshift(FROM_AGENT_NOTE)
    out.push({
      message: { role: msg.role === 'assistant' ? 'assistant' : 'user', content: pieces.join('\n') },
      sourcePosition: i,
    })
  })
  return out
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu

/** Rough token estimate used for chunking decisions: a Chinese character is about one token, other text four characters. */
export function estimateTokens(messages: ModelMessage[]): number {
  let tokens = 0
  for (const m of messages) {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    const cjk = text.match(CJK)?.length ?? 0
    tokens += cjk + (text.length - cjk) / 4
  }
  return Math.ceil(tokens)
}
