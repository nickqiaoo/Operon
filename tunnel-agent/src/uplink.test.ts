import { afterEach, describe, expect, it } from 'vitest'
import { decodeBytes, encodeBytes, type OutboundFrame, type Parcel } from './frames.js'
import type { PostResult } from './post.js'
import { Uplink, type UplinkStream } from './uplink.js'

const WINDOW = 1 << 20

interface Posted {
  parcels: Parcel[]
  size: number
  ok: (gone?: string[]) => void
  status: (code: number) => void
  fail: () => void
}

/** An uplink whose POSTs the test answers by hand. */
function harness(window = WINDOW) {
  const posts: Posted[] = []
  const ac = new AbortController()
  const fatal: string[] = []
  const uplink = new Uplink({
    brokerUrl: 'http://broker',
    secret: 's',
    connId: 'c',
    window,
    signal: ac.signal,
    onFatal: (r) => fatal.push(r),
    heartbeatMs: 60_000,
    post: (_url, init) =>
      new Promise<PostResult>((resolve, reject) => {
        const parcels = (JSON.parse(init.body) as { parcels: Parcel[] }).parcels
        posts.push({
          parcels,
          size: init.body.length,
          ok: (gone = []) => resolve({ status: 200, body: JSON.stringify({ gone }) }),
          status: (status) => resolve({ status, body: '' }),
          fail: () => reject(new Error('network')),
        })
      }),
  })
  cleanups.push(() => {
    ac.abort()
    uplink.stop()
  })
  return { uplink, posts, fatal }
}

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(97)
const ids = (p: Posted): string[] => p.parcels.map((x) => x.id)
const bodyOf = (frames: OutboundFrame[]): string =>
  Buffer.concat(
    frames.map((f) => (f.t === 'res-chunk' || f.t === 'ws-msg' ? decodeBytes(f.data, f.enc) : Buffer.alloc(0))),
  ).toString('utf-8')

function respond(stream: UplinkStream, body: string): void {
  stream.send({ t: 'res-head', status: 200, headers: {} })
  void stream.write(Buffer.from(body))
  stream.send({ t: 'res-end' })
}

describe('encodeBytes', () => {
  it('reassembles text cut anywhere, without turning it all into base64', () => {
    const text = Buffer.from('héllo 世界 😀 end'.repeat(50))
    for (let cut = 1; cut < 40; cut++) {
      const pieces = [...encodeBytes(text.subarray(0, cut)), ...encodeBytes(text.subarray(cut))]
      expect(Buffer.concat(pieces.map((p) => decodeBytes(p.data, p.enc))).equals(text)).toBe(true)
      expect(pieces.filter((p) => p.enc).every((p) => p.data.length <= 4)).toBe(true)
    }
  })

  it('carries binary as base64 and keeps a byte-order mark', () => {
    const binary = Buffer.from([0xff, 0xfe, 0, 1, 2, 0x80, 0xc3])
    expect(encodeBytes(binary)).toEqual([{ data: binary.toString('base64'), enc: 'base64' }])
    const bom = Buffer.from('﻿hi')
    expect(Buffer.concat(encodeBytes(bom).map((p) => decodeBytes(p.data, p.enc))).equals(bom)).toBe(true)
  })
})

