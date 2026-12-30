import { handleReq, type ForwardContext } from './forward.js'
import { Uplink } from './uplink.js'
import { LocalWS } from './wsForward.js'
import {
  TUNNEL_PROTOCOL,
  type CancelFrame,
  type CloseFrame,
  type InboundFrame,
  type ReqFrame,
  type WelcomeFrame,
  type WindowFrame,
  type WSCloseFrame,
  type WSMsgFrame,
  type WSOpenFrame,
} from './frames.js'

export interface AgentOptions {
  /** Broker HTTP(S) base, e.g. https://broker.example.com (no trailing path). */
  brokerUrl: string
  secret: string
  nodeId: string
  label: string
  localBase: string
  /**
   * Startup token of the local backend (server/src/services/api-token.ts).
   * Attached to every forwarded request/WS so tunneled traffic passes the
   * /api/* token gate. The embedded caller passes it in-process; a standalone
   * agent reads it from ~/.operon/run/api-token.
   */
  localToken?: string
  delegationTunnelToken?: string
  delegationPublicKey?: string
  /** Hardware/OS device kind reported to Broker (e.g. `macmini`, `server`). */
  device?: string | (() => Promise<string | undefined>)
  /** The tunnel is up, the first time or again. */
  onConnected?: () => void
  /**
   * The broker refused this token — it is revoked, or was minted by a different
   * broker than the one this build talks to. Reconnecting cannot fix either, so
   * the agent stops; this is how the embedded caller learns that the silence is
   * permanent and the user has to sign in again.
   */
  onAuthRejected?: () => void
}

const MAX_BACKOFF_MS = 15_000
/**
 * The broker writes a ping on the SSE downlink every 15s. A stream that has gone
 * this long without any frame is dead in a way the socket never reported — a
 * proxy or CDN between us and the broker kept the client side open after the
 * origin went away (seen when the broker restarts behind a local proxy: the node
 * sat "connected" while the broker had no record of it). Tear it down and
 * reconnect.
 */
const DOWNLINK_STALL_MS = 60_000
const DOWNLINK_CHECK_MS = 15_000

/** Handle to stop an embedded agent (e.g. on logout, when run in-process). */
export interface AgentHandle {
  stop(): void
}

