import {
  DEVICE_REQUEST_TRIES,
  DEVICE_REQUEST_TTL_MS,
  answerDeviceRequest,
  type DeviceRequest,
  type DeviceRequestApproval,
  type DeviceRequestProgress,
  type DeviceRequestReply,
  type DeviceRequestStart,
} from '@shared/e2ee/device-request'
import { sameBytes } from '@shared/e2ee/cpace'
import { base64ToBytes } from '@shared/e2ee/protocol'
import { selfNodeId } from './local-identity.js'

/**
 * Devices and computers signed in to the account that ask this machine for
 * access, each showing a number to be typed here (shared/e2ee/device-request.ts
 * has the exchange and what it protects against).
 *
 * Held in memory only: a request is over in minutes, and one cut off by a
 * restart is simply asked again. Nothing is written until both ends are proven.
 */

/** Shown at once. Someone holding the sign-in could otherwise bury the screen in them. */
const MAX_WAITING = 3
/** After a refusal nobody new gets to ask, whatever device they say they are. */
const DECLINED_PAUSE_MS = 10 * 60_000
/** How long whoever typed a number waits for the device to say whether it is the one. */
const REPLY_WAIT_MS = 20_000

/** Who asks, and what it means to let it in: a phone or browser (routes/remote-e2ee.ts), a computer (machine-pairing.ts). */
export interface DeviceRequestAsker {
  kind: DeviceRequest['kind']
  /** The same one asking again (a reload) takes the place of its earlier request. */
  key: string
  name: string
  /** Who this machine is, as the asker keeps it once it is let in. */
  card: string
  grant: () => void
}

interface TypedNumber {
  code: string
  answer: Extract<DeviceRequestProgress, { status: 'typed' }>
  /** The proof that is due if the number is the one the device shows. */
  expected: Uint8Array
  outcome: Promise<DeviceRequestApproval>
  settle: (outcome: DeviceRequestApproval) => void
}

interface OpenRequest {
  asker: DeviceRequestAsker
  claim: string
  /** The device's half for the next number typed. */
  share: string
  attempt: number
  status: 'pending' | 'confirmed' | 'rejected'
  /** One at a time: stands until the device says whether it is right. */
  typed?: TypedNumber
  /** Numbers it said no to; typing one again costs no try. */
  wrong: Set<string>
  createdAt: number
  expiresAt: number
}

interface DeviceRequestHost {
  /** Whether someone here can be asked. Off where no window can take the number. */
  canAsk: () => boolean
  /** The waiting requests changed. `added`: one just came in. */
  onChange?: (added?: DeviceRequest) => void
}

export type DeviceRequestRefusal = 'requests_unavailable' | 'requests_paused' | 'requests_busy'

const OVER: DeviceRequestApproval = { ok: false, triesLeft: 0 }

let host: DeviceRequestHost = { canAsk: () => false }
const requests = new Map<string, OpenRequest>()
let pausedUntil = 0

export function initDeviceRequests(input: DeviceRequestHost): void {
  host = input
}

function collect(now = Date.now()): void {
  for (const [id, request] of requests) if (request.expiresAt <= now) requests.delete(id)
}

function waiting(): Array<[string, OpenRequest]> {
  return [...requests].filter(([, request]) => request.status === 'pending')
}

function changed(added?: DeviceRequest): void {
  try {
    host.onChange?.(added)
  } catch (error) {
    console.error('[device-requests] listener failed:', error)
  }
}

function toDeviceRequest(id: string, { asker, createdAt, expiresAt }: OpenRequest): DeviceRequest {
  return { id, kind: asker.kind, deviceName: asker.name, createdAt, expiresAt }
}

// ── The device that asks ────────────────────────────────────────────────────
//
// It knows its own request by an id nobody else is told but Broker, which could
// keep it from getting through anyway.

/** Puts the question up. Null: it is. */
export function startDeviceRequest(start: DeviceRequestStart, asker: DeviceRequestAsker): DeviceRequestRefusal | null {
  collect()
  if (!host.canAsk()) return 'requests_unavailable'
  if (pausedUntil > Date.now()) return 'requests_paused'
  if (requests.has(start.id)) return 'requests_busy'
  for (const [id, other] of waiting()) if (other.asker.key === asker.key) drop(id, other)
  if (waiting().length >= MAX_WAITING) return 'requests_busy'
  const now = Date.now()
  const request: OpenRequest = {
    asker,
    claim: start.claim,
    share: start.share,
    attempt: 1,
    status: 'pending',
    wrong: new Set(),
    createdAt: now,
    expiresAt: now + DEVICE_REQUEST_TTL_MS,
  }
  requests.set(start.id, request)
  changed(toDeviceRequest(start.id, request))
  return null
}

