import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { isSettledPart } from '@shared/settled-part'
import { TurnStream } from '../../../../server/src/services/ai/turn-stream'
import { ReplyChat, type LoadParts } from './reply-chat'

const REPLY = 'reply'
const prompt: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'go' }] }

/** What the SDK makes of a chunk sequence: the message the node assembles and saves. */
async function assemble(chunks: UIMessageChunk[]): Promise<UIMessage> {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
  let last: UIMessage = { id: REPLY, role: 'assistant', parts: [] }
  for await (const message of readUIMessageStream({ stream, terminateOnError: true })) last = message
  return JSON.parse(JSON.stringify(last)) as UIMessage
}

/** A node running one turn: its stream, and the reply as last saved. */
function node() {
  const stream = new TurnStream('turn', REPLY)
  const settled = new Set<number>()
  stream.settled = settled
  const published: UIMessageChunk[] = []
  let saved: UIMessage = { id: REPLY, role: 'assistant', parts: [] }
  return {
    stream,
    get saved() {
      return saved
    },
    publish(...chunks: UIMessageChunk[]) {
      for (const chunk of chunks) {
        published.push(chunk)
        stream.publish(chunk)
      }
    },
    /** What a checkpoint does: every part is stored, the finished ones for good. */
    async save() {
      saved = await assemble(published)
      saved.parts.forEach((part, i) => {
        if (isSettledPart(part)) settled.add(i)
      })
    },
    whole: () => assemble(published),
  }
}

type Node = ReturnType<typeof node>

const historyOf =
  (from: Node): LoadParts =>
  async (_, positions) =>
    positions.flatMap((position) =>
      from.saved.parts[position] ? [{ position, part: from.saved.parts[position] }] : [],
    )

/** A surface showing the chat. `attach` joins the turn; `whenRead` waits for it to have read what was published. */
function surface(from: Node, shown: UIMessage[], loadParts: LoadParts = historyOf(from)) {
  const partCounts: number[] = []
  const openWhole = vi.fn(async () => from.stream.subscribe())
  const onError = vi.fn()
  const chat: ReplyChat = new ReplyChat({
    id: 'c',
    messages: structuredClone(shown),
    onError,
    transport: {
      sendMessages: () => Promise.reject(new Error('not sent here')),
      reconnectToStream: async () => chat.follow(from.stream.subscribe({ unsaved: true }), { loadParts, openWhole }),
    },
  })
  chat['~registerMessagesCallback'](() => {
    partCounts.push(chat.messages.at(-1)?.parts.length ?? 0)
  })
  return {
    chat,
    partCounts,
    openWhole,
    onError,
    attach: () => chat.resumeStream(),
    reply: () => chat.messages.at(-1),
    whenRead: () => new Promise((resolve) => setTimeout(resolve, 0)),
  }
}

const text = (id: string, value: string): UIMessageChunk[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, delta: value },
  { type: 'text-end', id },
]
const call = (toolCallId: string): UIMessageChunk[] => [
  { type: 'tool-input-start', toolCallId, toolName: 'Bash', dynamic: true },
  { type: 'tool-input-available', toolCallId, toolName: 'Bash', input: { id: toolCallId }, dynamic: true },
]
const result = (toolCallId: string, output = `out ${toolCallId}`): UIMessageChunk => ({
  type: 'tool-output-available',
  toolCallId,
  output,
  dynamic: true,
})

describe('drawing a reply as it streams', () => {
  it('hands out the same object for a step until something in it changes', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...call('t1'), result('t1'), ...call('t2'))
    await turn.save()
    const phone = surface(turn, [prompt, turn.saved])
    const attached = phone.attach()
    await phone.whenRead()
    const [finished, running] = phone.reply()!.parts

    turn.publish(...text('a', 'still going'))
    await phone.whenRead()
    expect(phone.reply()!.parts[0]).toBe(finished)
    expect(phone.reply()!.parts[1]).toBe(running)

    turn.publish(result('t2'))
    await phone.whenRead()
    expect(phone.reply()!.parts[0]).toBe(finished)
    expect(phone.reply()!.parts[1]).not.toBe(running)
    expect(phone.reply()!.parts[1]).toMatchObject({ state: 'output-available', output: 'out t2' })
    // What was handed out before is left as it was.
    expect(running).toMatchObject({ state: 'input-available' })

    turn.publish({ type: 'finish' })
    turn.stream.end()
    await attached
    expect(phone.onError).not.toHaveBeenCalled()
  })
})

