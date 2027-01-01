import { describe, expect, it } from 'vitest'
import { cpaceKey, cpaceTags, createCPaceShare, lengthPrefixed, sameBytes } from './cpace.js'
import { utf8 } from './protocol.js'

const hex = (value: string) => Uint8Array.from(Buffer.from(value.replace(/\s/g, ''), 'hex'))
const littleEndian = (value: string) => BigInt(`0x${Buffer.from(hex(value)).reverse().toString('hex')}`)
const of = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

/** draft-irtf-cfrg-cpace-21, appendix B.3 (ristretto255 and SHA-512). */
const session = {
  secret: 'Password',
  context: lengthPrefixed(utf8('A_initiator'), utf8('B_responder')),
  id: hex('7e4b4791d6a8ef019b936c79fb7f2c57'),
}
const ya = littleEndian('da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08')
const yb = littleEndian('d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d')

describe('CPace, against the test vectors of the draft', () => {
  it('prefixes lengths (A.1)', () => {
    expect(of(lengthPrefixed(utf8('1234'), utf8('5'), utf8(''), utf8('678')))).toBe('043132333401350003363738')
    const long = Uint8Array.from({ length: 128 }, (_, i) => i)
    expect(of(lengthPrefixed(long)).slice(0, 8)).toBe('80010001')
    expect(of(session.context)).toBe('0b415f696e69746961746f720b425f726573706f6e646572')
  })

  it('makes both shares and the key (B.3.2 to B.3.5)', () => {
    const a = createCPaceShare(session, ya)
    const b = createCPaceShare(session, yb)
    expect(of(a.share)).toBe('d6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0eec482b9157')
    expect(of(b.share)).toBe('3ea7e0b19560d7c0b0f5734f63b955286dfa8232b5ebe63324e2d9e7433f7258')
    const key = { session, initiatorShare: a.share, responderShare: b.share, hello: utf8('ADa'), card: utf8('ADb') }
    const isk =
      'b69effbf61b51d56401c0f65601abe428de8206feaaf0e32198896dcae7b35cd' +
      '2b38950a39dfd5d4a79164614c2984f7daa460b588c1e80c3fa2068af7900447'
    expect(of(cpaceKey({ ...key, scalar: ya, theirs: b.share }))).toBe(isk)
    expect(of(cpaceKey({ ...key, scalar: yb, theirs: a.share }))).toBe(isk)
  })

  it('refuses a share that is no point, or the neutral one (B.3.11)', () => {
    const scalar = littleEndian('7cd0e075fa7955ba52c02759a6c90dbbfc10e6d40aea8d283e407d88cf538a05')
    const { share } = createCPaceShare(session)
    for (const theirs of [
      '2b3c6b8c4f3800e7aef6864025b4ed79bd599117e427c41bd47d93d654b4a51c',
      '00'.repeat(32),
      'ff'.repeat(32),
      'aa',
    ]) {
      const input = { session, scalar, theirs: hex(theirs), initiatorShare: share, responderShare: hex(theirs) }
      expect(() => cpaceKey({ ...input, hello: utf8(''), card: utf8('') })).toThrow()
    }
  })
})

describe('proving the secret to each other', () => {
  const card = utf8('{"machine":1}')
  const run = (typed: string, seen: Uint8Array = card, id: Uint8Array = session.id) => {
    const initiator = createCPaceShare(session)
    const other = { ...session, secret: typed, id }
    const responder = createCPaceShare(other)
    const shares = { initiatorShare: initiator.share, responderShare: responder.share, hello: utf8('{}') }
    return {
      initiator: cpaceTags({ ...shares, session, scalar: initiator.scalar, theirs: responder.share, card: seen }),
      responder: cpaceTags({ ...shares, session: other, scalar: responder.scalar, theirs: initiator.share, card }),
    }
  }

  it('agrees on both proofs for the same secret, different ones each time', () => {
    const { initiator, responder } = run('Password')
    expect(initiator).toEqual(responder)
    expect(sameBytes(initiator.initiator, initiator.responder)).toBe(false)
    expect(run('Password').initiator).not.toEqual(initiator)
  })

  it('agrees on neither for another secret, card or exchange', () => {
    for (const { initiator, responder } of [
      run('password'),
      run('Password', utf8('{"machine":2}')),
      run('Password', card, utf8('another')),
    ]) {
      expect(sameBytes(initiator.initiator, responder.initiator)).toBe(false)
      expect(sameBytes(initiator.responder, responder.responder)).toBe(false)
    }
  })

  it('compares bytes', () => {
    expect(sameBytes(hex('0102'), hex('0102'))).toBe(true)
    expect(sameBytes(hex('0102'), hex('0103'))).toBe(false)
    expect(sameBytes(hex('0102'), hex('010203'))).toBe(false)
  })
})
