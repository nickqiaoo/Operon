import { cpaceTags, createCPaceShare, sameBytes, type CPaceShare, type CPaceTags } from './cpace.js'
import { base64ToBytes, bytesToBase64, utf8 } from './protocol.js'
import type { MachinePeer } from '../delegations.js'

/**
 * A device signed in to the account asking a machine for access, with no code
 * carried to it: it shows a number, and a person types the number on the machine
 * (or on a device the machine already trusts). Phones, browsers and the
 * account's other computers all ask this way.
 *
 *   device  → machine  who it is and its key (the claim), and its half of an exchange
 *   person  → machine  the number
 *   machine → device   who the machine is and its key (the card), its half, and a
 *                      proof that it was told the number
 *   device  → machine  a proof that it is the one showing it
 *
 * Broker relays all of it and is not trusted with any of it. The number is drawn
 * at random and never sent, and the two halves (cpace.ts) do not give it away, so
 * whoever wants to pass for either end has to guess it: one guess for each time it
 * is typed, three in all, a million numbers. Both ends are proven, which matters
 * to both: the device will take orders from that machine's screen, and between
 * two computers each opens its files and terminal to the other.
 *
 * Nor can it be allowed by reflex: the machine never shows the number, so
 * someone who stole the sign-in cannot talk the owner into a tap.
 */

/** Under `/api`. Inside `/e2ee/pair/`, which a device without keys may call. */
export const DEVICE_REQUEST_PATH = '/e2ee/pair/request'
/** The same for the account's other computers, which Broker knows by their own sign-in. */
export const MACHINE_REQUEST_PATH = '/delegations/pair/request'
export const DEVICE_REQUEST_ID = /^[0-9a-f]{32}$/
export const DEVICE_REQUEST_CODE_DIGITS = 6
export const DEVICE_REQUEST_TRIES = 3
/** How long the question stays up. */
export const DEVICE_REQUEST_TTL_MS = 5 * 60_000
const POLL_MS = 1_000

/** POST: asks. `claim` is JSON, kept as text so both ends vouch for the same bytes. */
export interface DeviceRequestStart {
  id: string
  claim: string
  share: string
}

/** GET `/:id`: how it is going. 404 once it is over and forgotten. */
export type DeviceRequestProgress =
  | { status: 'waiting' }
  /** A number was typed for the `attempt`th time: is it the one? */
  | { status: 'typed'; attempt: number; card: string; share: string; tag: string }
  | { status: 'rejected' }

/** POST `/:id/reply`: yes, with the proof, or no, with the half for the next try. 409: no such try (any more). */
export type DeviceRequestReply = { attempt: number; tag: string } | { attempt: number; share: string }

/** The card a phone or browser gets: whose files it is about to open, and with which key it seals from now on. */
export interface DeviceRequestCard {
  nodeId: string
  desktopId: string
  publicKey: string
}

/** What the machine lets its own window and its paired devices see. It does not know the number itself. */
export interface DeviceRequest {
  id: string
  /** `machine`: another computer, and the trust goes both ways. */
  kind: 'device' | 'machine'
  deviceName: string
  createdAt: number
  expiresAt: number
}

export type DeviceRequestApproval =
  | { ok: true }
  /**
   * `triesLeft` 0: the request is over. `unanswered`: the device has not said yet
   * whether the number is right (a locked phone). It is checked when it does.
   */
  | { ok: false; triesLeft: number; unanswered?: true }

export type DeviceRequestFailure =
  /** The machine cannot be asked: an older version, or nobody at a window there. A pairing code still works. */
  | 'unavailable'
  /** Somebody there just turned a request down. */
  | 'paused'
  /** Too many are waiting there already. */
  | 'busy'
  /** Turned down, or the number was wrong too often. */
  | 'declined'
  | 'expired'
  /** Could not reach the machine, or it did not make sense. */
  | 'failed'

export class DeviceRequestError extends Error {
  constructor(readonly reason: DeviceRequestFailure) {
    super(`Device request: ${reason}`)
    this.name = 'DeviceRequestError'
  }
}

/** What a computer's server tells its own window while it asks another one (`/delegations/local/pair/ask`). */
export type MachineAskEvent = { code: string } | { peer: MachinePeer } | { failed: DeviceRequestFailure }

interface Try {
  requestId: string
  attempt: number
  code: string
  nodeId: string
}

const sessionOf = ({ requestId, attempt, code, nodeId }: Try) => ({
  secret: code,
  context: utf8(nodeId),
  id: utf8(`operon.device-request.v1\n${requestId}\n${attempt}`),
})

/** The machine's side of one try: what goes to the device, and the proof to expect back. */
export function answerDeviceRequest(input: Try & { claim: string; card: string; share: string }): {
  share: string
  tag: string
  expected: Uint8Array
} {
  const session = sessionOf(input)
  const { scalar, share } = createCPaceShare(session)
  const theirs = base64ToBytes(input.share)
  const tags = cpaceTags({
    session,
    scalar,
    theirs,
    initiatorShare: theirs,
    responderShare: share,
    hello: utf8(input.claim),
    card: utf8(input.card),
  })
  return { share: bytesToBase64(share), tag: bytesToBase64(tags.responder), expected: tags.initiator }
}

