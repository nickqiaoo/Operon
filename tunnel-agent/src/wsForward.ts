import WebSocket, { type RawData } from 'ws'
import { decodeBytes, type WireHeaders, type WSMsgFrame, type WSOpenFrame } from './frames.js'
import type { UplinkStream } from './uplink.js'
import type { ForwardContext } from './forward.js'

// wsForward tunnels a browser WebSocket (relayed by the broker as a ws-open/ws-msg/
// ws-close stream) to the matching local backend WS — e.g. /api/terminal/ws. Messages
// pipe both ways until either side closes.

/** Output held for a browser that reads slowly before the local side is paused. */
const PAUSE_BYTES = 4 << 20
const RESUME_BYTES = 1 << 20
/** A browser message larger than this is refused (the broker's own limit). */
const MAX_MESSAGE_BYTES = 16 << 20

/** The local half of one tunneled WebSocket. */
export class LocalWS {
  private readonly local: WebSocket
  /** Browser messages that arrived before the local socket opened. */
  private pending: Array<{ data: Buffer; bin: boolean }> = []
  private partial: Buffer[] = []
  private partialBytes = 0
  private opened = false
  private closed = false
  private paused = false

  constructor(
    f: WSOpenFrame,
    private readonly stream: UplinkStream,
    ctx: ForwardContext,
    onClosed: () => void,
  ) {
    const url = ctx.localBase.replace(/^http/, 'ws') + f.path + (f.query ?? '')
    // Another machine of the account opening this one's terminal: Broker stamps
    // which machine (and its key); the tunnel token vouches the stamp came through here.
    const source = headerValue(f.headers, 'x-operon-delegation-source')
    const sourceKey = headerValue(f.headers, 'x-operon-delegation-public-key')
    this.local = new WebSocket(url, {
      headers: {
        'x-operon-remote-tunnel': '1',
        ...(ctx.localToken ? { 'x-operon-token': ctx.localToken } : {}),
        ...(source && sourceKey && ctx.delegationTunnelToken
          ? {
              'x-operon-delegation-source': source,
              'x-operon-delegation-public-key': sourceKey,
              'x-operon-delegation-tunnel': ctx.delegationTunnelToken,
            }
          : {}),
      },
    })
    this.local.on('open', () => {
      this.opened = true
      stream.send({ t: 'ws-ack', ok: true })
      for (const m of this.pending.splice(0)) this.deliver(m.data, m.bin)
    })
    this.local.on('message', (data: RawData, bin: boolean) => {
      stream.sendMessage(toBuffer(data), bin)
      this.throttle()
    })
    this.local.on('close', (code: number, reason: Buffer) => {
      this.closed = true
      stream.send({ t: 'ws-close', wsCode: code || 1000, reason: reason.toString('utf-8') })
      onClosed()
    })
    this.local.on('error', (err: Error) => {
      // Before open: the local backend was never reachable. After: 'close' follows.
      if (this.opened || this.closed) return
      this.closed = true
      stream.send({ t: 'ws-ack', ok: false, code: 'local_unreachable' })
      stream.send({ t: 'ws-close', wsCode: 1011, reason: err.message.slice(0, 100) })
    })
    // The browser side is gone (or the tunnel is): nobody is left to talk to.
    stream.signal.addEventListener('abort', () => this.close(), { once: true })
  }

  /** One fragment of a browser→local message. */
  receive(f: WSMsgFrame): void {
    const data = decodeBytes(f.data, f.enc)
    this.partialBytes += data.length
    if (this.partialBytes > MAX_MESSAGE_BYTES) {
      this.close(1009)
      return
    }
    this.partial.push(data)
    if (f.more) return
    const message = this.partial.length === 1 ? data : Buffer.concat(this.partial)
    this.partial = []
    this.partialBytes = 0
    if (this.opened) this.deliver(message, f.bin === true)
    else this.pending.push({ data: message, bin: f.bin === true })
  }

  close(code = 1000): void {
    this.pending = []
    try {
      this.local.close(code)
    } catch {
      // ignore
    }
  }

  private deliver(data: Buffer, bin: boolean): void {
    if (this.local.readyState === WebSocket.OPEN) this.local.send(data, { binary: bin })
  }

  private throttle(): void {
    if (this.paused || this.stream.queuedBytes < PAUSE_BYTES) return
    this.paused = true
    this.local.pause()
    this.stream.whenBelow(RESUME_BYTES, () => {
      this.paused = false
      this.local.resume()
    })
  }
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

function headerValue(headers: WireHeaders | undefined, name: string): string | undefined {
  if (!headers) return undefined
  for (const [key, values] of Object.entries(headers)) {
    if (key.toLowerCase() === name && values.length > 0) return values[0]
  }
  return undefined
}
