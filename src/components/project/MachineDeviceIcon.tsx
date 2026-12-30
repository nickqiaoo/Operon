import { useId } from 'react'
import { Laptop, Monitor } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useMacIcon } from '@/lib/delegation-queries'
import { resolveMachineDevice, type MachineDevice } from '@/lib/machine-device'
import { isMacFamily, type MacFamily } from '@shared/machine-device'

/**
 * The OS draws every Mac in one square, at its own scale and height: a laptop
 * sits low in it and an iMac fills it. These even them out.
 */
const MAC_FIT: Record<MacFamily, string> = {
  macmini: 'scale-100',
  'macbook-air': '-translate-y-[3px]',
  'macbook-pro': '-translate-y-[3px]',
  'macbook-neo': '-translate-y-[3px]',
  macbook: '-translate-y-[3px]',
  imac: 'scale-[.78]',
  macstudio: '-translate-y-px',
  macpro: 'scale-[.72]',
}

function isLaptop(device: MachineDevice): boolean {
  return device === 'laptop' || device === 'windows-laptop' || device === 'linux-laptop' || device.startsWith('macbook')
}

/** Brushed-aluminum 2U rack server SVG sized and shaded to sit naturally beside native Mac icons. */
function ServerDeviceIcon({ className }: { className?: string }) {
  const id = useId()
  return (
    <svg
      aria-hidden
      data-device="server"
      viewBox="0 0 64 64"
      fill="none"
      className={cn('size-9 max-w-none shrink-0', className)}
    >
      <defs>
        <linearGradient id={`${id}-top`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#E5E9EF" />
          <stop offset="100%" stopColor="#C5CCD6" />
        </linearGradient>
        <linearGradient id={`${id}-face`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#A9B2BE" />
          <stop offset="14%" stopColor="#E6EAF0" />
          <stop offset="50%" stopColor="#DCE1E8" />
          <stop offset="86%" stopColor="#E6EAF0" />
          <stop offset="100%" stopColor="#A4ADBA" />
        </linearGradient>
        <linearGradient id={`${id}-face2`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#9CA5B2" />
          <stop offset="14%" stopColor="#D7DCE4" />
          <stop offset="50%" stopColor="#CFD5DF" />
          <stop offset="86%" stopColor="#D7DCE4" />
          <stop offset="100%" stopColor="#97A0AE" />
        </linearGradient>
        <linearGradient id={`${id}-slot`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#4B5563" />
          <stop offset="100%" stopColor="#768190" />
        </linearGradient>
        <radialGradient id={`${id}-sh`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#000000" stopOpacity="0.26" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="32" cy="49.2" rx="20" ry="2.6" fill={`url(#${id}-sh)`} />
      <path
        d="M16.2 18.6C16.9 17.8 18 17.3 19.3 17.3H44.7C46 17.3 47.1 17.8 47.8 18.6L52.2 23.8C52.6 24.3 52.3 25 51.6 25H12.4C11.7 25 11.4 24.3 11.8 23.8L16.2 18.6Z"
        fill={`url(#${id}-top)`}
      />
      <path d="M13 24.6H51" stroke="#FFFFFF" strokeOpacity="0.72" strokeWidth="0.8" />
      <rect x="11.5" y="24.2" width="41" height="10.8" rx="2.4" fill={`url(#${id}-face)`} />
      <rect x="15.8" y="27.8" width="12.2" height="1.4" rx="0.7" fill={`url(#${id}-slot)`} />
      <rect x="15.8" y="30.4" width="12.2" height="1.4" rx="0.7" fill={`url(#${id}-slot)`} />
      <circle cx="42.8" cy="29.6" r="1.35" fill="#22C55E" />
      <circle cx="47.2" cy="29.6" r="1.05" fill="#94A3B8" />
      <rect x="13" y="35" width="38" height="1.6" rx="0.5" fill="#475569" fillOpacity="0.32" />
      <rect x="11.5" y="36.2" width="41" height="11.2" rx="2.5" fill={`url(#${id}-face2)`} />
      <rect x="15.8" y="39.9" width="12.2" height="1.4" rx="0.7" fill={`url(#${id}-slot)`} />
      <rect x="15.8" y="42.5" width="12.2" height="1.4" rx="0.7" fill={`url(#${id}-slot)`} />
      <rect x="31" y="39.9" width="7.2" height="4" rx="0.9" fill="#64748B" fillOpacity="0.26" />
      <circle cx="42.8" cy="41.8" r="1.35" fill="#22C55E" />
      <circle cx="47.2" cy="41.8" r="1.05" fill="#F59E0B" />
      <path d="M14.5 47.6H49.5" stroke="#334155" strokeOpacity="0.28" strokeWidth="0.9" strokeLinecap="round" />
    </svg>
  )
}

/** A machine as it looks: the OS's own picture of a Mac, our rack SVG for a server, else a line icon. */
export function MachineDeviceIcon({
  label,
  device,
  className,
}: {
  label: string
  device?: MachineDevice
  className?: string
}) {
  const resolved = resolveMachineDevice(label, device)
  const family = isMacFamily(resolved) ? resolved : null
  const icon = useMacIcon(family)
  // Loading: keep the room, rather than flash the line icon first.
  if (icon === undefined) return <span aria-hidden className="size-9" />
  if (icon && family) {
    return (
      <img
        src={icon}
        alt=""
        draggable={false}
        data-device={resolved}
        className={cn('size-9 max-w-none', MAC_FIT[family], className)}
      />
    )
  }
  if (resolved === 'server') {
    return <ServerDeviceIcon className={className} />
  }
  const Icon = isLaptop(resolved) ? Laptop : Monitor
  return <Icon aria-hidden data-device={resolved} className={cn('size-5 shrink-0', className)} strokeWidth={1.5} />
}
