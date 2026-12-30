import type { ReactNode } from 'react'
import { endpointLogo, modelLogo, providerLogo } from '@/lib/provider-logos'
import { cn } from '@/lib/utils'
import { LogoImage } from './LogoImage'

export function ProviderIcon({ id, size = 14 }: { id: string; size?: number }) {
  const logo = providerLogo(id)
  if (!logo)
    return <span className="inline-block rounded bg-muted/60 flex-shrink-0" style={{ width: size, height: size }} />
  return (
    <LogoImage
      logo={logo}
      width={size}
      height={size}
      className="max-w-none shrink-0"
      style={{ width: size, height: size }}
    />
  )
}

export function ModelIcon({ model, provider, size = 14 }: { model: string; provider?: string; size?: number }) {
  const logo = modelLogo(model, provider) ?? endpointLogo
  // max-w-none: preflight's `img { max-width: 100% }` would otherwise scale the
  // logo down inside a button squeezed narrower than its content.
  return (
    <LogoImage
      logo={logo}
      width={size}
      height={size}
      className="max-w-none shrink-0"
      style={{ width: size, height: size }}
    />
  )
}

/** A provider's existing logo beside its name or model, wherever an agent is credited. */
export function ProviderLabel({
  id,
  children,
  className,
  size = 13,
}: {
  id: string
  children?: ReactNode
  className?: string
  size?: number
}) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 align-middle', className)}>
      <ProviderIcon id={id} size={size} />
      <span className="min-w-0 truncate">{children ?? id}</span>
    </span>
  )
}
