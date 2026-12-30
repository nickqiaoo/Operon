import { sha256 } from '@noble/hashes/sha256'

/** The only LAN destinations supported by the native phone transport. */
export interface LanEndpoint {
  host: string
  port: number
  /** SHA-256 of the desktop's TLS leaf certificate, hex encoded. */
  pin: string
}

/** QR and sealed /e2ee/direct hint. Bonjour can find the desktop again after DHCP changes. */
export interface LanInfo extends Omit<LanEndpoint, 'host'> {
  hosts: string[]
}

export function isLanIPv4(host: unknown): host is string {
  if (typeof host !== 'string' || host.length > 15) return false
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) < 256)) return false
  const [a, b] = parts.map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function isLanInfo(input: unknown): input is LanInfo {
  if (!input || typeof input !== 'object') return false
  const { hosts, pin, port } = input as Partial<LanInfo>
  return (
    Array.isArray(hosts) &&
    hosts.length > 0 &&
    hosts.length <= 8 &&
    hosts.every(isLanIPv4) &&
    typeof port === 'number' &&
    Number.isInteger(port) &&
    port >= 1024 &&
    port <= 65535 &&
    typeof pin === 'string' &&
    /^[a-f0-9]{64}$/.test(pin)
  )
}

/** Advertise no device name or account identifier. This name is only a discovery hint. */
export function lanServiceName(nodeId: string): string {
  const data = sha256(new TextEncoder().encode('operon.lan.v1\n' + nodeId))
  return 'Operon-' + Array.from(data.subarray(0, 12), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function lanOrigin(endpoint: LanEndpoint): string {
  return `https://${endpoint.host}:${endpoint.port}`
}
