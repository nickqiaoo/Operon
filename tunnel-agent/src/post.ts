import http from 'node:http'
import https from 'node:https'

// POSTs to the broker, over sockets kept open between them. Global fetch closes an
// idle socket after 4 seconds, which would put a fresh TLS handshake (three round
// trips) in front of the first words of a reply. The node's heartbeat keeps at least
// one of these warm; last-in-first-out reuse keeps picking that one.
const options = {
  keepAlive: true,
  keepAliveMsecs: 15_000,
  scheduling: 'lifo' as const,
  maxSockets: 32,
  maxFreeSockets: 8,
  timeout: 60_000,
}
const httpAgent = new http.Agent(options)
const httpsAgent = new https.Agent(options)

/** A response larger than this is not the broker's. */
const MAX_RESPONSE_BYTES = 1 << 20

export interface PostResult {
  status: number
  body: string
}

export function postJson(
  url: string,
  init: {
    token: string
    body: string
    timeoutMs: number
    signal: AbortSignal
  },
): Promise<PostResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const secure = target.protocol === 'https:'
    const payload = Buffer.from(init.body, 'utf-8')
    const req = (secure ? https : http).request(target, {
      method: 'POST',
      agent: secure ? httpsAgent : httpAgent,
      headers: {
        authorization: `Bearer ${init.token}`,
        'content-type': 'application/json',
        'content-length': payload.length,
      },
      signal: init.signal,
    })
    // The whole exchange, not socket idleness: a POST that trickles must also end.
    const timer = setTimeout(() => req.destroy(new Error('timeout')), init.timeoutMs)
    timer.unref()
    const fail = (err: Error): void => {
      clearTimeout(timer)
      reject(err)
    }
    req.on('error', fail)
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) req.destroy(new Error('response too large'))
        else chunks.push(chunk)
      })
      res.on('error', fail)
      res.on('aborted', () => fail(new Error('aborted')))
      res.on('end', () => {
        clearTimeout(timer)
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') })
      })
    })
    req.end(payload)
  })
}
