import { cn } from "@/lib/utils"

/**
 * A row's status dot, at its right end. It takes the width of an icon, so it sits
 * centred under the + of its group's heading instead of out at the edge.
 */
export function SidebarDot({ label, className }: { label: string; className: string }) {
  return (
    <span role="img" aria-label={label} className="flex size-4 shrink-0 items-center justify-center">
      <span className={cn("size-2 rounded-full", className)} />
    </span>
  )
}