describe('joining a running turn', () => {
  it('reads no step twice, and never shows fewer than it had', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, { type: 'start-step' })
    for (let i = 0; i < 200; i++) turn.publish(...call(`t${i}`), result(`t${i}`))
    await turn.save()
    const load = vi.fn(historyOf(turn))
    const phone = surface(turn, [prompt, turn.saved], load)
    const before = phone.reply()!.parts.length

    turn.publish(...call('live'))
    const attached = phone.attach()
    await phone.whenRead()
    expect(phone.reply()).toEqual(await turn.whole())
    turn.publish(result('live'), ...text('end', 'Done.'))
    turn.stream.end()
    await attached

    expect(phone.reply()).toEqual(await turn.whole())
    expect(load).not.toHaveBeenCalled()
    expect(Math.min(...phone.partCounts)).toBeGreaterThanOrEqual(before)
    // The steps already here are not written one by one again.
    expect(phone.partCounts.length).toBeLessThan(20)
  })

  it('reads from history only what was saved since, and takes unfinished steps from the stream', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...text('a', 'Starting.'), ...call('agent'))
    turn.publish(...call('t1'), result('t1'))
    await turn.save()
    const phone = surface(turn, [prompt, turn.saved])
    const load = vi.fn(historyOf(turn))
    const later = surface(turn, [prompt, turn.saved], load)

    // While away: another call finished and was saved, and the sub-agent still runs.
    turn.publish(...call('t2'), result('t2'))
    await turn.save()
    turn.publish({ type: 'text-start', id: 'b' }, { type: 'text-delta', id: 'b', delta: 'Half' })
    const attached = [phone.attach(), later.attach()]
    await later.whenRead()
    expect(load.mock.calls).toEqual([[REPLY, [3]]])
    expect(later.reply()).toEqual(await turn.whole())

    turn.publish({ type: 'text-delta', id: 'b', delta: ' and half' }, { type: 'text-end', id: 'b' }, result('agent'))
    turn.stream.end()
    await Promise.all(attached)
    expect(later.reply()).toEqual(await turn.whole())
    expect(phone.reply()).toEqual(later.reply())
    expect(later.reply()!.parts[1]).toMatchObject({ toolCallId: 'agent', state: 'output-available' })
  })

  it('updates a saved step in place when more comes for it', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...call('bg'), result('bg', 'started'), ...text('a', 'Meanwhile'))
    await turn.save()
    const phone = surface(turn, [prompt, turn.saved])
    const attached = phone.attach()
    await phone.whenRead()
    turn.publish(result('bg', 'finished'), ...text('b', 'More'))
    turn.stream.end()
    await attached
    expect(phone.onError).not.toHaveBeenCalled()
    expect(phone.reply()).toEqual(await turn.whole())
  })

  it('opens the whole stream when history lacks a step', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...text('a', 'One'), ...text('b', 'Two'))
    await turn.save()
    const phone = surface(turn, [prompt], async () => [])
    const attached = phone.attach()
    turn.publish(...text('c', 'Three'))
    turn.stream.end()
    await attached
    expect(phone.openWhole).toHaveBeenCalledOnce()
    expect(phone.reply()).toEqual(await turn.whole())
  })

  it('takes every step from the stream once a retry took one back', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, { type: 'text-start', id: 'a' }, ...call('t'), result('t'))
    turn.publish({ type: 'text-delta', id: 'a', delta: 'dropped' })
    await turn.save()
    const phone = surface(turn, [prompt, turn.saved])
    turn.publish(
      { type: 'text-end', id: 'a', providerMetadata: { runtime: { superseded: true } } },
      ...text('b', 'kept'),
    )
    turn.stream.end()
    await phone.attach()
    expect(phone.reply()!.parts).toMatchObject([{ toolCallId: 't' }, { type: 'text', text: 'kept' }])
  })

  it('moves the reply below a message sent after it', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...text('a', 'One'))
    await turn.save()
    const steer: UIMessage = { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'also' }] }
    const phone = surface(turn, [prompt, turn.saved, steer])
    turn.publish(...text('b', 'Two'))
    turn.stream.end()
    await phone.attach()
    expect(phone.chat.messages.map((message) => message.id)).toEqual(['u1', 'u2', REPLY])
    expect(phone.reply()).toEqual(await turn.whole())
  })

  it('replaces the reply as before when the node sends every step', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...text('a', 'One'))
    await turn.save()
    turn.publish(...text('b', 'Two'))
    turn.stream.end()
    const chat: ReplyChat = new ReplyChat({
      id: 'c',
      messages: [prompt, turn.saved],
      transport: {
        sendMessages: () => Promise.reject(new Error('not sent here')),
        reconnectToStream: async () =>
          chat.follow(turn.stream.subscribe(), { loadParts: historyOf(turn), openWhole: async () => null }),
      },
    })
    await chat.resumeStream()
    expect(chat.messages.at(-1)).toEqual(await turn.whole())
  })

  it('fails, and closes the stream, when history cannot be read', async () => {
    const turn = node()
    turn.publish({ type: 'start', messageId: REPLY }, ...text('a', 'One'))
    await turn.save()
    const source = turn.stream.subscribe({ unsaved: true })
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel')
    const chat = new ReplyChat({ id: 'c', messages: [prompt] })
    const reader = chat
      .follow(source, { loadParts: () => Promise.reject(new TypeError('Load failed')), openWhole: async () => null })
      .getReader()
    await expect(reader.read()).rejects.toThrow('Load failed')
    expect(cancel).toHaveBeenCalledOnce()
    cancel.mockRestore()
  })
})

