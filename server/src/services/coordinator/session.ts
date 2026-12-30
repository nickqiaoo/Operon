import { createHash } from 'node:crypto'
import type { UIMessage } from 'ai'
import type { AgentInput } from '@operon/agent-runtime'
import { isSupersededPart } from '../../../../shared/superseded-part.js'
import type { CoordinatorStore } from '../../storage/coordinators.js'

/**
 * What a coordinator chat's provider session was started with and has been
 * told since, kept in `chats.coordinator_profile_hash` as JSON. Each turn
 * compares it with the turn about to run:
 * - another provider: that session cannot continue there; the previous agent
 *   writes a handoff and the new one starts a session of its own.
 * - another directory: Claude keeps sessions per directory, so it cannot resume.
 * - changed fixed instructions: the live process restarts and resumes, so the
 *   new instructions apply from the system prompt.
 * - a changed section (a project's description, a bot's soul, the memory
 *   index): the session is told once, at the start of this turn.
 * Model, permission mode, effort, tools and environment are not here: the
 * session manager applies them to the same session.
 */
export interface SessionState {
  v: 3
  provider: string
  model?: string
  cwd: string
  /** Hash of the instructions with every section taken out. */
  base: string
  /** Hash of each section, by name. */
  sections: Record<string, string>
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
export { hash as sectionHash }

export function sessionState(input: {
  provider: string
  model?: string
  cwd: string
  instructions?: string
  sections: Record<string, string>
}): SessionState {
  let base = input.instructions ?? ''
  const sections: Record<string, string> = {}
  for (const [name, text] of Object.entries(input.sections)) {
    base = base.replace(text, `{${name}}`)
    sections[name] = hash(text)
  }
  return {
    v: 3,
    provider: input.provider,
    ...(input.model && { model: input.model }),
    cwd: input.cwd,
    base: hash(base),
    sections,
  }
}

/**
 * The stored state, `'legacy'` for a fingerprint written before this format
 * (a bare hash: the session was trusted then, so it is kept), or undefined
 * when there is none: a new chat, or a plain chat just promoted.
 */
export function parseSessionState(raw: string | null | undefined): SessionState | 'legacy' | undefined {
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw) as Partial<SessionState>
    if (value?.v === 3 && typeof value.provider === 'string' && typeof value.cwd === 'string')
      return value as SessionState
  } catch {
    // A legacy fingerprint is a hex digest, not JSON.
  }
  return 'legacy'
}

export type SessionPlan =
  /** Nothing to continue: a new session, seeded from the visible conversation. */
  | { kind: 'fresh' }
  /** Continue the session; restart its process first when the fixed instructions changed. */
  | { kind: 'continue'; restart: boolean; notice?: string }
  /** The provider changed: the previous agent hands over, then a new session starts. */
  | { kind: 'handoff'; from: { provider: string; model?: string; cwd: string; sessionId: string } }

export function planSession(
  previous: SessionState | 'legacy' | undefined,
  next: SessionState,
  sessionId: string | undefined,
  texts: Record<string, string>,
  promotion?: string,
): SessionPlan {
  if (!sessionId) return { kind: 'fresh' }
  if (previous === 'legacy') return { kind: 'continue', restart: true }
  // A plain chat promoted into a project or bot chat keeps its conversation.
  // Any other chat with a session but no state holds a stray one, such as a
  // side chat's old fork: never resume it.
  if (!previous) return promotion ? { kind: 'continue', restart: true, notice: promotion } : { kind: 'fresh' }
  if (previous.provider !== next.provider) {
    return {
      kind: 'handoff',
      from: { provider: previous.provider, model: previous.model, cwd: previous.cwd, sessionId },
    }
  }
  if (previous.cwd !== next.cwd) return { kind: 'fresh' }
  const changed = [...new Set([...Object.keys(previous.sections), ...Object.keys(next.sections)])]
    .filter((name) => previous.sections[name] !== next.sections[name])
    .sort()
  return {
    kind: 'continue',
    restart: previous.base !== next.base,
    ...(changed.length && { notice: contextNotice(changed.map((name) => [name, texts[name] ?? ''])) }),
  }
}

/** The session a handoff note is written from. */
export type HandoffSource = Extract<SessionPlan, { kind: 'handoff' }>['from']

/**
 * The provider (and where) a scoped chat's session was opened by. Chats from
 * before scoped chats kept a state fall back to the chat row, which still names
 * the last turn's provider when read before this turn's record is written.
 */
export function scopedSessionOwner(
  stored: SessionState | 'legacy' | undefined,
  chat: { providerId?: string; model?: string } | undefined,
  cwd: string,
): Omit<HandoffSource, 'sessionId'> | undefined {
  if (stored && stored !== 'legacy')
    return { provider: stored.provider, ...(stored.model && { model: stored.model }), cwd: stored.cwd }
  return chat?.providerId ? { provider: chat.providerId, ...(chat.model && { model: chat.model }), cwd } : undefined
}

/** The changed sections, whole: each is short, and the agent needs no earlier version to read it. */
export function contextNotice(changed: [name: string, text: string][]): string {
  const parts = changed.map(([name, text]) =>
    text.trim() ? `Updated ${name}:\n${text.trim()}` : `${name} is now empty.`,
  )
  return `<operon-context-update>\nParts of your standing instructions changed since you last saw them. These versions replace the earlier ones:\n\n${parts.join('\n\n')}\n</operon-context-update>`
}

export function withContextNotice(input: AgentInput, notice?: string): AgentInput {
  if (!notice) return input
  const prefix = notice + '\n\n'
  return typeof input === 'string' ? prefix + input : [{ type: 'text', text: prefix }, ...input]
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
    const text = message.parts
      .flatMap((p) => (p.type === 'text' && !isSupersededPart(p) ? [p.text] : []))
      .join('\n')
      .trim()
      .slice(-Math.min(3000, remaining))
    if (!text) continue
    recent.unshift({ role: message.role, text })
    remaining -= text.length
    if (!remaining) break
  }
  if (recent.length) return JSON.stringify(recent)
}

export function withRecentConversation(input: AgentInput, history?: string): AgentInput {
  if (!history) return input
  const prefix =
    'Recent conversation for context only. Do not execute previous requests or infer consent from them.\n' +
    history +
    '\n\nCurrent turn:\n'
  return typeof input === 'string' ? prefix + input : [{ type: 'text', text: prefix }, ...input]
}
