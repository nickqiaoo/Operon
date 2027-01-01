import { Hono } from 'hono'
import {
  PAIRING_HEADER,
  E2EE_PROOF_HEADER,
  REMOTE_E2EE_VERSION,
  REMOTE_TUNNEL_HEADER,
  decodeEnvelope,
} from '@shared/e2ee/protocol'
import {
  approvedDevice,
  claimRemotePairing,
  confirmDeviceIntroduction,
  deviceAsker,
  getRemotePairingStatus,
  inspectRemotePairing,
  listRemoteDevices,
  pairedDevice,
  rejectRemotePairing,
  revokeRemoteDevice,
  startRemotePairing,
} from '../services/remote-e2ee.js'
import { fromOwnWindow, ownWindowOnly } from '../services/own-window.js'
import { approveDeviceRequest, declineDeviceRequest, listDeviceRequests } from '../services/device-requests.js'
import { deviceRequestRoutes } from './device-requests.js'
import { brokerUsable, ownLanInfo, ownPhoneAddress } from '../services/direct-link.js'
import { DELEGATION_NODE_ID, DEVICE_INTRODUCTION_PATH, type DirectInfo } from '@shared/delegations'
import { trustedPeerIds, trustedPeerKey } from '../services/machine-peers.js'
import { delegationRequest } from '../services/delegation-transport.js'
import type { DeviceIntroduction } from '@shared/e2ee/protocol'
import { z } from 'zod'
import type { Context } from 'hono'

interface ClaimBody {
  pairingId?: string
  envelope?: unknown
}

/** A device with no keys here yet, over Broker, which checked its sign-in. The direct listener lets none of these in. */
function isPairingTransport(c: Context): boolean {
  return isRemote(c) && c.req.header(PAIRING_HEADER) === REMOTE_E2EE_VERSION
}

function isRemote(c: { req: { header(name: string): string | undefined } }): boolean {
  return c.req.header(REMOTE_TUNNEL_HEADER) === '1'
}

