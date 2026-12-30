import { useCallback, useEffect, useMemo, useState } from 'react'
import { Globe, RefreshCw, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getServerHistory, removeServerHistory, subscribeServerHistory, type LocalServerEntry } from './serverHistory'
import { EmptyState } from '@/components/ui/empty-state'
import { IconButton } from '@/components/ui/icon-button'
import { FormattedMessage, useIntl } from 'react-intl'

interface LocalServersLandingProps {
  /** Open the chosen server's URL in this browser tab's webview. */
  onOpen: (url: string) => void
}

type Filter = 'online' | 'all'

interface ServerRow extends LocalServerEntry {
  online: boolean
}

/**
 * The in-app browser's empty/landing state — codex-style. Lists the local
 * addresses the user has opened before (tracked in `serverHistory`) so they
 * can be reopened with one click. We never scan listening ports; the status
 * dot reflects a liveness probe of each remembered port.
 */
export function LocalServersLanding({ onOpen }: LocalServersLandingProps) {
  const intl = useIntl()
  const canProbe = typeof window !== 'undefined' && Boolean(window.electronAPI?.probeLocalServers)
  const [history, setHistory] = useState<LocalServerEntry[]>(() => getServerHistory())
  const [online, setOnline] = useState<Record<number, boolean>>({})
  const [filter, setFilter] = useState<Filter>('all')
  const [loading, setLoading] = useState(false)

  // Live-update the list as the user opens new servers in any tab.
  useEffect(() => subscribeServerHistory(() => setHistory(getServerHistory())), [])

  const refresh = useCallback(() => {
    const entries = getServerHistory()
    setHistory(entries)
    if (!canProbe || entries.length === 0) {
      setOnline({})
      return
    }
    setLoading(true)
    window
      .electronAPI!.probeLocalServers(entries.map((e) => e.port))
      .then((results) => {
        const map: Record<number, boolean> = {}
        for (const r of results) map[r.port] = r.online
        setOnline(map)
      })
      .catch(() => setOnline({}))
      .finally(() => setLoading(false))
  }, [canProbe])

  useEffect(() => {
    refresh()
  }, [refresh])

  const rows = useMemo<ServerRow[]>(
    () => history.map((e) => ({ ...e, online: online[e.port] ?? false })),
    [history, online],
  )
  const visible = useMemo(() => (filter === 'online' ? rows.filter((r) => r.online) : rows), [rows, filter])

  const handleRemove = (url: string) => {
    removeServerHistory(url)
    setHistory(getServerHistory())
  }

  return (
    <div className="absolute inset-0 overflow-auto bg-background">
      <div className="mx-auto flex min-h-full w-full max-w-[460px] flex-col items-center gap-7 px-6 py-12">
        <div className="flex flex-col items-center gap-2 text-center">
          <Globe aria-hidden className="size-5 text-muted-foreground" strokeWidth={1.6} />
          <div className="text-sm text-muted-foreground">
            <FormattedMessage id="browser.landing.hint" defaultMessage="Enter a URL to open a page" />
          </div>
        </div>

        <div className="w-full">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-normal text-muted-foreground">
              <FormattedMessage id="browser.landing.local" defaultMessage="On this computer" />
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFilter((f) => (f === 'online' ? 'all' : 'online'))}
                className="rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
              >
                {filter === 'online' ? (
                  <FormattedMessage id="browser.landing.online" defaultMessage="Online" />
                ) : (
                  <FormattedMessage id="browser.landing.all" defaultMessage="All" />
                )}
              </button>
              <IconButton
                label={intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' })}
                onClick={refresh}
              >
                <RefreshCw className={cn(loading && 'animate-spin')} />
              </IconButton>
            </div>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              title={
                <FormattedMessage
                  id="browser.landing.empty"
                  defaultMessage="Open a localhost URL and it will show up here."
                />
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState
              title={<FormattedMessage id="browser.landing.noneOnline" defaultMessage="No local servers are online" />}
            />
          ) : (
            <div className="flex flex-col gap-0.5">
              {visible.map((server) => (
                <div
                  key={`${server.host}:${server.port}`}
                  className="group flex items-center gap-3 rounded-lg p-2 transition-colors hover:bg-row-hover"
                >
                  <button
                    type="button"
                    onClick={() => onOpen(server.url)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
                      <Globe aria-hidden className="size-4" strokeWidth={1.6} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground">{server.title}</div>
                      <div className="truncate text-xs text-muted-foreground">{`${server.host}:${server.port}`}</div>
                    </div>
                  </button>
                  <span
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      server.online ? 'bg-accent-green' : 'bg-muted-foreground/40',
                    )}
                    title={
                      server.online
                        ? intl.formatMessage({ id: 'browser.landing.online', defaultMessage: 'Online' })
                        : intl.formatMessage({ id: 'browser.landing.offline', defaultMessage: 'Offline' })
                    }
                  />
                  <IconButton
                    label={intl.formatMessage(
                      { id: 'browser.landing.remove', defaultMessage: 'Remove {name}' },
                      { name: `${server.host}:${server.port}` },
                    )}
                    onClick={() => handleRemove(server.url)}
                    className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <X />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
