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
  approveRemotePairing,
  claimRemotePairing,
  confirmDeviceIntroduction,
  getPairingApprovalNonce,
  requiresSecureApproval,
  getRemotePairingStatus,
  inspectRemotePairing,
  listRemoteDevices,
  rejectRemotePairing,
  revokeRemoteDevice,
  startRemotePairing,
} from '../services/remote-e2ee.js'
import { brokerUsable, ownLanInfo, ownPhoneAddress } from '../services/direct-link.js'
import { DELEGATION_NODE_ID, DEVICE_INTRODUCTION_PATH, type DirectInfo } from '@shared/delegations'
import { trustedPeerIds, trustedPeerKey } from '../services/machine-peers.js'
import { delegationRequest } from '../services/delegation-transport.js'
import type { DeviceIntroduction } from '@shared/e2ee/protocol'
import { z } from 'zod'

interface ClaimBody {
  pairingId?: string
  envelope?: unknown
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

  app.post('/pair/start', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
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
    return c.json(
      claimRemotePairing({
        pairingId: body.pairingId,
        envelope: decodeEnvelope(JSON.stringify(body.envelope)),
      }),
    )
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

  app.get('/pair/session/:pairingId', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
    return c.json(inspectRemotePairing(c.req.param('pairingId')))
  })

  // Approval is the one call that mints a persistent, internet-reachable
  // credential, so it does not settle for the api-token gate. Where the host
  // offers a channel a same-user HTTP caller cannot reach (Electron IPC), this
  // route is closed and the desktop UI approves through that instead. Headless
  // servers have no such channel and keep this path, reading the nonce straight
  // out of memory below — there it is bookkeeping, not a barrier. That downgrade
  // is inherent rather than sloppy: on a headless box every credential the UI
  // can obtain, a same-user attacker can obtain too.
  app.post('/pair/session/:pairingId/approve', (c) => {
    if (isRemote(c)) return c.json({ error: 'local_only' }, 403)
    if (requiresSecureApproval()) {
      return c.json({ error: 'approval_requires_desktop_ui' }, 403)
    }
    const pairingId = c.req.param('pairingId')
    const nonce = getPairingApprovalNonce(pairingId)
    if (!nonce) return c.json({ error: 'Pairing request is missing or expired' }, 400)
    return c.json(approveRemotePairing(pairingId, nonce))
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