/** The device's side: its proof, or null when the other end does not know the number. */
function checkAnswer(
  own: Try & { claim: string; half: CPaceShare },
  answer: Extract<DeviceRequestProgress, { status: 'typed' }>,
): string | null {
  let tags: CPaceTags
  let tag: Uint8Array
  try {
    const theirs = base64ToBytes(answer.share)
    tag = base64ToBytes(answer.tag)
    tags = cpaceTags({
      session: sessionOf(own),
      scalar: own.half.scalar,
      theirs,
      initiatorShare: own.half.share,
      responderShare: theirs,
      hello: utf8(own.claim),
      card: utf8(answer.card),
    })
  } catch {
    return null
  }
  return sameBytes(tag, tags.responder) ? bytesToBase64(tags.initiator) : null
}

/** Six digits, every number as likely as the next. */
function randomCode(): string {
  const range = 10 ** DEVICE_REQUEST_CODE_DIGITS
  const limit = Math.floor(2 ** 32 / range) * range
  for (;;) {
    const [value] = crypto.getRandomValues(new Uint32Array(1))
    if (value < limit) return String(value % range).padStart(DEVICE_REQUEST_CODE_DIGITS, '0')
  }
}

/** `path` below the request path. Null: no answer. Ends with the signal, except to send a `/cancel`. */
export type DeviceRequestTransport = (
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: unknown } | null>

/**
 * The asking side, start to end. `onCode` gets the number to show. Resolves with
 * the machine's card once the number was typed there and both ends are proven;
 * rejects with a `DeviceRequestError`, or with the signal's reason, and then the
 * question is taken down again.
 */
export async function askForAccess(input: {
  nodeId: string
  claim: string
  signal: AbortSignal
  onCode: (code: string) => void
  send: DeviceRequestTransport
}): Promise<string> {
  const { nodeId, claim, signal, send } = input
  const code = randomCode()
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const half = (attempt: number) => createCPaceShare(sessionOf({ requestId, attempt, code, nodeId }))
  const cancel = () => void send('POST', `/${requestId}/cancel`, {}).catch(() => undefined)
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    let attempt = 1
    let own = half(attempt)
    const started = await send('POST', '', {
      id: requestId,
      claim,
      share: bytesToBase64(own.share),
    } satisfies DeviceRequestStart)
    signal.throwIfAborted()
    if (started?.status !== 200) throw new DeviceRequestError(refusal(started))
    input.onCode(code)

    // A little longer than the machine keeps it up, for the clocks.
    const deadline = Date.now() + DEVICE_REQUEST_TTL_MS + 15_000
    /** Again and again: no network, a phone waking up, the tunnel reconnecting. */
    const insist = async (...request: Parameters<DeviceRequestTransport>) => {
      for (;;) {
        const answer = await send(...request)
        signal.throwIfAborted()
        if (answer?.status === 200 || answer?.status === 409) return answer
        if (answer?.status === 404 || Date.now() > deadline) throw new DeviceRequestError('expired')
        await delay(POLL_MS, signal)
      }
    }
    for (;;) {
      await delay(POLL_MS, signal)
      const progress = readProgress((await insist('GET', `/${requestId}`)).body)
      if (progress?.status === 'rejected') throw new DeviceRequestError('declined')
      if (progress?.status !== 'typed' || progress.attempt !== attempt) {
        if (Date.now() > deadline) throw new DeviceRequestError('expired')
        continue
      }
      const tag = checkAnswer({ requestId, attempt, code, nodeId, claim, half: own }, progress)
      if (tag) {
        const reply = { attempt, tag } satisfies DeviceRequestReply
        if ((await insist('POST', `/${requestId}/reply`, reply)).status === 200) return progress.card
      } else {
        attempt += 1
        own = half(attempt)
        const reply = { attempt: attempt - 1, share: bytesToBase64(own.share) } satisfies DeviceRequestReply
        await insist('POST', `/${requestId}/reply`, reply)
        // Counted here too: whoever is guessing may not be the machine.
        if (attempt > DEVICE_REQUEST_TRIES) throw new DeviceRequestError('declined')
      }
    }
  } catch (error) {
    if (!signal.aborted) cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function refusal(answer: { status: number; body: unknown } | null): DeviceRequestFailure {
  const { body } = answer ?? {}
  const error = body && typeof body === 'object' && 'error' in body ? body.error : undefined
  if (error === 'requests_paused') return 'paused'
  if (error === 'requests_busy') return 'busy'
  if (error === 'requests_unavailable') return 'unavailable'
  // What a version from before this existed answers, to a phone and to a computer.
  const unknown = answer?.status === 404 || error === 'e2ee_required' || error === 'delegations_disabled'
  return unknown ? 'unavailable' : 'failed'
}

function readProgress(value: unknown): DeviceRequestProgress | null {
  if (!value || typeof value !== 'object' || !('status' in value)) return null
  if (value.status === 'rejected') return { status: 'rejected' }
  const { attempt, card, share, tag } = value as Partial<Extract<DeviceRequestProgress, { status: 'typed' }>>
  if (
    value.status === 'typed' &&
    typeof attempt === 'number' &&
    typeof card === 'string' &&
    typeof share === 'string' &&
    typeof tag === 'string'
  )
    return { status: 'typed', attempt, card, share, tag }
  return null
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