describe('Uplink', () => {
  it('lets streams overtake each other', async () => {
    const { uplink, posts } = harness()
    void uplink.open('a').write(Buffer.from('a1'))
    await tick()
    // a's POST is stuck; b is not waiting for it.
    const b = uplink.open('b')
    void b.write(Buffer.from('b1'))
    await tick()
    expect(posts.map(ids)).toEqual([['a'], ['b']])
    posts[1]?.ok()
    await tick()
    void b.write(Buffer.from('b2'))
    await tick()
    expect(posts.map(ids)).toEqual([['a'], ['b'], ['b']])
    expect(posts[2]?.parcels[0]?.seq).toBe(2)
  })

  it('spaces a trickling stream out over its round trip, three POSTs at most', async () => {
    const { uplink, posts } = harness()
    const chat = uplink.open('chat')
    const timer = setInterval(() => void chat.write(Buffer.from('tok ')), 10)
    await tick(60)
    expect(posts).toHaveLength(1)
    await tick(300)
    clearInterval(timer)
    expect(posts).toHaveLength(3)
    expect(posts.map((p) => p.parcels[0]?.seq)).toEqual([1, 2, 3])
    // The broker is holding 2 and 3 until 1 arrives: acknowledging them frees nothing.
    posts[1]?.ok()
    posts[2]?.ok()
    await tick(100)
    expect(posts).toHaveLength(3)
    posts[0]?.ok()
    await tick()
    expect(posts[3]?.parcels[0]?.seq).toBe(4)
  })

  it('sends a small response as one POST, and several of them together', async () => {
    const { uplink, posts } = harness()
    respond(uplink.open('a'), 'one')
    respond(uplink.open('b'), 'two')
    await tick(20)
    expect(posts).toHaveLength(1)
    expect(ids(posts[0]!)).toEqual(['a', 'b'])
    expect(posts[0]?.parcels[0]?.frames.map((f) => f.t)).toEqual(['res-head', 'res-chunk', 'res-end'])
  })

  it('does not merge a stream that is still open', async () => {
    const { uplink, posts } = harness()
    const chat = uplink.open('chat')
    void chat.write(Buffer.from('tok'))
    respond(uplink.open('b'), 'two')
    await tick(20)
    expect(posts.map(ids).sort()).toEqual([['b'], ['chat']])
  })

  it('sends the head on its own when the body takes its time', async () => {
    const { uplink, posts } = harness()
    uplink.open('a').send({ t: 'res-head', status: 200, headers: {} })
    await tick(30)
    expect(posts[0]?.parcels[0]?.frames.map((f) => f.t)).toEqual(['res-head'])
  })

  it('leaves room for small streams while large ones transfer', async () => {
    const { uplink, posts } = harness()
    for (let i = 0; i < 6; i++) void uplink.open(`bulk${i}`).write(bytes(900 << 10))
    await tick()
    expect(posts.map(ids).flat()).toEqual(['bulk0', 'bulk1', 'bulk2'])
    expect(posts.every((p) => p.size < 300 << 10)).toBe(true)
    void uplink.open('chat').write(Buffer.from('hello'))
    await tick()
    expect(posts).toHaveLength(4)
    expect(ids(posts[3]!)).toEqual(['chat'])
    // A finished bulk POST gives its slot to a stream that has not had a turn.
    posts[0]?.ok()
    await tick()
    expect(posts.map(ids)[4]).toEqual(['bulk3'])
  })

  it('gives a lone large stream every bulk slot', async () => {
    const { uplink, posts } = harness()
    void uplink.open('bulk').write(bytes(900 << 10))
    await tick()
    expect(posts.map((p) => p.parcels[0]?.seq)).toEqual([1, 2, 3])
  })

  it('stops at the window and goes on when the broker grants more', async () => {
    const { uplink, posts } = harness(100)
    const a = uplink.open('a')
    void a.write(Buffer.from('x'.repeat(150)))
    a.send({ t: 'res-end' })
    await tick()
    expect(bodyOf(posts[0]!.parcels[0]!.frames)).toHaveLength(100)
    posts[0]?.ok()
    await tick()
    expect(posts).toHaveLength(1)
    uplink.grant('a', 60)
    await tick()
    expect(bodyOf(posts[1]!.parcels[0]!.frames)).toHaveLength(50)
    expect(posts[1]?.parcels[0]?.frames.at(-1)?.t).toBe('res-end')
  })

  it('pauses the writer while a stream is full, and only that one', async () => {
    const { uplink, posts } = harness()
    const a = uplink.open('a')
    let resumed = false
    void a.write(bytes(2 << 20)).then((ok) => {
      resumed = ok
    })
    expect(await uplink.open('b').write(Buffer.from('b'))).toBe(true)
    expect(posts.filter((p) => ids(p)[0] === 'a')).toHaveLength(3)
    expect(resumed).toBe(false)
    posts.find((p) => ids(p)[0] === 'a')?.ok()
    await tick()
    expect(resumed).toBe(true)
  })

  it('retries the same parcel under the same seq', async () => {
    const { uplink, posts } = harness()
    const a = uplink.open('a')
    void a.write(Buffer.from('one'))
    await tick()
    posts[0]?.fail()
    await tick(600)
    expect(posts[1]?.parcels).toEqual(posts[0]?.parcels)
    posts[1]?.status(503)
    await tick(1_100)
    expect(posts[2]?.parcels).toEqual(posts[0]?.parcels)
    posts[2]?.ok()
    await tick()
    void a.write(Buffer.from('two'))
    await tick()
    expect(posts[3]?.parcels[0]).toMatchObject({ seq: 2, frames: [{ data: 'two' }] })
  })

  it('drops a stream the broker no longer serves', async () => {
    const { uplink, posts } = harness()
    const a = uplink.open('a')
    void a.write(Buffer.from('one'))
    await tick()
    posts[0]?.ok(['a'])
    await tick()
    expect(a.signal.aborted).toBe(true)
    expect(await a.write(Buffer.from('two'))).toBe(false)
    await tick()
    expect(posts).toHaveLength(1)
  })

  it('stops retrying what was cancelled, releasing its writer', async () => {
    const { uplink, posts } = harness()
    const a = uplink.open('a')
    const write = a.write(bytes(3 << 20))
    await tick()
    uplink.drop('a')
    expect(await write).toBe(false)
    for (const p of posts) p.fail()
    await tick(700)
    expect(posts).toHaveLength(3)
  })

  it.each([401, 403, 404, 400])('gives the connection up on %i', async (code) => {
    const { uplink, posts, fatal } = harness()
    void uplink.open('a').write(Buffer.from('x'))
    await tick()
    posts[0]?.status(code)
    await tick()
    expect(fatal).toEqual([`uplink rejected: ${code}`])
  })

  it('sends heartbeats while every slot is taken', async () => {
    const posts: string[] = []
    const ac = new AbortController()
    const uplink = new Uplink({
      brokerUrl: 'http://broker',
      secret: 's',
      connId: 'c',
      window: WINDOW,
      signal: ac.signal,
      onFatal: () => undefined,
      heartbeatMs: 20,
      post: (_url, init) => {
        posts.push(init.body)
        return init.body === '{"parcels":[]}'
          ? Promise.resolve({ status: 200, body: '{}' })
          : new Promise(() => undefined)
      },
    })
    cleanups.push(() => {
      ac.abort()
      uplink.stop()
    })
    for (let i = 0; i < 20; i++) void uplink.open(`s${i}`).write(Buffer.from('x'))
    await tick(70)
    expect(posts.filter((b) => b !== '{"parcels":[]}')).toHaveLength(8)
    expect(posts.filter((b) => b === '{"parcels":[]}').length).toBeGreaterThanOrEqual(2)
  })

  it('splits a large WebSocket message and keeps message order', async () => {
    const { uplink, posts } = harness()
    const ws = uplink.open('ws')
    ws.send({ t: 'ws-ack', ok: true })
    ws.sendMessage(Buffer.from('é'.repeat(150 << 10)), false)
    ws.sendMessage(Buffer.from([0xff]), true)
    await tick()
    const frames: OutboundFrame[] = []
    for (let i = 0; i < 2; i++) {
      frames.push(...posts[i]!.parcels[0]!.frames)
      posts[i]?.ok()
      await tick()
    }
    const messages: Array<{ text: Buffer; bin: boolean }> = []
    let partial: Buffer[] = []
    for (const f of frames) {
      if (f.t !== 'ws-msg') continue
      partial.push(decodeBytes(f.data, f.enc))
      if (f.more) continue
      messages.push({ text: Buffer.concat(partial), bin: f.bin === true })
      partial = []
    }
    expect(messages).toHaveLength(2)
    expect(messages[0]?.text.toString()).toBe('é'.repeat(150 << 10))
    expect(messages[1]).toEqual({ text: Buffer.from([0xff]), bin: true })
  })
})
