import { randomUUID } from 'node:crypto'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { AgentSession, RuntimeStreamPart } from '@operon/agent-runtime'
import { z } from 'zod'
import { SENT_TEXT_METADATA } from '../../../../shared/sent-text.js'
import { isSupersededPart } from '../../../../shared/superseded-part.js'
import { isErrorFinish } from '../ai/agent-turn.js'

/**
 * How a Bot talks to the user: only through `send_to_user`. Whether to speak,
 * how often and when is the model's call; nothing here guesses or fills in.
 *
 * `withBotSpeech` wraps the home chat's session for one turn. What the tool
 * sends becomes text of the reply, and what the model writes by itself becomes
 * reasoning, so everything that reads a transcript's text (previews, search,
 * voice, handoffs) reads what the user was told.
 */
export const BOT_MESSAGE_SERVER = 'bot_message'
export const BOT_MESSAGE_SCOPE = 'bot-message'
export const SEND_TO_USER = 'send_to_user'

const sendInput = z.object({ text: z.string().trim().min(1).max(20_000) }).strict()

export const sendToUserTool: Tool = {
  name: SEND_TO_USER,
  description:
    'Send the user a message (Markdown). This is the only way they see anything you write: all other text is private. Call it whenever you have something to say, as many times as you need.',
  inputSchema: z.toJSONSchema(sendInput, { target: 'draft-7' }) as Tool['inputSchema'],
}

interface OpenTurn {
  queue: string[]
  wake?: () => void
}

/** The turn each Bot home is on. */
const turns = new Map<number, OpenTurn>()

/** Put a message in the Bot's running turn. Throws when there is none, so the model never believes a lost message was sent. */
export function sendToUser(chatId: number, args: unknown): void {
  const { text } = sendInput.parse(args)
  const turn = turns.get(chatId)
  if (!turn) throw new Error('Not sent: this conversation has no turn in progress.')
  turn.queue.push(text)
  turn.wake?.()
}

type TextPart = Extract<RuntimeStreamPart, { type: 'text-start' | 'text-delta' | 'text-end' }>

function* sentText(text: string): Generator<RuntimeStreamPart> {
  const id = 'sent-' + randomUUID()
  yield { type: 'text-start', id, providerMetadata: SENT_TEXT_METADATA }
  yield { type: 'text-delta', id, text }
  yield { type: 'text-end', id }
}

/** Holds each block of the model's own text until it closes, then says what it becomes. */
class PrivateText {
  private readonly blocks = new Map<string, TextPart[]>()
  /** The latest block since the last sent message. */
  latest?: string

  add(part: TextPart): RuntimeStreamPart[] {
    const block = this.blocks.get(part.id) ?? []
    block.push(part)
    if (part.type !== 'text-end') {
      this.blocks.set(part.id, block)
      return []
    }
    this.blocks.delete(part.id)
    return this.settle(part.id, block)
  }

  /** Blocks the provider never closed. */
  flush(): RuntimeStreamPart[] {
    const open = [...this.blocks]
    this.blocks.clear()
    return open.flatMap(([id, block]) => this.settle(id, block))
  }

  private settle(id: string, block: TextPart[]): RuntimeStreamPart[] {
    if (block.some(isSupersededPart)) return []
    // A question the agent asks as text is a form for the user, not narration.
    if (block.some((part) => part.providerMetadata?.runtime?.questions)) return block
    const text = block.map((part) => (part.type === 'text-delta' ? part.text : '')).join('')
    if (!text.trim()) return []
    const { runtime: _runtime, ...providerMetadata } = Object.assign({}, ...block.map((part) => part.providerMetadata))
    if (!providerMetadata.operon?.parentToolCallId) this.latest = text
    const privateId = 'private-' + id
    return [
      { type: 'reasoning-start', id: privateId, providerMetadata },
      { type: 'reasoning-delta', id: privateId, text },
      { type: 'reasoning-end', id: privateId },
    ]
  }
}

async function* speak(
  source: AsyncIterable<RuntimeStreamPart>,
  chatId: number,
  options: {
    allow: (approvalId: string) => boolean
    showErrors: boolean
  },
): AsyncGenerator<RuntimeStreamPart> {
  const turn: OpenTurn = { queue: [] }
  const written = new PrivateText()
  const sent = function* () {
    for (let text = turn.queue.shift(); text !== undefined; text = turn.queue.shift()) {
      written.latest = undefined
      yield* sentText(text)
    }
  }
  const iterator = source[Symbol.asyncIterator]()
  let next: Promise<IteratorResult<RuntimeStreamPart>> | undefined
  turns.set(chatId, turn)
  try {
    while (true) {
      // Armed before the queue is read, so a message landing in between is not missed.
      const woken = new Promise<undefined>((resolve) => {
        turn.wake = () => resolve(undefined)
      })
      yield* sent()
      next ??= iterator.next()
      // A message does not wait for the provider's next event, which a slow parallel tool can hold up.
      const result = await Promise.race([next, woken])
      if (!result) continue
      next = undefined
      if (result.done) break
      const part = result.value
      if (part.type === 'text-start' || part.type === 'text-delta' || part.type === 'text-end') {
        yield* written.add(part)
        continue
      }
      // Speaking to its own user needs no permission, also when nobody is there to give it.
      if (
        part.type === 'tool-approval-request' &&
        isSendCall(part.toolCall?.toolName) &&
        options.allow(part.approvalId)
      )
        continue
      if (part.type === 'finish') {
        yield* sent()
        yield* written.flush()
        // Some agents write the reason a turn failed as their text. That one is not theirs to keep.
        if (options.showErrors && written.latest && isErrorFinish(part.finishReason)) yield* sentText(written.latest)
      }
      yield part
    }
  } finally {
    if (turns.get(chatId) === turn) turns.delete(chatId)
    await iterator.return?.()
  }
  yield* sent()
  yield* written.flush()
}

/** Agents name an MCP tool differently (`mcp__server__tool`, `server_tool`, `tool (server MCP Server)`). */
const isSendCall = (toolName: string | undefined) =>
  !!toolName && new RegExp(`(^|[^a-z])${SEND_TO_USER}($|[^a-z_])`).test(toolName)

/** The session with this turn's text split into what the Bot sent and what it kept to itself. */
export function withBotSpeech(
  session: AgentSession,
  chatId: number,
  { showErrors }: { showErrors: boolean },
): AgentSession {
  const wrap = (source: AsyncIterable<RuntimeStreamPart>) =>
    speak(source, chatId, { showErrors, allow: (id) => session.respond(id, { type: 'allow' }) })
  const override = <T extends object>(target: T, replaced: Partial<T>): T =>
    new Proxy(target, {
      get(object, property) {
        if (property in replaced) return replaced[property as keyof T]
        const value = Reflect.get(object, property, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  const { goal } = session
  return override(session, {
    send: (input, options) => wrap(session.send(input, options)),
    ...(goal && { goal: override(goal, { run: (objective, options) => wrap(goal.run(objective, options)) }) }),
  })
}
