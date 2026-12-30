import { isMachineDevice, type MacFamily, type MachineDevice } from '@shared/machine-device'

export type { MachineDevice }

const MACS: Array<{ family: MacFamily; pattern: RegExp; name: string }> = [
  { family: 'macmini', pattern: /mac[-_ ]?mini/i, name: 'Mac mini' },
  { family: 'macbook-air', pattern: /macbook[-_ ]?air/i, name: 'MacBook Air' },
  { family: 'macbook-pro', pattern: /macbook[-_ ]?pro|\bmbp\b/i, name: 'MacBook Pro' },
  { family: 'macbook-neo', pattern: /macbook[-_ ]?neo/i, name: 'MacBook Neo' },
  { family: 'macbook', pattern: /macbook/i, name: 'MacBook' },
  { family: 'macstudio', pattern: /mac[-_ ]?studio/i, name: 'Mac Studio' },
  { family: 'imac', pattern: /imac/i, name: 'iMac' },
  { family: 'macpro', pattern: /mac[-_ ]?pro/i, name: 'Mac Pro' },
]

const LAPTOP = /laptop|notebook|thinkpad|book\b/i
/** Cloud hosts name themselves: Alibaba `iZ…Z`, AWS `ip-10-0-…`, Tencent `VM-0-3-…`. */
const SERVER = /^iz[0-9a-z]{10,}$|^ip-\d|^vm-\d|server|vps|ubuntu|debian|centos|linux/i

/** A hostname as people say it: `mac-mini.local` → `mac-mini`. */
export function machineDisplayName(label: string): string {
  return label.replace(/\.local\.?$/i, '')
}

export function machineDevice(label: string): MachineDevice {
  const host = machineDisplayName(label)
  const mac = MACS.find(({ pattern }) => pattern.test(host))
  if (mac) return mac.family
  if (SERVER.test(host)) return 'server'
  return LAPTOP.test(host) ? 'laptop' : 'computer'
}

/** Prefer the machine's self-reported device kind; fall back to hostname inference for older nodes. */
export function resolveMachineDevice(label: string, reported?: MachineDevice): MachineDevice {
  return isMachineDevice(reported) ? reported : machineDevice(label)
}

/**
 * A machine's short name: its model when the hostname is the one macOS made up
 * ("Nick's Mac mini" → `Nicks-Mac-mini`, 乔英杰的Mac mini → `qiaoyingjiedeMac-mini`),
 * else the hostname, which someone chose.
 */
export function machineModelName(label: string): string {
  const host = machineDisplayName(label)
  const mac = MACS.find(({ pattern }) => pattern.test(host))
  const match = mac?.pattern.exec(host)
  if (!mac || !match) return host
  const before = host.slice(0, match.index)
  const after = host.slice(match.index + match[0].length)
  // The capital is macOS's own spelling: `ops-mac-mini` is somebody's name for it.
  const ownerBefore = before === '' || (/^[A-Z]|^iM/.test(match[0]) && /(de|s-)$/.test(before))
  // `-2` is what Bonjour adds to a name already taken.
  const ownerAfter = after === '' || /^-\d+$/.test(after) || (before === '' && /^-(de|von|di|van|av)-/i.test(after))
  return ownerBefore && ownerAfter ? mac.name : host
}

/** Short names for machines shown together: hostnames for those whose model says nothing apart. */
export function machineShortNames(labels: readonly string[]): string[] {
  const names = labels.map(machineModelName)
  return names.map((name, i) =>
    names.filter((other) => other === name).length > 1 ? machineDisplayName(labels[i]) : name,
  )
}
