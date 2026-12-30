import { X509Certificate } from 'node:crypto'
import type { Server } from 'node:http'
import type { Socket } from 'node:net'
import os from 'node:os'
import { E2EE_FRESHNESS_MS } from '@shared/e2ee/protocol'
import { isLanIPv4, lanServiceName, type LanInfo } from '@shared/lan'
import type { DirectLinkStorage } from './direct-link.js'
import { createDirectIngress, type DirectIngressOptions } from './direct-ingress.js'

const ENABLED = 'direct:lan'
const IDENTITY = 'direct:lan:tls'
const DEFAULT_PORT = 47422

interface Network {
  address: string
  netmask: string
}
interface Identity {
  cert: string
  key: string
}

/** Bind individual addresses, never a wildcard, public IP, tunnel or loopback. */
export function lanNetworks(interfaces = os.networkInterfaces()): Network[] {
  const networks = new Map<string, Network>()
  for (const [name, entries] of Object.entries(interfaces)) {
    if (
      /^(utun|tun|tap|tailscale|wg\d|ipsec|ppp|awdl|llw|veth|docker|br-|bridge\d|virbr|vmnet|vboxnet|vEthernet|zerotier|vpn)/i.test(
        name,
      )
    )
      continue
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || !isLanIPv4(entry.address)) continue
      networks.set(entry.address, { address: entry.address, netmask: entry.netmask })
    }
  }
  return [...networks.values()].slice(0, 8)
}

export function sameLan(peer: string | undefined, network: Network): boolean {
  if (!isLanIPv4(peer)) return false
  const ip = peer.split('.').map(Number)
  const self = network.address.split('.').map(Number)
  return network.netmask.split('.').every((part, i) => ((self[i] ^ ip[i]) & Number(part)) === 0)
}

async function certificate(store: DirectLinkStorage): Promise<Identity> {
  const identity = store.get<Identity>(IDENTITY)
  if (
    identity?.key &&
    identity.cert &&
    Date.parse(new X509Certificate(identity.cert).validTo) > Date.now() + 86_400_000
  )
    return identity
  const { generate } = await import('selfsigned')
  const pem = await generate([{ name: 'commonName', value: 'operon.local' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - E2EE_FRESHNESS_MS),
  })
  const next = { key: pem.private, cert: pem.cert }
  store.set(IDENTITY, next)
  return next
}

function bind(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('Local address unavailable.'))
      resolve(address.port)
    })
  })
}

/** A separate opt-in listener for phones. Tailscale, Serve and Broker need not be installed or running. */
export class LanLink {
  info: LanInfo | null = null
  private error?: string
  private generation = 0
  private current = ''
  private renewAt = Infinity
  private readonly servers = new Set<Server>()
  private readonly connections = new Set<Socket>()
  private responder?: import('@homebridge/ciao').Responder

  constructor(
    private readonly store: DirectLinkStorage,
    private readonly options: () => DirectIngressOptions,
  ) {}

  get enabled() {
    return this.store.get<boolean>(ENABLED) === true
  }

  status() {
    const info = this.info
    return {
      enabled: this.enabled,
      addresses: info?.hosts.map((host) => `${host}:${info.port}`) ?? [],
      ...(this.error ? { error: this.error } : {}),
    }
  }

  setEnabled(on: boolean) {
    this.store.set(ENABLED, on)
    return this.refresh()
  }

  stop() {
    this.generation++
    this.current = ''
    this.info = null
    this.error = undefined
    for (const server of this.servers) server.close()
    // closeAllConnections alone doesn't include upgraded terminals or half-open TLS sockets.
    for (const socket of this.connections) socket.destroy()
    this.servers.clear()
    this.connections.clear()
    void this.responder?.shutdown().catch(() => undefined)
    this.responder = undefined
  }

  async refresh() {
    let generation = this.generation
    try {
      if (!this.enabled) {
        this.stop()
        return
      }
      const options = this.options()
      const networks = lanNetworks()
      const nodeId = options.selfNodeId()
      if (!options.e2eeRequired() || !options.localPort() || !nodeId || !networks.length) {
        this.stop()
        this.error = !options.e2eeRequired()
          ? 'Local Network requires end-to-end encryption.'
          : !networks.length
            ? 'Connect to a Wi-Fi or Ethernet network.'
            : 'Waiting for Operon to start…'
        return
      }
      const current = JSON.stringify([nodeId, networks])
      if (this.current === current && Date.now() < this.renewAt) return
      this.stop()
      this.current = current
      generation = this.generation
      const lan = await certificate(this.store)
      if (generation !== this.generation) return
      const hosts: string[] = []
      let port = DEFAULT_PORT
      for (const network of networks) {
        const server = createDirectIngress({ ...options, lan })
        server.on('connection', (socket) => {
          if (generation !== this.generation || !sameLan(socket.remoteAddress, network)) return socket.destroy()
          this.connections.add(socket)
          socket.once('close', () => this.connections.delete(socket))
        })
        this.servers.add(server)
        try {
          port = await bind(server, network.address, port)
        } catch (error) {
          if (generation !== this.generation) return
          if (hosts.length) {
            this.servers.delete(server)
            continue
          }
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
          port = await bind(server, network.address, 0)
        }
        if (generation !== this.generation) {
          server.close()
          return
        }
        server.on('error', (error) => {
          if (generation !== this.generation) return
          this.stop()
          this.error = error.message
        })
        hosts.push(network.address)
      }
      const leaf = new X509Certificate(lan.cert)
      this.renewAt = Date.parse(leaf.validTo) - 86_400_000
      const pin = leaf.fingerprint256.replaceAll(':', '').toLowerCase()
      this.info = { hosts, port, pin }
      const { getResponder } = await import('@homebridge/ciao')
      if (generation !== this.generation) return
      const responder = getResponder({ interface: hosts, disableIpv6: true, advertiseIpv6: false })
      this.responder = responder
      const service = responder.createService({
        name: lanServiceName(nodeId),
        type: 'operon',
        port,
        txt: { pin },
        restrictedAddresses: hosts,
        disabledIpv6: true,
      })
      // Discovery may be disabled by the network. QR pairing and cached IPs still work.
      void service.advertise().catch(() => {
        if (generation === this.generation)
          this.error = 'Discovery is unavailable. Scan the pairing code on this network.'
      })
    } catch (error) {
      if (generation !== this.generation) return
      if (!this.info || !this.servers.size) this.stop()
      this.error = error instanceof Error ? error.message : String(error)
    }
  }
}
