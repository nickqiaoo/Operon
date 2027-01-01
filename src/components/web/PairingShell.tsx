import type { ReactNode } from 'react'
import { KeyRound } from 'lucide-react'

/** The card a phone or browser shows while it is not paired yet: covers the page, one thing at a time. */
export function PairingShell({
  title,
  description,
  children,
}: {
  title: ReactNode
  description: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm space-y-5 rounded-xl border border-border/50 bg-muted/10 p-6">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-primary/10 p-2 text-primary">
            <KeyRound className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-medium">{title}</h1>
            <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{description}</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  )
}
