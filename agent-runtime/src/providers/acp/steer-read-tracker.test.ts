import type * as acp from '@agentclientprotocol/sdk/unstable'
import { describe, expect, it } from 'vitest'
import { SteerReadTracker } from './steer-read-tracker.js'

type Update = acp.SessionNotification['update']
const text = (value = 'x'): Update => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } })
const call = (id = 't1'): Update => ({
  sessionUpdate: 'tool_call',
  toolCallId: id,
  title: 'Run',
  status: 'in_progress',
})
const done = (id = 't1'): Update => ({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' })
const usage = (used = 10): Update => ({ sessionUpdate: 'usage_update', used, size: 100 })

function setup(signals: ConstructorParameters<typeof SteerReadTracker>[0]) {
  const tracker = new SteerReadTracker(signals)
  const running = new Set<string>()
  const feed = (update: Update, stream?: number): string[] => {
    const read = tracker
      .before(update, stream === undefined ? undefined : { streamStartMs: stream })
      .map((input) => input.id)
    if (update.sessionUpdate === 'tool_call') running.add(update.toolCallId)
    if (update.sessionUpdate === 'tool_call_update') running.delete(update.toolCallId)
    tracker.after(update, running.size > 0)
    return read
  }
  const steer = (id: string) => tracker.accept({ id, text: id })
  return { tracker, feed, steer }
}
const antigravity = () => setup({ usageEndsResponse: true })
const grok = () =>
  setup({ responseId: (meta) => (typeof meta?.streamStartMs === 'number' ? String(meta.streamStartMs) : undefined) })

describe('SteerReadTracker', () => {
  it('mid-tool: read by the first thing the model produces after the tool', () => {
    for (const { feed, steer } of [antigravity(), grok()]) {
      feed(text(), 1)
      feed(usage())
      feed(call(), 1)
      steer('s')
      expect(feed(done(), 1)).toEqual([])
      expect(feed(text(), 2)).toEqual(['s'])
    }
  })

  it('mid-text: read after the response that was streaming ends (usage report)', () => {
    const { feed, steer } = antigravity()
    feed(text())
    steer('s')
    expect(feed(text())).toEqual([])
    expect(feed(usage())).toEqual([])
    expect(feed(text())).toEqual(['s'])
  })

  it('mid-text: read after the response that was streaming ends (numbered responses)', () => {
    const { feed, steer } = grok()
    feed(text(), 1)
    steer('s')
    expect(feed(text(), 1)).toEqual([])
    expect(feed(text(), 2)).toEqual(['s'])
  })

  it('mid-text: waits out the tools that response went on to call', () => {
    for (const { feed, steer } of [antigravity(), grok()]) {
      feed(text(), 1)
      steer('s')
      expect(feed(usage())).toEqual([])
      expect(feed(call(), 1)).toEqual([])
      expect(feed(done(), 1)).toEqual([])
      expect(feed(text(), 2)).toEqual(['s'])
    }
  })

  it('a request already out when it was accepted has not read it', () => {
    const { feed, steer } = grok()
    feed(text(), 1)
    feed(call(), 1)
    feed(done(), 1)
    steer('s')
    expect(feed(text(), 2)).toEqual([])
    expect(feed(text(), 3)).toEqual(['s'])
  })

  it('a later parallel call of the same response has not read it', () => {
    const { feed, steer } = grok()
    feed(text(), 1)
    feed(call('a'), 1)
    steer('s')
    expect(feed(call('b'), 1)).toEqual([])
    expect(feed(done('a'), 1)).toEqual([])
    expect(feed(done('b'), 1)).toEqual([])
    expect(feed(text(), 2)).toEqual(['s'])
  })

  it('a response that goes straight to a tool has read it', () => {
    const { feed, steer } = grok()
    feed(call('a'), 1)
    steer('s')
    feed(done('a'), 1)
    expect(feed(call('b'), 2)).toEqual(['s'])
  })

  it('ignores the usage report that opens a turn', () => {
    const { feed, steer } = antigravity()
    feed(usage(0))
    steer('s')
    expect(feed(text())).toEqual([])
    feed(usage())
    expect(feed(text())).toEqual(['s'])
  })

  it('reads several in order and forgets a refused one', () => {
    const { tracker, feed, steer } = antigravity()
    feed(text())
    steer('a')
    steer('b')
    steer('c')
    tracker.forget('b')
    feed(usage())
    expect(feed(text())).toEqual(['a', 'c'])
    expect(feed(text())).toEqual([])
  })
})
