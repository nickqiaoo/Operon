import { E2EE_HEADER, PAIRING_HEADER, REMOTE_E2EE_VERSION, apiPathFromBrokerUrl } from '@shared/e2ee/protocol'
import { lanFetch } from '../lan-transport'
import { sealHttp } from './sealed-http'
import { getRemotePairing, removeRemotePairing } from './device-store'
import {
  DIRECT_TURNED_AWAY,
  DirectRouteError,
  getRouteMode,
  isDirectOnlyUrl,
  markDirectFailed,
  noteRoute,
  routeFor,
  type ClientRoute,
} from '../remote-route'

export const E2EE_PAIRING_REQUIRED_EVENT = 'operon:e2ee-pairing-required'

export async function secureBrokerFetch(
  fetchImpl: typeof window.fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
  attempt = 0,
): Promise<Response> {
  const request = new Request(input, init)
  const remote = parseRemoteApiUrl(request.url)
  if (!remote || request.headers.has(PAIRING_HEADER)) return fetchImpl(request)
  const pairing = await getRemotePairing(remote.nodeId)
  if (!pairing) {
    // An introduction is only valid over an existing authenticated device channel.
    if (apiPathFromBrokerUrl(request.url) === '/api/e2ee/introductions') throw new Error('Pair this device first')
    // A direct listener requires a pairing. Never send an unpaired request to Broker in Direct only.
    if (isDirectOnlyUrl(request.url) || getRouteMode(remote.nodeId) === 'direct') {
      window.dispatchEvent(new CustomEvent(E2EE_PAIRING_REQUIRED_EVENT, { detail: { nodeId: remote.nodeId } }))
      return Response.json(
        { error: 'e2ee_required', message: 'Pair this device with the machine first' },
        { status: 426 },
      )
    }
    return unpairedFetch(fetchImpl, request, remote.nodeId)
  }
  // LAN, Tailscale and Broker all carry the same encrypted requests.
  let route: ClientRoute
  try {
    route = await routeFor(fetchImpl, remote.nodeId, pairing, attempt > 0)
  } catch (error) {
    if (error instanceof DirectRouteError)
      return Response.json({ error: 'direct_unreachable', message: error.message }, { status: 503 })
    throw error
  }
  // Keep a copy only while there is another allowed route.
  const retry = route.kind === 'direct' && route.fallback && attempt < 2 ? request.clone() : null
  const method = request.method
  const sealed = await sealHttp(
    request,
    pairing,
    apiPathFromBrokerUrl(request.url),
    route.kind === 'direct' ? route.base : undefined,
  )
  let response: Response
  try {
    response =
      route.kind === 'direct' && route.lan ? await lanFetch(route.lan, sealed.request) : await fetchImpl(sealed.request)
  } catch (error) {
    if (route.kind !== 'direct' || request.signal.aborted) throw error
    markDirectFailed(remote.nodeId, route.base)
    // A read is safe to send again; anything else may have arrived, and is not sent twice.
    if (retry && (method === 'GET' || method === 'HEAD'))
      return secureBrokerFetch(fetchImpl, retry, undefined, attempt + 1)
    throw error
  }
  if (route.kind === 'direct') {
    const refusal = await turnedAway(response)
    if (refusal !== null) {
      // The listener refused the request before forwarding it, so another route may carry it.
      markDirectFailed(remote.nodeId, route.base, refusal)
      if (retry) {
        void response.body?.cancel().catch(() => undefined)
        return secureBrokerFetch(fetchImpl, retry, undefined, attempt + 1)
      }
      return response
    }
  }
  noteRoute(remote.nodeId, route.kind)
  if (response.headers.get(E2EE_HEADER) !== REMOTE_E2EE_VERSION) {
    if (!response.ok) {
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: unknown } | null
      // `key_invalid`: the machine knows this device id under a different key — the
      // device re-paired elsewhere (another profile sharing this machine identity) or
      // reinstalled. The stored key can never work here again, so drop it and re-pair;
      // pairing upserts by device id, replacing the stale key on the machine too.
      if (response.status === 403 && (body?.error === 'e2ee_device_untrusted' || body?.error === 'e2ee_key_invalid')) {
        await removeRemotePairing(remote.nodeId)
        window.dispatchEvent(new CustomEvent(E2EE_PAIRING_REQUIRED_EVENT, { detail: { nodeId: remote.nodeId } }))
      }
      return response
    }
    throw new Error('The machine returned an unencrypted response')
  }
  const onLost =
    route.kind === 'direct'
      ? (() => {
          const base = route.base
          return () => markDirectFailed(remote.nodeId, base)
        })()
      : undefined
  return sealed.open(response, onLost)
}

async function turnedAway(response: Response): Promise<string | null> {
  if ((response.status !== 503 && response.status !== 403) || response.headers.get(E2EE_HEADER)) return null
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown; message?: unknown } | null
  if (typeof body?.error !== 'string' || !DIRECT_TURNED_AWAY.has(body.error)) return null
  return typeof body.message === 'string' ? body.message : body.error
}

/**
 * No device key for this machine yet — so ask the machine instead of deciding
 * for it.
 *
 * Throwing here (which this used to do) made the client the authority on a
 * policy only the node holds: a node running with E2EE off answers a plain
 * request normally, and the request never reached it to find that out. A node
 * that does require encryption answers 426 from `createRemoteE2EEMiddleware`,
 * and that is the signal to send the user to the pairing card — the same place
 * the old throw was trying to get them to, now reached on the node's word.
 */
async function unpairedFetch(fetchImpl: typeof window.fetch, request: Request, nodeId: string): Promise<Response> {
  const response = await fetchImpl(request)
  if (response.status === 426) {
    window.dispatchEvent(new CustomEvent(E2EE_PAIRING_REQUIRED_EVENT, { detail: { nodeId } }))
  }
  return response
}

function parseRemoteApiUrl(url: string): { nodeId: string } | null {
  const parsed = new URL(url)
  const match = parsed.pathname.match(/^\/u\/[^/]+\/n\/([^/]+)\/api(?:\/|$)/)
  return match?.[1] ? { nodeId: decodeURIComponent(match[1]) } : null
}