// startAgent keeps the node↔broker tunnel up over HTTP — an SSE downlink for small
// frames from the broker, a POST per stream for frames back (uplink.ts), and a GET for
// each request body too large for a frame — reconnecting with backoff. (No WebSocket:
// proxies mangle the upgrade.)
//
// Each attempt owns its streams, so a drop releases the previous attempt's requests.
// Their ids belong to a dead connection and their output has nowhere to go, but the
// LOCAL work continues — see the note in teardown().
export function startAgent(opts: AgentOptions): AgentHandle {
  let stopped = false
  let backoff = 500
  let current: AbortController | null = null

  const connect = async (): Promise<void> => {
    const ac = new AbortController()
    current = ac
    let live: { uplink: Uplink; ctx: ForwardContext } | null = null
    const sockets = new Map<string, LocalWS>()

    let torn = false
    let stallTimer: ReturnType<typeof setInterval> | null = null
    const teardown = (): void => {
      if (torn) return
      torn = true
      if (stallTimer) clearInterval(stallTimer)
      stallTimer = null
      // Dropping the streams aborts the local fetches: it stops US reading them, it
      // does not kill the work behind them. Chat turns in particular run to completion
      // and persist locally (server/src/routes/ai.ts deliberately ignores the request
      // signal), so a tunnel drop costs a re-attach, never a lost turn.
      live?.uplink.stop()
      live = null
      sockets.clear()
      ac.abort()
    }

    const welcome = (w: WelcomeFrame): void => {
      if (w.protocol !== TUNNEL_PROTOCOL) {
        throw new Error(`broker speaks tunnel protocol ${w.protocol}, this build ${TUNNEL_PROTOCOL}`)
      }
      if (live || !w.connId) return
      backoff = 500
      console.log(`[agent] connected as user=${w.userId} node=${w.nodeId}`)
      // The front router (OpenResty) sends every request naming this connId to the
      // instance that holds its downlink.
      live = {
        uplink: new Uplink({
          brokerUrl: opts.brokerUrl,
          secret: opts.secret,
          connId: w.connId,
          window: w.window,
          signal: ac.signal,
          onFatal: teardown,
        }),
        ctx: {
          brokerUrl: opts.brokerUrl,
          secret: opts.secret,
          connId: w.connId,
          localBase: opts.localBase,
          localToken: opts.localToken,
          delegationTunnelToken: opts.delegationTunnelToken,
        },
      }
      opts.onConnected?.()
    }

    const dispatch = (f: InboundFrame): void => {
      if (f.t === 'welcome') {
        welcome(f as WelcomeFrame)
        return
      }
      if (f.t === 'close') {
        const c = f as CloseFrame
        console.warn(`[agent] broker closed: ${c.code} ${c.message ?? ''}`)
        if (
          c.code === 'superseded' ||
          c.code === 'unauthorized' ||
          c.code === 'unsupported_version' ||
          c.code === 'revoked'
        ) {
          stopped = true
          if (c.code === 'unauthorized' || c.code === 'revoked') opts.onAuthRejected?.()
        }
        return
      }
      if (!live) return
      const { uplink, ctx } = live
      switch (f.t) {
        case 'req': {
          const req = f as ReqFrame
          void handleReq(req, uplink.open(req.id), ctx)
          break
        }
        case 'cancel':
          uplink.drop((f as CancelFrame).id)
          break
        case 'window': {
          const w = f as WindowFrame
          uplink.grant(w.id, w.bytes)
          break
        }
        case 'ws-open': {
          const open = f as WSOpenFrame
          const forget = (): void => {
            sockets.delete(open.id)
          }
          sockets.set(open.id, new LocalWS(open, uplink.open(open.id), ctx, forget))
          break
        }
        case 'ws-msg': {
          const m = f as WSMsgFrame
          sockets.get(m.id)?.receive(m)
          break
        }
        case 'ws-close':
          uplink.drop((f as WSCloseFrame).id)
          break
        default:
          // `ping` included: it only has to arrive, so a dead socket surfaces.
          break
      }
    }

    try {
      // 1) Open the SSE downlink.
      const device = typeof opts.device === 'function' ? await opts.device().catch(() => undefined) : opts.device
      const downRes = await fetch(
        `${opts.brokerUrl}/agent/down?v=${TUNNEL_PROTOCOL}&label=${encodeURIComponent(opts.label)}`,
        {
          method: 'GET',
          headers: {
            authorization: `Bearer ${opts.secret}`,
            accept: 'text/event-stream',
            ...(opts.delegationPublicKey ? { 'x-operon-delegation-public-key': opts.delegationPublicKey } : {}),
            ...(device ? { 'x-operon-device': device } : {}),
          },
          signal: ac.signal,
        },
      )
      if (!downRes.ok || !downRes.body) {
        if (downRes.status === 401 || downRes.status === 403) {
          stopped = true
          opts.onAuthRejected?.()
        }
        throw new Error(`downlink failed: ${downRes.status}`)
      }

      // 2) Read SSE events; the first is `welcome` (carries connId) → open the uplink.
      const reader = downRes.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buf = ''
      let lastFrameAt = Date.now()
      stallTimer = setInterval(() => {
        if (torn) return
        if (Date.now() - lastFrameAt < DOWNLINK_STALL_MS) return
        console.warn(`[agent] downlink silent for ${Math.round((Date.now() - lastFrameAt) / 1000)}s; reconnecting`)
        teardown()
      }, DOWNLINK_CHECK_MS)
      stallTimer.unref?.()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        lastFrameAt = Date.now()
        buf += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          const data = parseSSEData(block)
          if (data === null) continue
          let f: InboundFrame
          try {
            f = JSON.parse(data) as InboundFrame
          } catch {
            continue
          }
          dispatch(f)
        }
      }
      // downlink ended → connection is over
    } catch (err) {
      if (!ac.signal.aborted) {
        console.error(`[agent] connection error: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      teardown()
      if (!stopped) scheduleReconnect()
    }
  }

  const scheduleReconnect = (): void => {
    const jitter = Math.floor(backoff * 0.3 * Math.random())
    const delay = backoff + jitter
    console.log(`[agent] reconnecting in ${delay}ms`)
    setTimeout(() => void connect(), delay)
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
  }

  void connect()

  return {
    stop(): void {
      stopped = true
      try {
        current?.abort()
      } catch {
        // ignore
      }
    },
  }
}

/** Extract the joined `data:` payload from one SSE event block (ignores comments). */
function parseSSEData(block: string): string | null {
  const parts: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith('data:')) {
      parts.push(line.slice(line.startsWith('data: ') ? 6 : 5))
    }
  }
  return parts.length > 0 ? parts.join('\n') : null
}
