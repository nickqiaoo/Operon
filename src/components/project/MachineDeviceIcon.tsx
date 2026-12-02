import { Laptop, Monitor, Server } from "lucide-react"
import { cn } from "@/lib/utils"
import { useMacIcon } from "@/lib/delegation-queries"
import { machineDevice, type MachineDevice } from "@/lib/machine-device"
import type { MacFamily } from "@shared/mac-family"

/**
 * The OS draws every Mac in one square, at its own scale and height: a laptop
 * sits low in it and an iMac fills it. These even them out.
 */
const MAC_FIT: Record<MacFamily, string> = {
  "macmini": "scale-100",
  "macbook-air": "-translate-y-[3px]",
  "macbook-pro": "-translate-y-[3px]",
  "macbook-neo": "-translate-y-[3px]",
  "macbook": "-translate-y-[3px]",
  "imac": "scale-[.78]",
  "macstudio": "-translate-y-px",
  "macpro": "scale-[.72]",
}

function lineIcon(device: MachineDevice) {
  if (device === "server") return Server
  return device === "laptop" || device.startsWith("macbook") ? Laptop : Monitor
}

/** A machine as it looks: the OS's own picture of that Mac, else a line icon of its kind. */
export function MachineDeviceIcon({ label, className }: { label: string; className?: string }) {
  const device = machineDevice(label)
  const family = device === "laptop" || device === "server" || device === "computer" ? null : device
  const icon = useMacIcon(family)
  // Loading: keep the room, rather than flash the line icon first.
  if (icon === undefined) return <span aria-hidden className="size-9" />
  if (icon && family) {
    return <img src={icon} alt="" draggable={false} data-device={device} className={cn("size-9 max-w-none", MAC_FIT[family], className)} />
  }
  const Icon = lineIcon(device)
  return <Icon aria-hidden data-device={device} className={cn("size-5 shrink-0", className)} strokeWidth={1.5} />
}
