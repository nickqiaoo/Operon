// Wire frames, mirrored from the Go broker (broker/frames.go). Broker and node are
// released together: there is one protocol version and no negotiation.
// Headers travel as Record<string, string[]> to preserve multi-value (e.g. Set-Cookie).

export const TUNNEL_PROTOCOL = 2

export type WireHeaders = Record<string, string[]>

// --- broker → node, as SSE events on the downlink ---

export interface WelcomeFrame {
  t: 'welcome'
  protocol: number
  connId: string
  sessionId: string
  userId: string
  nodeId: string
  heartbeatMs: number
  /** Flow-control window every stream starts with, in body bytes. */
  window: number
}

export interface ReqFrame {
  t: 'req'
  id: string
  method: string
  path: string
  query?: string
  headers?: WireHeaders
  body?: string
  enc?: string
  /** The body is not in this frame: fetch it at GET /agent/body. */
  bodyRef?: boolean
}

/** The browser of this request is gone. */
export interface CancelFrame {
  t: 'cancel'
  id: string
  reason?: string
}

/** The browser read `bytes` more of this stream: that much more may be sent. */
export interface WindowFrame {
  t: 'window'
  id: string
  bytes: number
}

export interface CloseFrame {
  t: 'close'
  code: string
  message?: string
}

export interface WSOpenFrame {
  t: 'ws-open'
  id: string
  path: string
  query?: string
  headers?: WireHeaders
}

/** One fragment of a WebSocket message; `more` marks every fragment but the last. */
export interface WSMsgFrame {
  t: 'ws-msg'
  id: string
  data?: string
  enc?: string
  bin?: boolean
  more?: boolean
}

export interface WSCloseFrame {
  t: 'ws-close'
  id: string
  wsCode?: number
  reason?: string
}

/** Anything the broker may send. The catch-all `{ t: string }` keeps JSON.parse typed. */
export type InboundFrame =
  | WelcomeFrame
  | ReqFrame
  | CancelFrame
  | WindowFrame
  | CloseFrame
  | WSOpenFrame
  | WSMsgFrame
  | WSCloseFrame
  | { t: 'ping' }
  | { t: string }

// --- node → broker, inside the parcels of POST /agent/up ---

/** Frames that carry no body bytes, and so use no window. */
export type ControlFrame =
  | { t: 'res-head'; status: number; headers: WireHeaders }
  | { t: 'res-end' }
  | { t: 'res-error'; status?: number; code: string; message: string }
  | { t: 'ws-ack'; ok: boolean; code?: string }
  | { t: 'ws-close'; wsCode?: number; reason?: string }

export type DataFrame =
  | { t: 'res-chunk'; data: string; enc?: string }
  | { t: 'ws-msg'; data: string; enc?: string; bin?: boolean; more?: boolean }

export type OutboundFrame = ControlFrame | DataFrame

/** Frames of ONE stream, sent under one of its sequence numbers. */
export interface Parcel {
  id: string
  seq: number
  frames: OutboundFrame[]
}

export interface EncodedPiece {
  data: string
  enc?: 'base64'
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * Bytes as wire strings: text as it is, anything else base64. Bytes cut in the middle
 * of a character (a slice of a longer text) become up to three pieces, so one split
 * character does not turn the whole slice into base64.
 */
export function encodeBytes(bytes: Uint8Array): EncodedPiece[] {
  if (bytes.length === 0) return []
  let start = 0
  while (start < 3 && start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1
  let end = bytes.length
  for (let back = 1; back <= 3 && bytes.length - back >= start; back++) {
    const b = bytes[bytes.length - back] ?? 0
    if ((b & 0xc0) === 0x80) continue
    const width = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    if (width > back) end = bytes.length - back
    break
  }
  let text: string
  try {
    text = utf8Decoder.decode(bytes.subarray(start, end))
  } catch {
    return [base64Piece(bytes)]
  }
  const pieces: EncodedPiece[] = []
  if (start > 0) pieces.push(base64Piece(bytes.subarray(0, start)))
  if (text !== '') pieces.push({ data: text })
  if (end < bytes.length) pieces.push(base64Piece(bytes.subarray(end)))
  return pieces
}

function base64Piece(bytes: Uint8Array): EncodedPiece {
  return { data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'), enc: 'base64' }
}

export function decodeBytes(data: string | undefined, enc: string | undefined): Buffer {
  if (!data) return Buffer.alloc(0)
  return Buffer.from(data, enc === 'base64' ? 'base64' : 'utf-8')
}
