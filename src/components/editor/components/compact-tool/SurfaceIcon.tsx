import { useContext, useMemo, useState } from 'react'
import { QueryClientContext, useQuery } from '@tanstack/react-query'
import { AppWindowIcon, GlobeIcon } from 'lucide-react'
import type { ApprovalSubject } from '@operon/agent-runtime'
import type { ToolSurface } from '@shared/tool-rendering/toolSurface'
import { faviconOf } from '@/components/browser/browserHistory'
import { AppIcon } from '@/components/mcp-apps/AppIcon'
import { useChatNodeId } from '@/lib/chat-api-context'
import { appIconQuery } from '@/lib/computer-use-queries'
import { cn } from '@/lib/utils'

const CHROME_APP_ID = 'com.google.Chrome'

/** The surface an approval is about, so its card and its step share one icon. */
export function surfaceOfSubject(subject: ApprovalSubject | undefined): ToolSurface | undefined {
  if (subject?.app) return { kind: 'app', appId: subject.app.id }
  if (subject?.origin || subject?.kind === 'history') {
    return { kind: 'browser', chrome: subject.kind === 'history', url: subject.origin }
  }
  return undefined
}

type FallbackIcon = typeof GlobeIcon

function InstalledAppIcon({
  appId,
  fallback: Fallback,
  className,
}: {
  appId: string
  fallback: FallbackIcon
  className?: string
}) {
  const { data } = useQuery(appIconQuery(appId, useChatNodeId()))
  // macOS icons bring their own shape and margin.
  return data ? (
    <img
      src={data.icon}
      alt=""
      title={data.name}
      draggable={false}
      className={cn('size-4 shrink-0 object-contain', className)}
    />
  ) : (
    <Fallback className={cn('shrink-0', className)} />
  )
}

/** The app or site a step acted on, by its own icon. */
export function SurfaceIcon({ surface, className }: { surface: ToolSurface; className?: string }) {
  const url = surface.kind === 'browser' ? surface.url : undefined
  const favicon = useMemo(() => (url ? faviconOf(url) : null), [url])
  const [broken, setBroken] = useState<string | null>(null)
  const hasQueries = useContext(QueryClientContext) !== undefined

  if (favicon && favicon !== broken) {
    return <AppIcon src={favicon} className={cn('size-4', className)} onError={() => setBroken(favicon)} />
  }
  const Fallback = surface.kind === 'app' ? AppWindowIcon : GlobeIcon
  const appId = surface.kind === 'app' ? surface.appId : surface.chrome ? CHROME_APP_ID : undefined
  return appId && hasQueries ? (
    <InstalledAppIcon appId={appId} fallback={Fallback} className={className} />
  ) : (
    <Fallback className={cn('shrink-0', className)} />
  )
}
