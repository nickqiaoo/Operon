import { MAC_FAMILIES, type MacFamily } from './mac-family'

export { MAC_FAMILIES, type MacFamily }

/**
 * Device kinds a machine reports to Broker / direct peers, or that the UI
 * falls back to inferring from its hostname.
 */
export const MACHINE_DEVICES = [
  ...MAC_FAMILIES,
  'server',
  'windows-laptop',
  'windows-desktop',
  'linux-laptop',
  'linux-desktop',
  'laptop',
  'computer',
] as const

export type MachineDevice = (typeof MACHINE_DEVICES)[number]

const MACHINE_DEVICE_SET: ReadonlySet<string> = new Set(MACHINE_DEVICES)
const MAC_FAMILY_SET: ReadonlySet<string> = new Set(MAC_FAMILIES)

export function isMachineDevice(value: unknown): value is MachineDevice {
  return typeof value === 'string' && MACHINE_DEVICE_SET.has(value)
}

export function isMacFamily(value: unknown): value is MacFamily {
  return typeof value === 'string' && MAC_FAMILY_SET.has(value)
}
