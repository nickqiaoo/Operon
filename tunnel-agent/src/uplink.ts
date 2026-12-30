import { encodeBytes, type ControlFrame, type OutboundFrame, type Parcel } from './frames.js'
import { postJson, type PostResult } from './post.js'

// uplink.ts is the node→broker direction. Frames travel in discrete JSON POSTs, not
// down one endless request body: CDNs and corporate proxies hold a request body until
// it is complete, so one that never ends never arrives.
//
// Every request or WebSocket of the tunnel is its own stream with its own order, so no
// stream ever waits for another:
//
//   * A stream numbers its parcels and has a few in flight at once, so it is not limited
//     to one per round trip. The broker puts them back in order; streams overtake each
//     other freely.
//   * A retry re-sends the same parcel under the same seq; the broker drops a repeat.
//   * A stream may have `window` body bytes the browser has not read yet. A browser
//     that reads slowly stops its own stream and nothing else.
//   * A few POST slots are closed to streams with a lot queued, so a large download
//     cannot keep a chat's next words waiting.

/** Body bytes in one POST. Bounds how long one POST occupies a slow uplink. */
const PARCEL_BYTES = 256 << 10
/** Distinct POSTs in flight, and how many of those may carry bulk data. */
const MAX_POSTS = 8
const MAX_BULK_POSTS = 3
/**
 * How far a stream's newest parcel may be ahead of its oldest unacknowledged one
 * (broker/stream.go maxParcelsAhead). Parcels in between that were already
 * acknowledged still count: the broker is holding them.
 */
const MAX_PARCELS_AHEAD = 3
/**
 * A trickling stream waits this long before overtaking its own last POST, so words
 * arrive evenly spaced instead of three at once and then nothing for a round trip.
 */
const PARCEL_SPACING_MS = 80
/** A stream with more than this queued is bulk. */
const BULK_BYTES = 64 << 10
/** A whole response up to this size may share a POST with others, up to MERGE_BYTES. */
const SMALL_RESPONSE_BYTES = 16 << 10
const MERGE_BYTES = 64 << 10
/** How much of one stream is held here before the local read is paused. */
const BUFFER_BYTES = 1 << 20
/**
 * How long a response head waits for its body. Most answers are whole within this,
 * and then take one round trip instead of two.
 */
const HEAD_DELAY_MS = 5

/**
 * The broker has no socket to probe on this leg: these are the only evidence that a
 * quiet node is still there. They are sent on their own clock, never behind data, and
 * the broker gives up after three of them went missing.
 */
const HEARTBEAT_MS = 15_000
const HEARTBEAT_TIMEOUT_MS = 10_000

const RETRY_BASE_MS = 500
const RETRY_MAX_MS = 5_000
/** A POST gets this long, plus its size at the slowest uplink worth waiting for. */
const POST_TIMEOUT_MS = 10_000
const SLOWEST_BYTES_PER_MS = 16

/** The connection is gone, or the broker does not understand us: only a new one helps. */
const FATAL_STATUSES = new Set([400, 401, 403, 404, 409, 413, 426])

export interface UplinkOptions {
  brokerUrl: string
  secret: string
  connId: string
  window: number
  /** Aborted when the connection tears down. */
  signal: AbortSignal
  /** The connection is unrecoverable; the caller should tear down and reconnect. */
  onFatal: (reason: string) => void
  post?: typeof postJson
  heartbeatMs?: number
}

type Item =
  | { kind: 'frame'; frame: ControlFrame }
  | { kind: 'chunk'; bytes: Uint8Array }
  | { kind: 'ws'; bytes: Uint8Array; bin: boolean }

/** One request's response, or one WebSocket's node→browser direction. */
export class UplinkStream {
  /** Aborted once the broker no longer wants this stream, or the connection ended. */
  readonly signal: AbortSignal

