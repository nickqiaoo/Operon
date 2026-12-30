import { useState } from 'react'
import { cn } from '@/lib/utils'
import { useAuthedObjectUrl } from '@/hooks/useAuthedObjectUrl'

// Plugin logo: the manifest image when available, otherwise a brand-coloured initial fallback.
export function PluginLogo({
  url,
  name,
  color,
  size = 'md',
}: {
  url?: string
  name: string
  color?: string
  size?: 'sm' | 'md' | 'lg' | 'xl'
}) {
  const [failed, setFailed] = useState(false)
  // A cached-repo logo is served by our own backend, which on web means the
  // broker — and the broker wants a bearer header no <img src> can send. Fetch
  // those for a blob: URL; manifest logos are plain external URLs, left alone.
  const viaBroker = __APP_TARGET__ === 'web' && !!url && url.includes('/api/plugins/asset') ? url : null
  const objectUrl = useAuthedObjectUrl(viaBroker)
  const src = viaBroker ? objectUrl : url
  const dim =
    size === 'xl'
      ? 'h-16 w-16 rounded-xl text-2xl'
      : size === 'lg'
        ? 'h-10 w-10 rounded-lg text-sm'
        : size === 'sm'
          ? 'h-5 w-5 rounded-md text-[10px]'
          : 'h-8 w-8 rounded-md text-[11px]'
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        // Logos are drawn for a light plate; a black one would vanish on the dark canvas.
        className={cn('shrink-0 border border-border/40 bg-white object-contain', dim)}
      />
    )
  }
  return (
    <div
      className={cn('flex shrink-0 items-center justify-center font-semibold text-white', dim)}
      style={{ backgroundColor: color ?? '#94a3b8' }}
    >
      {name.slice(0, 1).toUpperCase()}
    </div>
  )
}
