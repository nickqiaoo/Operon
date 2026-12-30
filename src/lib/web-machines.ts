import { fetchNodes, getSelectedNodeId, getSelectedNodeLabel, getUserId, type WebNode } from './web-auth'
import { getRouteMode, isAccountless, listLocalMachines } from './remote-route'
import { reachableLan } from './lan-route'
import { supportsLan } from './lan-transport'
import { hasRemotePairing } from './e2ee/device-store'
import { nodeRequiresPairing } from './e2ee/node-mode'

/** The cached account selection only names a candidate. A sealed LAN probe must succeed. */
export async function preferredLanMachine(discoverWithoutHint = false): Promise<WebNode | null> {
  if (!supportsLan() || isAccountless() || !getUserId()) return null
  const nodeId = getSelectedNodeId()
  if (!nodeId || getRouteMode(nodeId) === 'broker' || !(await reachableLan(nodeId, discoverWithoutHint))) return null
  return { nodeId, label: getSelectedNodeLabel() || nodeId.slice(0, 8), online: true, revoked: false }
}

export async function webMachines(): Promise<WebNode[]> {
  if (isAccountless()) return listLocalMachines().map((m) => ({ ...m, online: true, revoked: false }))
  if (supportsLan() && typeof navigator !== 'undefined' && navigator.onLine === false) {
    const local = await preferredLanMachine(true)
    if (local) return [local]
  }
  const result = await fetchNodes()
  if (!result.ok) {
    const local = await preferredLanMachine(true)
    if (local) return [local]
    throw new Error(result.message)
  }
  const nodes = [...new Map(result.nodes.filter((n) => !n.revoked).map((n) => [n.nodeId, n])).values()]
  if (!supportsLan()) return nodes
  // An offline tunnel alone does not make a paired LAN desktop offline.
  return Promise.all(
    nodes.map(async (node) => {
      if (node.online || getRouteMode(node.nodeId) === 'broker') return node
      return (await reachableLan(node.nodeId, true)) ? { ...node, online: true } : node
    }),
  )
}

// Legacy local-only stores need a transport for the lifetime of this document.
// Never change it under live chats or use it as a user preference for creation.
// `preferred` (the last transport) goes first so the caches kept for it stay valid.
export async function bootstrapTransport(nodes: WebNode[], preferred?: string | null) {
  const online = nodes
    .filter((n) => !n.revoked && n.online)
    .sort((a, b) => Number(b.nodeId === preferred) - Number(a.nodeId === preferred))
  const paired = await Promise.all(online.map((n) => hasRemotePairing(n.nodeId)))
  const known = online.find((_, i) => paired[i])
  if (known) return known
  // Review/headless machines can explicitly allow an unpaired browser.
  if (!online.length || isAccountless()) return undefined
  return Promise.any(
    online.map(async (n) => {
      if (await nodeRequiresPairing(n.nodeId)) throw new Error('Pairing required')
      return n
    }),
  ).catch(() => undefined)
}

export async function webDirectory() {
  const current = getSelectedNodeId()
  const nodes = await webMachines()
  // Account membership alone does not authorize searching a machine or reading
  // its chats. Only probe its health endpoint until the browser is paired.
  const machines = await Promise.all(
    nodes.map(async ({ nodeId, label, online }) => {
      const paired =
        nodeId === current ||
        (await hasRemotePairing(nodeId)) ||
        (online && !isAccountless() && !(await nodeRequiresPairing(nodeId)))
      return { nodeId, label: label || nodeId.slice(0, 8), online, current: nodeId === current, paired }
    }),
  )
  return { machines }
}