/** What the device polls. Null when the request is over. */
export function deviceRequestProgress(requestId: string): DeviceRequestProgress | null {
  collect()
  const request = requests.get(requestId)
  if (!request) return null
  if (request.status === 'rejected') return { status: 'rejected' }
  return request.typed?.answer ?? { status: 'waiting' }
}

/** The device says whether the number typed is the one it shows. `over`: it is late with that. */
export function replyToDeviceRequest(requestId: string, reply: DeviceRequestReply): 'ok' | 'over' | 'gone' {
  collect()
  const request = requests.get(requestId)
  if (!request) return 'gone'
  const { typed } = request
  if (!typed || request.status === 'rejected' || reply.attempt !== request.attempt) return 'over'
  if ('tag' in reply) {
    const proven = sameBytes(base64ToBytes(reply.tag), typed.expected)
    // Said before, and the answer to it got lost.
    if (request.status === 'confirmed') return proven ? 'ok' : 'over'
    if (proven) request.asker.grant()
    settle(request, proven ? 'confirmed' : 'rejected')
    return proven ? 'ok' : 'over'
  }
  if (request.status === 'confirmed') return 'over'
  if (triesLeft(request) === 1) {
    settle(request, 'rejected')
    return 'ok'
  }
  request.attempt += 1
  request.share = reply.share
  request.typed = undefined
  request.wrong.add(typed.code)
  typed.settle({ ok: false, triesLeft: triesLeft(request) })
  return 'ok'
}

/** The device gave up, so the question goes away here too. */
export function cancelDeviceRequest(requestId: string): void {
  const request = requests.get(requestId)
  if (request?.status !== 'pending') return
  drop(requestId, request)
  changed()
}

// ── The person who is asked ─────────────────────────────────────────────────

/** Oldest first. */
export function listDeviceRequests(): DeviceRequest[] {
  collect()
  return waiting().map(([id, request]) => toDeviceRequest(id, request))
}

/**
 * The number somebody typed. Only for channels another program of the same user
 * cannot use: it can be the one that asks, and then knows the number. Those are
 * Electron IPC and a request sealed by a device already paired with this machine.
 *
 * This machine does not know the number either; the device says whether it is
 * right, and both prove it. Two people may type at once: each number has its turn.
 */
export async function approveDeviceRequest(requestId: string, code: string): Promise<DeviceRequestApproval> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const unanswered = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), REPLY_WAIT_MS)
  })
  try {
    for (;;) {
      collect()
      const request = requests.get(requestId)
      if (request?.status === 'confirmed') return { ok: true }
      if (request?.status !== 'pending') return OVER
      if (request.wrong.has(code)) return { ok: false, triesLeft: triesLeft(request) }
      const typed = request.typed ?? typeNumber(requestId, request, code)
      if (!typed) return OVER
      const outcome = await Promise.race([typed.outcome, unanswered])
      if (!outcome) return { ok: false, triesLeft: triesLeft(request), unanswered: true }
      if (outcome.ok || typed.code === code) return outcome
    }
  } finally {
    clearTimeout(timer)
  }
}

const triesLeft = (request: OpenRequest) => DEVICE_REQUEST_TRIES - request.attempt + 1

function typeNumber(requestId: string, request: OpenRequest, code: string): TypedNumber | null {
  const { attempt, share, claim, asker } = request
  let answer: ReturnType<typeof answerDeviceRequest>
  try {
    answer = answerDeviceRequest({ requestId, attempt, code, nodeId: selfNodeId(), claim, card: asker.card, share })
  } catch {
    // Its half is not one: no device of ours.
    settle(request, 'rejected')
    return null
  }
  let settleOutcome!: TypedNumber['settle']
  const outcome = new Promise<DeviceRequestApproval>((resolve) => {
    settleOutcome = resolve
  })
  request.typed = {
    code,
    answer: { status: 'typed', attempt, card: asker.card, share: answer.share, tag: answer.tag },
    expected: answer.expected,
    outcome,
    settle: settleOutcome,
  }
  return request.typed
}

export function declineDeviceRequest(requestId: string): void {
  const request = requests.get(requestId)
  if (request?.status !== 'pending') return
  // Only new ones are held off: another already waiting may well be the real one.
  pausedUntil = Date.now() + DECLINED_PAUSE_MS
  settle(request, 'rejected')
}

/** Kept a while longer, for the device to ask how it went: a phone may be asleep by now. */
function settle(request: OpenRequest, status: 'confirmed' | 'rejected'): void {
  request.status = status
  request.expiresAt = Date.now() + DEVICE_REQUEST_TTL_MS
  request.typed?.settle(status === 'confirmed' ? { ok: true } : OVER)
  changed()
}

function drop(requestId: string, request: OpenRequest): void {
  requests.delete(requestId)
  request.typed?.settle(OVER)
}

export const deviceRequestTestUtils = {
  reset(): void {
    requests.clear()
    pausedUntil = 0
    host = { canAsk: () => false }
  },
}
