import { useQuery } from '@tanstack/react-query'
import { Shapes } from 'lucide-react'
import { appCatalog } from '@/lib/mcp-app-queries'
import { cn } from '@/lib/utils'
import { FormattedMessage } from 'react-intl'

export function AppIcon({ src, className, onError }: { src?: string; className?: string; onError?: () => void }) {
  return src ? (
    <img
      src={src}
      alt=""
      draggable={false}
      onError={onError}
      // design-ok C4: the shape of an app icon at any size
      className={cn('shrink-0 rounded-[22%] object-cover', className)}
    />
  ) : (
    <Shapes className={cn('shrink-0 text-muted-foreground', className)} />
  )
}

/** Title and logo of an installed app, read from the catalog the sidebar already loads. */
export function useAppInfo(appId: string | undefined, nodeId?: string) {
  const catalog = useQuery({ ...appCatalog(nodeId), enabled: !!appId })
  const app = appId ? catalog.data?.find((a) => a.id === appId) : undefined
  return { title: app?.title, icon: app?.icon }
}

/**
 * What an app shows until its view has connected. `inline` is a card in the
 * transcript; the other mounts fill their panel, so the logo sits centered in it.
 */
export function AppLoading({
  appId,
  nodeId,
  title,
  inline,
  className,
}: {
  appId?: string
  nodeId?: string
  title: string
  inline?: boolean
  className?: string
}) {
  const app = useAppInfo(appId, nodeId)
  const name = app.title ?? title
  return (
    <div
      role="status"
      aria-label={'Loading ' + name}
      className={cn(
        'flex flex-col items-center justify-center gap-3 bg-background',
        inline ? 'h-40 rounded-xl border border-border/50 dark:border-border/35' : 'h-full min-h-48 w-full',
        className,
      )}
    >
      <AppIcon
        src={app.icon}
        className={cn(inline ? 'size-8' : 'size-10', 'animate-pulse motion-reduce:animate-none')}
      />
      <div className="flex flex-col items-center gap-0.5">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <span className="text-xs text-muted-foreground shimmer motion-reduce:shimmer-none">
          <FormattedMessage id="common.loading" defaultMessage="Loading…" />
        </span>
      </div>
    </div>
  )
}
