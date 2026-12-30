import { DELEGATION_NODE_ID, DIRECT_INFO_PATH, DIRECT_PING_PATH, type DirectInfo } from '@shared/delegations'
import { isLanInfo, lanOrigin, type LanEndpoint, type LanInfo } from '@shared/lan'
import type { StoredRemotePairing } from '@shared/e2ee/protocol'
import { getRemotePairing } from './e2ee/device-store'
import { sealHttp } from './e2ee/sealed-http'
import { discoverLan, lanFetch, supportsLan } from './lan-transport'

const key = (nodeId: string) => 'operon.remote.lan.' + nodeId
const checks = new Map<string, { endpoint: LanEndpoint | null; expires: number }>()
const pending = new Map<string, Promise<LanEndpoint | null>>()

function saved(nodeId: string): LanInfo | null {
  try {
    const info: unknown = JSON.parse(localStorage.getItem(key(nodeId)) ?? 'null')
    return isLanInfo(info) ? info : null
  } catch {
    return null
  }
}

export function saveLanInfo(nodeId: string, info: LanInfo | null): boolean {
  if (!DELEGATION_NODE_ID.test(nodeId) || (info !== null && !isLanInfo(info))) return false
  const previous = saved(nodeId)
  if (
    previous &&
    info &&
    previous.pin === info.pin &&
    previous.port === info.port &&
    previous.hosts.join() === info.hosts.join()
  )
    return false
  if (!previous && !info && !checks.has(nodeId) && !pending.has(nodeId)) return false
  try {
    if (info) localStorage.setItem(key(nodeId), JSON.stringify(info))
    else localStorage.removeItem(key(nodeId))
  } catch {
    /* Discovery still works without storage. */
  }
  clearLanProbe(nodeId)
  return true
}

export function clearLanProbe(nodeId?: string) {
  if (nodeId) {
    pending.delete(nodeId)
    checks.delete(nodeId)
  } else {
    pending.clear()
    checks.clear()
  }
}

export function markLanFailed(nodeId: string, base: string) {
  const current = checks.get(nodeId)?.endpoint
  if (current && lanOrigin(current) !== base) return
  pending.delete(nodeId)
  checks.set(nodeId, { endpoint: null, expires: Date.now() + 15_000 })
}

export function cachedLan(nodeId: string): LanEndpoint | null {
  const check = checks.get(nodeId)
  return check && check.expires > Date.now() ? check.endpoint : null
}

/**
 * mDNS is untrusted. Before sending any user request, require a fresh sealed
 * response from the paired desktop naming this exact TLS certificate. A relay
 * presenting a different certificate cannot forward its way through this check.
 * For first pairing only, the scanned QR itself is the trust anchor.
 */
async function checkEndpoint(endpoint: LanEndpoint, signal: AbortSignal, pairing?: StoredRemotePairing) {
  const origin = lanOrigin(endpoint)
  if (!pairing) {
    const result = await lanFetch(endpoint, new Request(origin + DIRECT_PING_PATH, { signal }))
    if (!result.ok || (await result.json()).v !== 1) throw new Error('Local Network unavailable')
    return endpoint
  }
  const probe = await sealHttp(new Request(origin + DIRECT_INFO_PATH, { signal }), pairing, DIRECT_INFO_PATH, origin)
  const response = await lanFetch(endpoint, probe.request)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Local Network unavailable')
  }
  let info: DirectInfo
  try {
    info = (await probe.open(response).json()) as DirectInfo
  } catch (error) {
    if (!response.bodyUsed) await response.body?.cancel()
    throw error
  }
  if (
    !isLanInfo(info.lan) ||
    info.lan.pin !== endpoint.pin ||
    info.lan.port !== endpoint.port ||
    !info.lan.hosts.includes(endpoint.host)
  ) {
    throw new Error('Local machine identity mismatch')
  }
  return endpoint
}

async function find(nodeId: string, hint: LanInfo | null, pairing?: StoredRemotePairing, outer?: AbortSignal) {
  const controller = new AbortController()
  const { signal } = controller
  const abort = () => controller.abort()
  outer?.throwIfAborted()
  outer?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, pairing ? 1_800 : 8_000)
  try {
    const candidates =
      hint?.hosts.map((host) => checkEndpoint({ host, pin: hint.pin, port: hint.port }, signal, pairing)) ?? []
    // Give the last known IP a head start. Most opens do not need a multicast lookup.
    const discovery = async () => {
      if (candidates.length) await new Promise((resolve) => setTimeout(resolve, 150))
      signal.throwIfAborted()
      const found = await discoverLan(nodeId)
      signal.throwIfAborted()
      if (!pairing && found.pin !== hint?.pin) throw new Error('Local pairing code is out of date')
      return checkEndpoint(found, signal, pairing)
    }
    const deadline = new Promise<never>((_, reject) => {
      signal.throwIfAborted()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    return await Promise.race([Promise.any([...candidates, discovery()]), deadline])
  } catch {
    outer?.throwIfAborted()
    return null
  } finally {
    clearTimeout(timeout)
    outer?.removeEventListener('abort', abort)
    controller.abort()
  }
}

/** Reach a QR or an introduction without trusting a name from the network. */
export function pairingLan(nodeId: string, hint: LanInfo | undefined, signal?: AbortSignal) {
  if (!supportsLan() || !isLanInfo(hint) || !DELEGATION_NODE_ID.test(nodeId)) return null
  return find(nodeId, hint, undefined, signal)
}

export async function reachableLan(nodeId: string, discoverWithoutHint = false, pairing?: StoredRemotePairing) {
  if (!supportsLan() || !DELEGATION_NODE_ID.test(nodeId)) return null
  const previous = checks.get(nodeId)
  if (previous && previous.expires > Date.now()) return previous.endpoint
  const running = pending.get(nodeId)
  if (running) return running
  const hint = saved(nodeId)
  if (!hint && !discoverWithoutHint) return null
  const attempt = (async () => {
    const trusted = pairing ?? (await getRemotePairing(nodeId))
    if (!trusted || trusted.nodeId !== nodeId) return null
    return find(nodeId, hint, trusted)
  })()
    .catch(() => null)
    .then((endpoint) => {
      if (pending.get(nodeId) !== attempt) return null
      pending.delete(nodeId)
      if (
        endpoint &&
        (!hint || endpoint.pin !== hint.pin || endpoint.port !== hint.port || !hint.hosts.includes(endpoint.host))
      ) {
        saveLanInfo(nodeId, { hosts: [endpoint.host], port: endpoint.port, pin: endpoint.pin })
      }
      checks.set(nodeId, { endpoint, expires: Date.now() + (endpoint ? 45_000 : 15_000) })
      // Permission approval or a desktop waking up can restore LAN on the same Wi-Fi.
      // Restart subscriptions on the fallback route once, after caching the verified endpoint.
      if (endpoint && previous?.endpoint === null) window.dispatchEvent(new Event('operon:network-change'))
      return endpoint
    })
  pending.set(nodeId, attempt)
  return attempt
}