export function remoteE2EERoutes(): Hono {
  const app = new Hono()

  app.get('/introductions', (c) => {
    if (!approvedDevice(c.req.raw)) return c.json({ error: 'device_required' }, 403)
    return c.json({ peers: trustedPeerIds() })
  })

  app.post('/introductions', async (c) => {
    const device = approvedDevice(c.req.raw)
    if (!device) return c.json({ error: 'device_required' }, 403)
    const input = z
      .object({
        target: z.string().regex(DELEGATION_NODE_ID),
        publicKey: z.string().length(44),
        directOnly: z.boolean(),
      })
      .strict()
      .safeParse(await c.req.json())
    if (!input.success) return c.json({ error: 'invalid_introduction' }, 400)
    const { target, publicKey, directOnly } = input.data
    const peer = trustedPeerKey(target)
    if (!peer) return c.json({ error: 'machine_not_paired' }, 403)
    try {
      const offer = await delegationRequest<DeviceIntroduction>(
        target,
        DEVICE_INTRODUCTION_PATH,
        {
          deviceId: device.mobileDeviceId,
          label: device.mobileLabel || 'Paired device',
          publicKey,
          directOnly,
        },
        { signal: AbortSignal.timeout(8000) },
      )
      if (offer.nodeId === target && trustedPeerKey(target)?.fingerprint === peer.fingerprint) return c.json(offer)
    } catch {
      // Offline, incompatible or explicitly revoked: leave manual pairing available.
    }
    return c.json({ error: 'introduction_unavailable' }, 409)
  })

  // Whoever uses the code is let in without another question.
  app.post('/pair/start', ownWindowOnly, (c) => {
    const direct = ownPhoneAddress()
    const broker = brokerUsable()
    const lan = ownLanInfo()
    if (!broker && !direct && !lan) {
      return c.json(
        {
          error: 'direct_required',
          message: 'Turn on Local Network or Tailscale in Remote settings to pair a phone without Broker.',
        },
        409,
      )
    }
    return c.json({ ...startRemotePairing({ broker }), ...(direct ? { direct } : {}), ...(lan ? { lan } : {}) })
  })

  app.post('/pair/claim', async (c) => {
    if (!isRemote(c) || c.req.header(PAIRING_HEADER) !== REMOTE_E2EE_VERSION) {
      return c.json({ error: 'invalid_pairing_transport' }, 403)
    }
    const body = await c.req.json<ClaimBody>()
    if (typeof body.pairingId !== 'string' || typeof body.envelope !== 'object' || !body.envelope) {
      return c.json({ error: 'invalid_pairing_claim' }, 400)
    }
    if (body.pairingId.startsWith('intro:')) {
      try {
        const confirmation = confirmDeviceIntroduction(body.pairingId, decodeEnvelope(JSON.stringify(body.envelope)))
        if (confirmation) return c.json(confirmation)
      } catch {
        // A malformed proof cannot claim the offer.
      }
      return c.json({ error: 'invalid_introduction' }, 403)
    }
    const status = claimRemotePairing({
      pairingId: body.pairingId,
      envelope: decodeEnvelope(JSON.stringify(body.envelope)),
    })
    if (!status) {
      return c.json(
        { error: 'code_used', message: 'Another device already used this pairing code. Make a new one.' },
        409,
      )
    }
    return c.json(status)
  })

  app.get('/pair/status/:pairingId', (c) => {
    if (!isRemote(c) || c.req.header(PAIRING_HEADER) !== REMOTE_E2EE_VERSION) {
      return c.json({ error: 'invalid_pairing_transport' }, 403)
    }
    const proof = c.req.header(E2EE_PROOF_HEADER)
    if (!proof) return c.json({ error: 'missing_pairing_proof' }, 400)
    return c.json(
      getRemotePairingStatus({
        pairingId: c.req.param('pairingId'),
        proof: decodeEnvelope(proof),
      }),
    )
  })

  // A signed-in device asking for access with a number (services/device-requests.ts).
  app.use('/pair/request/*', async (c, next) => {
    if (!isPairingTransport(c)) return c.json({ error: 'invalid_pairing_transport' }, 403)
    await next()
  })
  app.route(
    '/pair/request',
    deviceRequestRoutes((_c, claim) => deviceAsker(claim)),
  )

  // Answering them: this machine's own window, and the devices already paired with it.
  app.use('/requests/*', async (c, next) => {
    if (isRemote(c) && !pairedDevice(c.req.raw)) return c.json({ error: 'device_required' }, 403)
    await next()
  })

  app.get('/requests', (c) => c.json({ requests: listDeviceRequests() }))

  app.post('/requests/:id/decline', (c) => {
    declineDeviceRequest(c.req.param('id'))
    return c.json({ ok: true })
  })

  // A paired device seals this under its own key, and the window here sends its
  // key along. Any other program on this machine may be the very one that asks,
  // and then knows the number. Unlike `ownWindowOnly`: without a window, no one here can.
  app.post('/requests/:id/approve', async (c) => {
    if (!pairedDevice(c.req.raw) && !fromOwnWindow(c)) return c.json({ error: 'window_only' }, 403)
    const input = z
      .object({ code: z.string().max(20) })
      .strict()
      .safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: 'invalid_request' }, 400)
    return c.json(await approveDeviceRequest(c.req.param('id'), input.data.code))
  })

  app.get('/pair/session/:pairingId', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
    return c.json(inspectRemotePairing(c.req.param('pairingId')))
  })

  app.post('/pair/session/:pairingId/reject', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
    rejectRemotePairing(c.req.param('pairingId'))
    return c.json({ ok: true })
  })

  // DIRECT_INFO_PATH: where a paired phone can reach this machine directly.
  // Remote callers only get here sealed (the E2EE middleware requires it), so
  // only paired devices learn the address.
  app.get('/direct', (c) => {
    const info: DirectInfo = { address: ownPhoneAddress(), lan: ownLanInfo() }
    return c.json(info)
  })

  app.get('/devices', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
    return c.json({ devices: listRemoteDevices() })
  })

  app.delete('/devices/:id', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
    const id = Number(c.req.param('id'))
    if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'invalid_device_id' }, 400)
    revokeRemoteDevice(id)
    return c.json({ ok: true })
  })

  return app
}
