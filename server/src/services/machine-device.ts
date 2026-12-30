import { execFile } from 'node:child_process'
import { access, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { MacFamily, MachineDevice } from '@shared/machine-device'

const run = promisify(execFile)

const CORE_TYPES_CONTENTS = '/System/Library/CoreServices/CoreTypes.bundle/Contents'

/** SMBIOS chassis types (Table 17): portable / laptop form factors. */
const LAPTOP_CHASSIS = new Set([8, 9, 10, 11, 14, 30, 31, 32])
/** SMBIOS chassis types: rack / blade / server form factors. */
const SERVER_CHASSIS = new Set([17, 23, 25, 28, 29])
/** SMBIOS chassis types: desktop / workstation / mini-PC form factors. */
const DESKTOP_CHASSIS = new Set([3, 4, 5, 6, 7, 13, 15, 16, 35, 36])

const CLOUD_OR_VM_VENDOR =
  /amazon|ec2|alibaba|aliyun|tencent|google|digitalocean|hetzner|vultr|linode|oracle|openstack|qemu|kvm|xen|vmware|virtualbox|bochs|bhyve|parallels/i

let cachedPromise: Promise<MachineDevice> | null = null
let cachedDevice: MachineDevice | undefined

/** Fast-path for older Mac identifiers (e.g. `Macmini9,1`, `MacBookPro18,3`). */
export function macFamilyFromModel(model: string): MacFamily | null {
  const trimmed = model.trim()
  if (/^Macmini/i.test(trimmed)) return 'macmini'
  if (/^MacStudio/i.test(trimmed)) return 'macstudio'
  if (/^MacBookPro/i.test(trimmed)) return 'macbook-pro'
  if (/^MacBookAir/i.test(trimmed)) return 'macbook-air'
  if (/^MacBookNeo/i.test(trimmed)) return 'macbook-neo'
  if (/^MacBook/i.test(trimmed)) return 'macbook'
  if (/^iMac/i.test(trimmed)) return 'imac'
  if (/^MacPro/i.test(trimmed)) return 'macpro'
  return null
}

/** Maps a CoreTypes UTI (e.g. `com.apple.macmini-2024`) to a `MacFamily`. */
export function macFamilyFromTypeId(typeId: string): MacFamily | null {
  const lower = typeId.toLowerCase()
  if (lower.includes('macmini')) return 'macmini'
  if (lower.includes('macstudio')) return 'macstudio'
  if (lower.includes('macbookpro') || lower.includes('macbook-pro')) return 'macbook-pro'
  if (lower.includes('macbookair') || lower.includes('macbook-air')) return 'macbook-air'
  if (lower.includes('macbookneo') || lower.includes('macbook-neo')) return 'macbook-neo'
  if (lower.includes('macbook')) return 'macbook'
  if (lower.includes('imac')) return 'imac'
  if (lower.includes('macpro') || lower.includes('mac-pro')) return 'macpro'
  return null
}

export interface LinuxHostSignals {
  inContainer: boolean
  chassisType?: number
  vendor?: string
  productName?: string
  hasBattery: boolean
  hasDesktopSession: boolean
}

export function classifyLinuxDevice(signals: LinuxHostSignals): MachineDevice {
  if (signals.inContainer) return 'server'
  if (signals.chassisType !== undefined && SERVER_CHASSIS.has(signals.chassisType)) return 'server'
  const vendorInfo = `${signals.vendor ?? ''} ${signals.productName ?? ''}`
  const isCloudOrVm = CLOUD_OR_VM_VENDOR.test(vendorInfo) || /virtual machine/i.test(vendorInfo)
  if (isCloudOrVm && !signals.hasDesktopSession) return 'server'
  if (signals.hasBattery || (signals.chassisType !== undefined && LAPTOP_CHASSIS.has(signals.chassisType))) {
    return 'linux-laptop'
  }
  if (signals.hasDesktopSession) return 'linux-desktop'
  if (!isCloudOrVm && signals.chassisType !== undefined && DESKTOP_CHASSIS.has(signals.chassisType)) {
    return 'linux-desktop'
  }
  return 'server'
}

export interface WindowsHostSignals {
  productType?: number
  chassisTypes?: number[]
  hasBattery?: boolean
}

export function classifyWindowsDevice(signals: WindowsHostSignals): MachineDevice {
  if (signals.productType === 2 || signals.productType === 3) return 'server'
  if (signals.hasBattery || signals.chassisTypes?.some((t) => LAPTOP_CHASSIS.has(t))) {
    return 'windows-laptop'
  }
  return 'windows-desktop'
}

/** Detect and cache this machine's device kind. Safe to call repeatedly. */
export function detectLocalMachineDevice(): Promise<MachineDevice> {
  if (!cachedPromise) {
    cachedPromise = detectUncached()
      .catch(() => fallbackForPlatform(process.platform))
      .then((device) => {
        cachedDevice = device
        return device
      })
  }
  return cachedPromise
}

/** Returns the cached device synchronously if detection has already completed. */
export function getCachedLocalMachineDevice(): MachineDevice | undefined {
  return cachedDevice
}

function fallbackForPlatform(platform: NodeJS.Platform): MachineDevice {
  if (platform === 'win32') return 'windows-desktop'
  if (platform === 'linux') return 'server'
  return 'computer'
}

async function detectUncached(): Promise<MachineDevice> {
  if (process.platform === 'darwin') return detectMacDevice()
  if (process.platform === 'linux') return detectLinuxDevice()
  if (process.platform === 'win32') return detectWindowsDevice()
  return 'computer'
}

interface CoreTypesDeclaration {
  UTTypeIdentifier?: unknown
  UTTypeConformsTo?: unknown
  UTTypeTagSpecification?: Record<string, unknown>
}

interface CoreTypesPlist {
  UTExportedTypeDeclarations?: unknown
  UTImportedTypeDeclarations?: unknown
}

async function detectMacDevice(): Promise<MachineDevice> {
  const { stdout } = await run('/usr/sbin/sysctl', ['-n', 'hw.model'], { timeout: 2_000 })
  const model = stdout.trim()
  if (!model) return 'computer'
  const direct = macFamilyFromModel(model)
  if (direct) return direct

  const fromCoreTypes = await lookupMacFamilyInCoreTypes(model)
  return fromCoreTypes ?? 'computer'
}

async function lookupMacFamilyInCoreTypes(model: string): Promise<MacFamily | null> {
  const libraryDir = join(CORE_TYPES_CONTENTS, 'Library')
  const bundles = await readdir(libraryDir).catch(() => [])
  const plists = [
    join(CORE_TYPES_CONTENTS, 'Info.plist'),
    ...bundles.map((bundle) => join(libraryDir, bundle, 'Contents/Info.plist')),
  ]
  const results = await Promise.all(plists.map((plist) => matchModelInPlist(plist, model)))
  return results.find((family): family is MacFamily => family !== null) ?? null
}

async function matchModelInPlist(plistPath: string, model: string): Promise<MacFamily | null> {
  try {
    const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
      timeout: 3_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    const parsed = JSON.parse(stdout) as CoreTypesPlist
    const declarations = [
      ...(Array.isArray(parsed.UTExportedTypeDeclarations) ? parsed.UTExportedTypeDeclarations : []),
      ...(Array.isArray(parsed.UTImportedTypeDeclarations) ? parsed.UTImportedTypeDeclarations : []),
    ] as CoreTypesDeclaration[]

    for (const decl of declarations) {
      const codes = decl?.UTTypeTagSpecification?.['com.apple.device-model-code']
      const list = Array.isArray(codes) ? codes : typeof codes === 'string' ? [codes] : []
      if (!list.includes(model)) continue
      const candidates: string[] = []
      if (typeof decl.UTTypeIdentifier === 'string') candidates.push(decl.UTTypeIdentifier)
      if (typeof decl.UTTypeConformsTo === 'string') candidates.push(decl.UTTypeConformsTo)
      else if (Array.isArray(decl.UTTypeConformsTo)) {
        for (const item of decl.UTTypeConformsTo) if (typeof item === 'string') candidates.push(item)
      }
      for (const candidate of candidates) {
        const family = macFamilyFromTypeId(candidate)
        if (family) return family
      }
    }
  } catch {
    // Missing or unreadable plist in this bundle — ignore.
  }
  return null
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function readTrimmed(path: string): Promise<string | undefined> {
  try {
    const value = (await readFile(path, 'utf8')).trim()
    return value || undefined
  } catch {
    return undefined
  }
}

async function detectLinuxDevice(): Promise<MachineDevice> {
  const [dockerEnv, containerEnv, cgroup, chassisRaw, vendor, productName, powerEntries] = await Promise.all([
    fileExists('/.dockerenv'),
    fileExists('/run/.containerenv'),
    readTrimmed('/proc/1/cgroup'),
    readTrimmed('/sys/class/dmi/id/chassis_type'),
    readTrimmed('/sys/class/dmi/id/sys_vendor'),
    readTrimmed('/sys/class/dmi/id/product_name'),
    readdir('/sys/class/power_supply').catch(() => []),
  ])
  const inContainer =
    dockerEnv || containerEnv || Boolean(cgroup && /docker|kubepods|containerd|lxc|podman/i.test(cgroup))
  const chassisNum = chassisRaw ? Number.parseInt(chassisRaw, 10) : Number.NaN
  const chassisType = Number.isFinite(chassisNum) ? chassisNum : undefined
  const hasBattery = powerEntries.some((entry) => /^BAT/i.test(entry))
  const hasDesktopSession = Boolean(
    process.env.DISPLAY || process.env.WAYLAND_DISPLAY || process.env.XDG_CURRENT_DESKTOP || process.versions.electron,
  )
  return classifyLinuxDevice({ inContainer, chassisType, vendor, productName, hasBattery, hasDesktopSession })
}

async function detectWindowsDevice(): Promise<MachineDevice> {
  try {
    const script = [
      '$os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue',
      '$enc = Get-CimInstance Win32_SystemEnclosure -ErrorAction SilentlyContinue',
      '$bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue',
      '[pscustomobject]@{ productType = $os.ProductType; chassisTypes = @($enc.ChassisTypes); hasBattery = ($null -ne $bat) } | ConvertTo-Json -Compress',
    ].join('; ')
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 3_000,
    })
    const parsed = JSON.parse(stdout.trim()) as { productType?: unknown; chassisTypes?: unknown; hasBattery?: unknown }
    const chassisTypes = Array.isArray(parsed.chassisTypes)
      ? parsed.chassisTypes.filter((v): v is number => typeof v === 'number')
      : typeof parsed.chassisTypes === 'number'
        ? [parsed.chassisTypes]
        : []
    return classifyWindowsDevice({
      productType: typeof parsed.productType === 'number' ? parsed.productType : undefined,
      chassisTypes,
      hasBattery: parsed.hasBattery === true,
    })
  } catch {
    return 'windows-desktop'
  }
}