  /** @internal */ seq = 0
  /** @internal Sequence numbers sent and not acknowledged yet. */
  readonly unacked = new Set<number>()
  /** @internal */ ended = false
  /** @internal */ dropped = false
  /** @internal */ servedAt = 0
  private lastTakenAt = 0
  /** @internal */ queuedBytes = 0
  private credit: number
  private corked = false
  private items: Item[] = []
  private waiters: Array<() => void> = []
  private readonly ac = new AbortController()

  constructor(
    readonly id: string,
    window: number,
    private readonly onQueued: () => void,
  ) {
    this.credit = window
    this.signal = this.ac.signal
  }

  /** Queue a frame that carries no body bytes. */
  send(frame: ControlFrame): void {
    if (this.dropped || this.ended) return
    if (frame.t === 'res-end' || frame.t === 'res-error' || frame.t === 'ws-close') this.ended = true
    if (frame.t === 'res-head') {
      this.corked = true
      setTimeout(() => {
        this.corked = false
        this.onQueued()
      }, HEAD_DELAY_MS)
    }
    this.items.push({ kind: 'frame', frame })
    this.onQueued()
  }

  /** Queue response body bytes. Resolves once there is room for more; false when dropped. */
  async write(bytes: Uint8Array): Promise<boolean> {
    if (bytes.length > 0) this.push({ kind: 'chunk', bytes })
    while (this.queuedBytes > BUFFER_BYTES && !this.dropped) {
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
    return !this.dropped
  }

  /** Queue one whole WebSocket message. */
  sendMessage(bytes: Uint8Array, bin: boolean): void {
    this.push({ kind: 'ws', bytes, bin })
  }

  /** Call `fn` once, when less than `bytes` are queued. */
  whenBelow(bytes: number, fn: () => void): void {
    const check = (): void => {
      if (this.dropped || this.queuedBytes < bytes) fn()
      else this.waiters.push(check)
    }
    check()
  }

  private push(item: Extract<Item, { bytes: Uint8Array }>): void {
    if (this.dropped || this.ended) return
    this.items.push(item)
    this.queuedBytes += item.bytes.length
    this.onQueued()
  }

  /** @internal Something can be sent now. */
  get ready(): boolean {
    const first = this.items[0]
    if (!first || this.dropped) return false
    if (this.unacked.size > 0 && this.seq + 1 - Math.min(...this.unacked) >= MAX_PARCELS_AHEAD) return false
    if (this.corked && !this.ended && this.queuedBytes < SMALL_RESPONSE_BYTES) return false
    return first.kind === 'frame' || first.bytes.length === 0 || this.credit > 0
  }

  /** @internal How long until a trickling stream may overtake its own last POST. */
  get waitMs(): number {
    if (this.unacked.size === 0 || this.ended || isBulk(this)) return 0
    return Math.max(0, this.lastTakenAt + PARCEL_SPACING_MS - Date.now())
  }

  /** @internal The whole rest of the stream is queued, is small, and may be sent. */
  get smallAndWhole(): boolean {
    return this.ended && this.queuedBytes <= SMALL_RESPONSE_BYTES && this.queuedBytes <= this.credit
  }

  /** @internal Nothing is left to send, ever. */
  get finished(): boolean {
    return this.ended && this.items.length === 0 && this.unacked.size === 0
  }

  /** @internal */
  grant(bytes: number): void {
    this.credit += bytes
  }

  /** @internal Take the frames of the next parcel. */
  take(): { parcel: Parcel; bytes: number } {
    let room = Math.min(this.credit, PARCEL_BYTES)
    const frames: OutboundFrame[] = []
    let chunks: Uint8Array[] = []
    let bytes = 0
    const flushChunks = (): void => {
      // Joined first: many small chunks make one frame, and a character split between
      // two of them is whole again.
      for (const piece of encodeBytes(join(chunks))) frames.push({ t: 'res-chunk', ...piece })
      chunks = []
    }
    let taken = 0
    for (; taken < this.items.length; taken++) {
      const item = this.items[taken]
      if (!item) break
      if (item.kind === 'frame') {
        flushChunks()
        frames.push(item.frame)
        continue
      }
      if (item.bytes.length > 0 && room === 0) break
      const part = item.bytes.subarray(0, room)
      const whole = part.length === item.bytes.length
      if (item.kind === 'chunk') {
        chunks.push(part)
      } else {
        const pieces = encodeBytes(part)
        if (pieces.length === 0) pieces.push({ data: '' })
        pieces.forEach((piece, i) =>
          frames.push({
            t: 'ws-msg',
            ...piece,
            ...(item.bin ? { bin: true } : {}),
            ...(!whole || i < pieces.length - 1 ? { more: true } : {}),
          }),
        )
      }
      room -= part.length
      bytes += part.length
      if (!whole) {
        item.bytes = item.bytes.subarray(part.length)
        break
      }
    }
    flushChunks()
    this.items.splice(0, taken)
    this.credit -= bytes
    this.queuedBytes -= bytes
    this.unacked.add(++this.seq)
    this.lastTakenAt = Date.now()
    if (bytes > 0) this.wake()
    return { parcel: { id: this.id, seq: this.seq, frames }, bytes }
  }

  /** @internal */
  drop(): void {
    if (this.dropped) return
    this.dropped = true
    this.items = []
    this.queuedBytes = 0
    this.wake()
    this.ac.abort()
  }

  private wake(): void {
    const waiters = this.waiters
    this.waiters = []
    for (const fn of waiters) fn()
  }
}

export class Uplink {
  private readonly streams = new Map<string, UplinkStream>()
  private readonly post: typeof postJson
  private readonly heartbeat: ReturnType<typeof setInterval>
  private posts = 0
  private bulkPosts = 0
  private clock = 0
  private scheduled = false
  private spacing: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  constructor(private readonly opts: UplinkOptions) {
    this.post = opts.post ?? postJson
    this.heartbeat = setInterval(() => void this.beat(), opts.heartbeatMs ?? HEARTBEAT_MS)
    this.heartbeat.unref?.()
  }

