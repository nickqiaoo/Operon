import { useIntl } from 'react-intl'
import { Skeleton } from '@/components/ui/skeleton'

export function MobileListSkeleton() {
  const intl = useIntl()
  return (
    <div role="status" aria-label={intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}>
      <Skeleton className="mb-2 mt-5 h-4 w-20" />
      {[64, 48, 72, 56, 40, 60].map((width) => (
        <div key={width} className="flex h-mobile-row items-center gap-3">
          <Skeleton className="size-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5" style={{ width: width + '%' }} />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function ChatsListSkeleton() {
  return (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex h-mobile-row items-center gap-3 px-3" style={{ opacity: 1 - i * 0.1 }}>
          <Skeleton className="size-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-5/6" />
          </div>
          <Skeleton className="h-3 w-10 shrink-0" />
        </div>
      ))}
    </>
  )
}
