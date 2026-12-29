import * as React from "react"
import * as SwitchPrimitive from "@radix-ui/react-switch"

import { ControlLabelContext } from "@/components/ui/control-label"
import { cn } from "@/lib/utils"

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  const label = React.useContext(ControlLabelContext)
  const named = props["aria-label"] ?? props["aria-labelledby"] ?? props.id
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      aria-labelledby={named ? undefined : label}
      className={cn(
        "peer data-[state=checked]:bg-accent-green data-[state=unchecked]:bg-muted-foreground/30 focus-visible:border-ring focus-visible:ring-ring/50 inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-full border border-transparent shadow-card transition-colors outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "bg-white pointer-events-none block size-4 rounded-full ring-0 transition-transform data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=unchecked]:translate-x-0"
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
