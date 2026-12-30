import { AlertCircle, Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { cn } from '@/lib/utils'
import { Skeleton } from './skeleton'

export function Loading({ className }: { className?: string }) {
  return (
    <div
      role="status"
      className={cn('flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground', className)}
    >
      <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
      <FormattedMessage id="common.loading" defaultMessage="Loading…" />
    </div>
  )
}

export function LoadFailed({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
      <AlertCircle aria-hidden className="size-4" />
      <FormattedMessage id="settings.loadFailed" defaultMessage="Failed to load" />
      <button type="button" className="rounded-md px-2 py-1 text-foreground hover:bg-row-hover" onClick={() => retry()}>
        <FormattedMessage id="common.retry" defaultMessage="Retry" />
      </button>
    </div>
  )
}

/** Match the provider and agent master/detail layout without showing editable defaults. */
export function SettingsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="grid gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
      <span className="sr-only">
        <FormattedMessage id="common.loading" defaultMessage="Loading…" />
      </span>
      <div aria-hidden className="space-y-5 px-2 pt-1 lg:border-r lg:border-border/40">
        <Skeleton className="h-3 w-16" />
        {['w-24', 'w-20', 'w-28', 'w-20', 'w-24'].map((width, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-5 rounded-full" />
            <Skeleton className={cn('h-3', width)} />
          </div>
        ))}
      </div>
      <div aria-hidden className="hidden space-y-5 lg:block">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-9 w-full rounded-lg" />
        <Skeleton className="h-9 w-full rounded-lg" />
      </div>
    </div>
  )
}
