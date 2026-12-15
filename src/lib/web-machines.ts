import { fetchNodes, getSelectedNodeId, type WebNode } from './web-auth'
import { isAccountless, listLocalMachines } from './remote-route'
import { hasRemotePairing } from './e2ee/device-store'
import { nodeRequiresPairing } from './e2ee/node-mode'

export async function webMachines(): Promise<WebNode[]> {
  if (isAccountless()) return listLocalMachines().map(m => ({ ...m, online: true, revoked: false }))
  const result = await fetchNodes()
  if (!result.ok) throw new Error(result.message)
  return [...new Map(result.nodes.filter(n => !n.revoked).map(n => [n.nodeId, n])).values()]
}

// Legacy local-only stores need a transport for the lifetime of this document.
// Never change it under live chats or use it as a user preference for creation.
// `preferred` (the last transport) goes first so the caches kept for it stay valid.
export async function bootstrapTransport(nodes: WebNode[], preferred?: string | null) {
  const online = nodes
    .filter(n => !n.revoked && n.online)
    .sort((a, b) => Number(b.nodeId === preferred) - Number(a.nodeId === preferred))
  const paired = await Promise.all(online.map(n => hasRemotePairing(n.nodeId)))
  const known = online.find((_, i) => paired[i])
  if (known) return known
  // Review/headless machines can explicitly allow an unpaired browser.
  if (!online.length || isAccountless()) return undefined
  return Promise.any(online.map(async n => {
    if (await nodeRequiresPairing(n.nodeId)) throw new Error('Pairing required')
    return n
  })).catch(() => undefined)
}

export async function webDirectory() {
  const current = getSelectedNodeId()
  const nodes = await webMachines()
  // Account membership alone does not authorize searching a machine or reading
  // its chats. Only probe its health endpoint until the browser is paired.
  const machines = await Promise.all(nodes.map(async ({ nodeId, label, online }) => {
    const paired = nodeId === current || await hasRemotePairing(nodeId)
      || (online && !isAccountless() && !await nodeRequiresPairing(nodeId))
    return { nodeId, label: label || nodeId.slice(0, 8), online, current: nodeId === current, paired }
  }))
  return { machines }
}