/** A small seeded generator, so a failing case can be run again. */
function random(seed: number) {
  let state = seed
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
  return { chance: (p: number) => next() < p, pick: <T>(items: T[]): T => items[Math.floor(next() * items.length)]! }
}

/** Any order a provider may stream in: calls side by side, text left open, outputs that replace each other. */
function randomTurn(seed: number, length: number): UIMessageChunk[] {
  const { chance, pick } = random(seed)
  const chunks: UIMessageChunk[] = [{ type: 'start', messageId: REPLY }]
  const openText = new Map<string, 'text' | 'reasoning'>()
  const openCalls: string[] = []
  let ids = 0
  while (chunks.length < length) {
    const step = pick(['step', 'open', 'delta', 'close', 'call', 'partial', 'finish', 'fail', 'data', 'source'])
    const id = pick([...openText.keys(), ''])
    const toolCallId = pick([...openCalls, ''])
    if (step === 'step') chunks.push({ type: 'start-step' })
    else if (step === 'open') {
      const type = pick<'text' | 'reasoning'>(['text', 'reasoning'])
      // Providers number their blocks from 0 again and again.
      const reused = String(ids++ % 3)
      if (openText.has(reused)) continue
      openText.set(reused, type)
      chunks.push({ type: `${type}-start`, id: reused })
    } else if (step === 'delta' && id) chunks.push({ type: `${openText.get(id)!}-delta`, id, delta: `${ids++} ` })
    else if (step === 'close' && id) {
      chunks.push({ type: `${openText.get(id)!}-end`, id })
      openText.delete(id)
    } else if (step === 'call') {
      const next = `t${ids++}`
      openCalls.push(next)
      chunks.push(...(chance(0.5) ? call(next) : call(next).slice(1)))
    } else if (step === 'partial' && toolCallId)
      chunks.push({ type: 'tool-output-available', toolCallId, output: ids++, preliminary: true, dynamic: true })
    else if ((step === 'finish' || step === 'fail') && toolCallId) {
      openCalls.splice(openCalls.indexOf(toolCallId), 1)
      chunks.push(
        step === 'finish'
          ? result(toolCallId)
          : { type: 'tool-output-error', toolCallId, errorText: 'no', dynamic: true },
      )
    } else if (step === 'data') chunks.push({ type: 'data-progress', id: pick(['p', 'q']), data: { n: ids++ } })
    else if (step === 'source') chunks.push({ type: 'source-url', sourceId: `s${ids++}`, url: 'https://example.com' })
  }
  return chunks
}

/** A step boundary shows nothing, and the SDK writes it only with whatever comes after it. */
const visible = (message: UIMessage | undefined) => message?.parts.filter((part) => part.type !== 'step-start')

describe('joining at any point of any turn', () => {
  it.each(Array.from({ length: 150 }, (_, seed) => seed))(
    'ends with the reply the node has (seed %i)',
    async (seed) => {
      const { chance } = random(seed + 1000)
      const turn = node()
      let phone: ReturnType<typeof surface> | undefined
      let attached: Promise<void> | undefined
      for (const chunk of randomTurn(seed, 120)) {
        turn.publish(chunk)
        if (chance(0.15)) await turn.save()
        if (!phone && chance(0.05)) phone = surface(turn, [prompt, turn.saved])
        else if (phone && chance(0.08)) {
          // Away and back: the reader is dropped and the turn joined again from what is on screen.
          await phone.chat.stop()
          await attached
          attached = phone.attach()
          if (chance(0.5)) {
            await phone.whenRead()
            expect(visible(phone.reply())).toEqual(visible(await turn.whole()))
          }
        }
      }
      phone ??= surface(turn, [prompt])
      await phone.chat.stop()
      await attached
      attached = phone.attach()
      // Every turn ends by stamping its times on the reply.
      turn.publish({ type: 'finish', messageMetadata: { turnEndedAt: 1 } })
      turn.stream.end()
      await attached
      expect(phone.onError).not.toHaveBeenCalled()
      expect(phone.openWhole).not.toHaveBeenCalled()
      expect(phone.reply()).toEqual(await turn.whole())
    },
  )
})
