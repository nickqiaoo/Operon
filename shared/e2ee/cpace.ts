import { RistrettoPoint } from '@noble/curves/ed25519'
import { hmac } from '@noble/hashes/hmac'
import { sha512 } from '@noble/hashes/sha512'
import { utf8 } from './protocol.js'

/**
 * CPace (draft-irtf-cfrg-cpace-21), the suite CPACE-RISTR255-SHA512 with an
 * initiator and a responder: two ends that know the same short secret get proof
 * of it from each other, over a line whose owner may read and change everything.
 * Neither a listener nor someone posing as an end can test guesses at leisure:
 * one exchange is one guess. Checked against the draft's test vectors.
 */

const DSI = utf8('CPaceRistretto255')
const DSI_ISK = utf8('CPaceRistretto255_ISK')
/** The input block of SHA-512. */
const HASH_BLOCK_BYTES = 128
const SCALAR_BITS = 252n
export const CPACE_SHARE_BYTES = 32
export const CPACE_TAG_BYTES = 64

export interface CPaceSession {
  /** What a person carried from one end to the other. */
  secret: string
  /** What both ends know of each other beforehand. */
  context: Uint8Array
  /** Never used for a second exchange. */
  id: Uint8Array
}

export interface CPaceShare {
  /** Stays here. */
  scalar: bigint
  /** Goes to the other end. */
  share: Uint8Array
}

/** What each end sends to prove it knew the secret, and expects of the other. */
export interface CPaceTags {
  initiator: Uint8Array
  responder: Uint8Array
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Each part with its length in front (LEB128), so no two lists of parts read the same. */
export function lengthPrefixed(...parts: Uint8Array[]): Uint8Array {
  return concat(
    ...parts.flatMap((part) => {
      const length: number[] = []
      let rest = part.length
      do {
        length.push((rest & 0x7f) | (rest > 0x7f ? 0x80 : 0))
        rest >>>= 7
      } while (rest > 0)
      return [Uint8Array.from(length), part]
    }),
  )
}

function randomScalar(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(CPACE_SHARE_BYTES))
  return bytes.reduceRight((total, byte) => (total << 8n) | BigInt(byte), 0n) & ((1n << SCALAR_BITS) - 1n)
}

/** One end's half. Both are made from the secret; neither gives it away. */
export function createCPaceShare({ secret, context, id }: CPaceSession, scalar = randomScalar()): CPaceShare {
  const password = utf8(secret)
  const padding = HASH_BLOCK_BYTES - 1 - lengthPrefixed(password).length - lengthPrefixed(DSI).length
  const seed = lengthPrefixed(DSI, password, new Uint8Array(Math.max(0, padding)), context, id)
  const generator = RistrettoPoint.hashToCurve(sha512(seed))
  return { scalar, share: generator.multiply(scalar).toBytes() }
}

export interface CPaceExchange {
  session: CPaceSession
  /** This end's own. */
  scalar: bigint
  /** The other end's. */
  theirs: Uint8Array
  initiatorShare: Uint8Array
  responderShare: Uint8Array
  /** What the initiator and the responder say of themselves, vouched for by the same exchange. */
  hello: Uint8Array
  card: Uint8Array
}

const messages = ({ initiatorShare, responderShare, hello, card }: CPaceExchange) => ({
  fromInitiator: lengthPrefixed(initiatorShare, hello),
  fromResponder: lengthPrefixed(responderShare, card),
})

/** The key both ends reach when they know the same secret. Throws when the other end's share is no valid one. */
export function cpaceKey(exchange: CPaceExchange): Uint8Array {
  const shared = RistrettoPoint.fromHex(exchange.theirs).multiply(exchange.scalar)
  if (shared.equals(RistrettoPoint.ZERO)) throw new Error('Invalid share')
  const { fromInitiator, fromResponder } = messages(exchange)
  return sha512(concat(lengthPrefixed(DSI_ISK, exchange.session.id, shared.toBytes()), fromInitiator, fromResponder))
}

/** The proofs of it (10.4 in the draft). Throws like `cpaceKey`. */
export function cpaceTags(exchange: CPaceExchange): CPaceTags {
  const key = sha512(concat(utf8('CPaceMac'), exchange.session.id, cpaceKey(exchange)))
  const { fromInitiator, fromResponder } = messages(exchange)
  return { initiator: hmac(sha512, key, fromInitiator), responder: hmac(sha512, key, fromResponder) }
}

/** Without telling by the time it takes where the two differ. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.reduce((difference, byte, at) => difference | (byte ^ b[at]), 0) === 0
}