  open(id: string): UplinkStream {
    const stream = new UplinkStream(id, this.opts.window, () => this.schedule())
    if (this.stopped) stream.drop()
    else this.streams.set(id, stream)
    return stream
  }

  /** The broker read `bytes` more of a stream. */
  grant(id: string, bytes: number): void {
    const stream = this.streams.get(id)
    if (!stream) return
    stream.grant(bytes)
    this.schedule()
  }

  /** The broker no longer serves this stream. */
  drop(id: string): void {
    const stream = this.streams.get(id)
    if (!stream) return
    this.streams.delete(id)
    stream.drop()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    clearInterval(this.heartbeat)
    if (this.spacing) clearTimeout(this.spacing)
    const streams = [...this.streams.values()]
    this.streams.clear()
    for (const s of streams) s.drop()
  }

  /** Later in this tick, so frames queued together travel together. */
  private schedule(): void {
    if (this.scheduled || this.stopped) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.pump()
    })
  }

  private pump(): void {
    while (!this.stopped && this.posts < MAX_POSTS) {
      const next = this.pick()
      if (!next) return
      const bulk = isBulk(next)
      const streams = [next]
      if (next.smallAndWhole) {
        let total = next.queuedBytes
        for (const s of this.streams.values()) {
          if (s === next || !s.ready || !s.smallAndWhole || total + s.queuedBytes > MERGE_BYTES) continue
          total += s.queuedBytes
          streams.push(s)
        }
      }
      let bytes = 0
      const parcels: Parcel[] = []
      for (const s of streams) {
        const out = s.take()
        s.servedAt = ++this.clock
        parcels.push(out.parcel)
        bytes += out.bytes
      }
      void this.deliver(streams, parcels, bytes, bulk)
    }
  }

  /** Little to send first, then fewest POSTs in flight, then served longest ago. */
  private pick(): UplinkStream | null {
    let best: UplinkStream | null = null
    let wait = Infinity
    for (const s of this.streams.values()) {
      if (!s.ready) continue
      if (isBulk(s) && this.bulkPosts >= MAX_BULK_POSTS) continue
      if (s.waitMs > 0) wait = Math.min(wait, s.waitMs)
      else if (!best || rank(s, best) < 0) best = s
    }
    if (!best && wait < Infinity && !this.spacing) {
      this.spacing = setTimeout(() => {
        this.spacing = null
        this.pump()
      }, wait)
    }
    return best
  }

  private async deliver(streams: UplinkStream[], parcels: Parcel[], bytes: number, bulk: boolean): Promise<void> {
    this.posts += 1
    if (bulk) this.bulkPosts += 1
    const gone = await this.postWithRetry(streams, parcels, bytes)
    this.posts -= 1
    if (bulk) this.bulkPosts -= 1
    streams.forEach((s, i) => s.unacked.delete(parcels[i]?.seq ?? 0))
    for (const id of gone) this.drop(id)
    for (const s of streams) if (s.finished) this.streams.delete(s.id)
    this.schedule()
  }

  /**
   * Retry until it gets through. There is no attempt cap: giving up would drop part of
   * a response whose agent is still working, while the broker keeps the browser warm
   * and the stream catches up when the network returns. Other streams keep going.
   */
  private async postWithRetry(streams: UplinkStream[], parcels: Parcel[], bytes: number): Promise<string[]> {
    for (let attempt = 0; ; attempt++) {
      const live = parcels.filter((_, i) => streams[i]?.dropped === false)
      if (this.stopped || live.length === 0) return []
      let status: number | string
      try {
        const res = await this.send(live, POST_TIMEOUT_MS + bytes / SLOWEST_BYTES_PER_MS)
        if (res.status === 200) return parseGone(res.body)
        if (FATAL_STATUSES.has(res.status)) {
          this.fatal(`uplink rejected: ${res.status}`)
          return []
        }
        status = res.status
      } catch (err) {
        if (this.stopped || this.opts.signal.aborted) return []
        status = err instanceof Error ? err.message : String(err)
      }
      if (attempt === 2) console.warn(`[agent] uplink POST failing (${status}); retrying until it recovers`)
      await this.sleep(Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS))
    }
  }

  private async beat(): Promise<void> {
    try {
      const res = await this.send([], HEARTBEAT_TIMEOUT_MS)
      if (FATAL_STATUSES.has(res.status)) this.fatal(`heartbeat rejected: ${res.status}`)
    } catch {
      // The next one is 15 seconds away; the broker waits for three.
    }
  }

  private send(parcels: Parcel[], timeoutMs: number): Promise<PostResult> {
    return this.post(`${this.opts.brokerUrl}/agent/up?connId=${encodeURIComponent(this.opts.connId)}`, {
      token: this.opts.secret,
      body: JSON.stringify({ parcels }),
      timeoutMs,
      signal: this.opts.signal,
    })
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.opts.signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      this.opts.signal.addEventListener('abort', done)
    })
  }

  private fatal(reason: string): void {
    if (this.stopped) return
    console.error(`[agent] ${reason}`)
    this.opts.onFatal(reason)
  }
}

function isBulk(s: UplinkStream): boolean {
  return s.queuedBytes > BULK_BYTES
}

function rank(a: UplinkStream, b: UplinkStream): number {
  const bulk = Number(isBulk(a)) - Number(isBulk(b))
  return bulk || a.unacked.size - b.unacked.size || a.servedAt - b.servedAt
}

function join(chunks: Uint8Array[]): Uint8Array {
  return chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks)
}

function parseGone(body: string): string[] {
  try {
    const { gone } = JSON.parse(body) as { gone?: unknown }
    return Array.isArray(gone) ? gone.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}
