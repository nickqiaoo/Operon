import { decodeBytes, type ReqFrame, type WireHeaders } from './frames.js'
import type { UplinkStream } from './uplink.js'

// handleReq replays one tunneled request against the local backend and streams the
// response back as res-head / res-chunk* / res-end (or res-error). The body is never
// buffered whole: the local read is paused while the stream's buffer is full.

export interface ForwardContext {
  brokerUrl: string
  secret: string
  connId: string
  localBase: string
  localToken?: string
  delegationTunnelToken?: string
}

/** Attempts at opening a body pull; once it opened it cannot be asked for again. */
const BODY_PULL_ATTEMPTS = 3
const BODY_PULL_RETRY_MS = 500

class BodyUnavailable extends Error {}

export async function handleReq(f: ReqFrame, stream: UplinkStream, ctx: ForwardContext): Promise<void> {
  try {
    const headers = buildHeaders(f.headers)
    // Force identity encoding: gzip-through-tunnel would double-handle compression.
    headers.delete('accept-encoding')
    // This header is created by the trusted tunnel agent, never forwarded from
    // the browser. The local server uses it to distinguish remote traffic from
    // loopback Electron traffic before applying its E2EE policy.
    headers.delete('x-operon-remote-tunnel')
    headers.set('x-operon-remote-tunnel', '1')
    // Same trust rule as the tunnel marker: the local-backend token is minted
    // here, never forwarded from the browser — strip any client-sent value.
    headers.delete('x-operon-token')
    if (ctx.localToken) headers.set('x-operon-token', ctx.localToken)
    // Broker stamps the source machine on requests another machine of the
    // account makes (and strips any caller-sent copy); the token proves to the
    // local server that the stamp came through this agent.
    headers.delete('x-operon-delegation-tunnel')
    if (ctx.delegationTunnelToken && headers.has('x-operon-delegation-source')) {
      headers.set('x-operon-delegation-tunnel', ctx.delegationTunnelToken)
    }

    const url = ctx.localBase + f.path + (f.query ?? '')
    const body = f.bodyRef ? await pullBody(f.id, stream.signal, ctx) : inlineBody(f)
    const init: RequestInit & { duplex?: 'half' } = {
      method: f.method,
      headers,
      body,
      signal: stream.signal,
      ...(headers.has('x-operon-delegation-tunnel') ? { redirect: 'error' } : {}),
      duplex: body ? 'half' : undefined,
    }
    const res = await fetch(url, init)
    stream.send({ t: 'res-head', status: res.status, headers: dumpHeaders(res.headers) })

    if (res.body) {
      const reader = res.body.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (!(await stream.write(value))) {
          void reader.cancel().catch(() => undefined)
          return
        }
      }
    }
    stream.send({ t: 'res-end' })
  } catch (err) {
    // Nobody is waiting for the answer any more.
    if (stream.signal.aborted) return
    stream.send({
      t: 'res-error',
      status: 502,
      code: err instanceof BodyUnavailable ? 'body_unavailable' : 'local_unreachable',
      message: err instanceof Error ? err.message : String(err),
    })
  }
}

function inlineBody(f: ReqFrame): ArrayBuffer | undefined {
  const bytes = decodeBytes(f.body, f.enc)
  return bytes.length > 0 ? new Uint8Array(bytes).buffer : undefined
}

/**
 * A body too large for the `req` frame, read straight off the browser's upload. The
 * broker cuts a pull it cannot complete, so the local request fails rather than
 * receiving part of a body as if it were the whole.
 */
async function pullBody(
  id: string, signal: AbortSignal, ctx: ForwardContext,
): Promise<ReadableStream<Uint8Array>> {
  const url = `${ctx.brokerUrl}/agent/body?connId=${encodeURIComponent(ctx.connId)}&id=${encodeURIComponent(id)}`
  let reason = ''
  for (let attempt = 0; attempt < BODY_PULL_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, BODY_PULL_RETRY_MS))
    signal.throwIfAborted()
    try {
      const res = await fetch(url, { headers: { authorization: `Bearer ${ctx.secret}` }, signal })
      if (res.ok && res.body) return res.body
      void res.body?.cancel().catch(() => undefined)
      reason = `broker answered ${res.status}`
      if (res.status < 500) break
    } catch (err) {
      if (signal.aborted) throw err
      reason = err instanceof Error ? err.message : String(err)
    }
  }
  throw new BodyUnavailable(`could not read the request body: ${reason}`)
}

function buildHeaders(rec?: WireHeaders): Headers {
  const h = new Headers()
  if (rec) {
    for (const [k, vals] of Object.entries(rec)) {
      for (const v of vals) h.append(k, v)
    }
  }
  return h
}

function dumpHeaders(h: Headers): WireHeaders {
  const out: WireHeaders = {}
  h.forEach((value, key) => {
    out[key] = [value]
  })
  const cookies = h.getSetCookie()
  if (cookies.length > 0) out['set-cookie'] = cookies
  return out
}
