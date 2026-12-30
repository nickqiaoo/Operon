import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { AlertTriangle, Check, KeyRound, Loader2, RefreshCw, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import {
  appExtensionKeys,
  appExtensionMarket,
  changeAppExtension,
  installedExtensions,
  type AppExtension,
} from '@/lib/app-extension-queries'
import { useLocalAppCatalog } from '@/lib/mcp-app-queries'
import { useNavigationStore } from '@/stores/navigation-store'
import {
  invalidateAfterPluginChange,
  refreshMarketplace,
  useInstalledPlugins,
  useMarketplace,
  useMarketplaceDetails,
} from '@/lib/plugin-queries'
import { cn } from '@/lib/utils'
import type { OperonPluginDTO } from '@/types/plugin'
import { SearchInput } from '@/components/ui/search-input'
import { EmptyState } from '@/components/ui/empty-state'
import {
  APP_EXTENSION_SOURCE_PREFIX,
  ConnectorSupportBadge,
  type MarketEntryView,
  type Shelf,
  errorMessage,
  filterViews,
  groupIntoShelves,
  toView,
} from './plugin-market'
import { PluginDetail } from './PluginDetail'
import { InstallFromSource } from './InstallFromSource'
import { PluginLogo } from './PluginLogo'
import { unwrap } from '@/lib/unwrap'

/**
 * Session-independent plugin management, styled as an app marketplace (à la the ChatGPT apps
 * gallery). Operon's built-in registries are browsed automatically
 * on open; entries are grouped into Featured + category shelves. Both installed apps and marketplace
 * entries open the SAME detail view — enable/disable, per-MCP toggles, and install all live there.
 * The Add dialog accepts a github / zip / local path source.
 */
const NO_PLUGINS: OperonPluginDTO[] = []

const NO_BROWSE_ERRORS: Array<{ source: string; message: string }> = []

export function usePluginCatalog(enabled: boolean) {
  const installedQuery = useInstalledPlugins({ enabled })
  const marketplaceQuery = useMarketplace(enabled)
  const entries = marketplaceQuery.data?.entries ?? null
  const details = useMarketplaceDetails(enabled ? entries : null)
  return { installedQuery, marketplaceQuery, entries, details }
}

export function PluginsSettings({
  selectedId,
  setSelectedId,
  visible,
}: {
  selectedId: string | null
  setSelectedId: (id: string | null) => void
  visible: boolean
}) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const { installedQuery, marketplaceQuery, entries, details } = usePluginCatalog(visible)
  const nodeId = useChatNodeId()
  const appExtMarketQuery = useQuery({ ...appExtensionMarket(nodeId), enabled: visible, retry: false })
  const installedExtQuery = useQuery({ ...installedExtensions(nodeId), enabled: visible, retry: false })
  const catalog = useLocalAppCatalog(nodeId, visible)
  const installed = installedQuery.data ?? NO_PLUGINS
  const browseErrors = marketplaceQuery.data?.errors ?? NO_BROWSE_ERRORS
  const browsing = marketplaceQuery.isFetching || appExtMarketQuery.isFetching
  const failures = [
    errorMessage(marketplaceQuery.error),
    appExtMarketQuery.error ? `App marketplace: ${errorMessage(appExtMarketQuery.error)}` : null,
    installedExtQuery.error ? `Installed apps: ${errorMessage(installedExtQuery.error)}` : null,
  ].filter(Boolean)
  const browseError = failures.join(' · ') || null
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')

  // Install / navigation state.
  const [installError, setInstallError] = useState<string | null>(null)
  const sourceSession = useRef(0)
  function changeAdding(open: boolean) {
    sourceSession.current++
    setInstallError(null)
    setAdding(open)
  }

  // Buttons stay disabled until this resolves, so it only waits for what is installed.
  const reloadInstalled = useCallback(async () => {
    void queryClient.invalidateQueries({ queryKey: appExtensionMarket(nodeId).queryKey })
    await Promise.all([
      invalidateAfterPluginChange(queryClient),
      queryClient.invalidateQueries({ queryKey: installedExtensions(nodeId).queryKey }),
    ])
  }, [queryClient, nodeId])

  const browse = useCallback(() => {
    void Promise.all([
      refreshMarketplace(queryClient),
      queryClient.invalidateQueries({ queryKey: appExtensionKeys.all }),
    ])
  }, [queryClient])

  const installation = useMutation({
    mutationFn: async ({ source }: { source: string; key: string; onDone?: () => void }) => {
      if (source.startsWith(APP_EXTENSION_SOURCE_PREFIX)) {
        await changeAppExtension(source.slice(APP_EXTENSION_SOURCE_PREFIX.length), 'install', nodeId)
      } else unwrap(await api.pluginsInstall(source))
    },
    onMutate: () => {
      setInstallError(null)
      return { session: sourceSession.current }
    },
    // The dialog may have been closed, or opened again, while its install ran.
    onSuccess: (_result, { key, onDone }, { session }) => {
      if (key !== '__source__' || session === sourceSession.current) onDone?.()
      return reloadInstalled()
    },
    onError: (error, { key }, started) => {
      if (key !== '__source__' || started?.session === sourceSession.current) setInstallError(error.message)
    },
  })
  const installing = installation.isPending ? installation.variables.key : null
  const install = (source: string, key: string, onDone?: () => void) => {
    if (source) installation.mutate({ source, key, onDone })
  }

  // A marketplace entry is installed when an installed plugin shares its id (install rewrites the
  // source path into the local store, so ids — not sources — are the reliable join key).
  const installedIds = useMemo(() => new Set(installed.map((p) => p.id)), [installed])

  const previousInstalled = useRef(installedIds)
  useEffect(() => {
    if (selectedId && previousInstalled.current.has(selectedId) && !installedIds.has(selectedId)) setSelectedId(null)
    previousInstalled.current = installedIds
  }, [installedIds, selectedId, setSelectedId])

  const views = useMemo<MarketEntryView[]>(() => {
    const marketViews = (entries ?? []).map((e) => toView(e, details[e.source], installedIds.has(e.id)))
    const seen = new Set(marketViews.map((v) => v.entry.id))
    const localExtById = new Map((installedExtQuery.data ?? []).map((ext) => [ext.id, ext]))
    const extViews: MarketEntryView[] = []
    // Installed apps remain discoverable while the remote catalog loads or is unavailable.
    // Prefer the market record when available so version and update detection stay current.
    const appEntries = new Map<string, AppExtension>(localExtById)
    for (const ext of appExtMarketQuery.data ?? []) appEntries.set(ext.id, ext)
    for (const ext of appEntries.values()) {
      if (seen.has(ext.id)) continue
      seen.add(ext.id)
      const localExt = localExtById.get(ext.id)
      const isInstalled = !!localExt || installedIds.has(ext.id)
      extViews.push({
        entry: {
          id: ext.id,
          displayName: ext.name,
          source: `${APP_EXTENSION_SOURCE_PREFIX}${ext.id}`,
          tier: 'featured',
          version: ext.version,
          description: ext.description,
        },
        name: ext.name,
        description: ext.description,
        logoUrl: ext.icon,
        category: 'Apps',
        requiresAuth: false,
        installed: isInstalled,
        appExtension: ext,
        outdated: isInstalled && !!localExt && localExt.sha256 !== ext.sha256,
      })
    }
    return [...extViews, ...marketViews]
  }, [entries, details, installedIds, appExtMarketQuery.data, installedExtQuery.data])

  const shownViews = useMemo(() => filterViews(views, query), [views, query])

  // Logo/brand by plugin id — installed apps reuse their marketplace logo (or own manifest logo).
  const logoById = useMemo(() => {
    const m = new Map<string, { logoUrl?: string; brandColor?: string }>()
    for (const p of installed) {
      if (p.logo) m.set(p.id, { logoUrl: p.logo })
    }
    for (const v of views)
      m.set(v.entry.id, { logoUrl: v.logoUrl ?? m.get(v.entry.id)?.logoUrl, brandColor: v.brandColor })
    return m
  }, [installed, views])

  const selectedView = useMemo(() => views.find((v) => v.entry.id === selectedId) ?? null, [views, selectedId])

  const selectedApp = useMemo(
    () => (selectedId ? (catalog?.find((a) => a.pluginId === selectedId) ?? null) : null),
    [catalog, selectedId],
  )
  const selectedGlobalEntry = selectedApp?.entrypoints.find((e) => e.type === 'global')
  const handleOpenSelectedApp = useMemo(() => {
    if (!selectedApp || !selectedGlobalEntry) return undefined
    return () =>
      useNavigationStore.getState().showMain({
        kind: 'apps',
        selection: {
          id: selectedApp.id,
          tool: selectedGlobalEntry.tool,
          uri: selectedGlobalEntry.uri,
          title: selectedApp.title ?? selectedApp.id,
        },
      })
  }, [selectedApp, selectedGlobalEntry])

  // Detail view: replaces the gallery in place (in-panel drill-down), shared by installed + market.
  if (selectedId) {
    return (
      <PluginDetail
        key={selectedId}
        id={selectedId}
        marketView={selectedView}
        installed={installed}
        logo={logoById.get(selectedId)}
        installing={installing === selectedId}
        installError={installError}
        onInstall={selectedView ? () => install(selectedView.entry.source, selectedId) : undefined}
        onUpdate={selectedView?.outdated ? () => install(selectedView.entry.source, selectedId) : undefined}
        onOpenApp={handleOpenSelectedApp}
        onChanged={reloadInstalled}
        onBack={() => setSelectedId(null)}
      />
    )
  }

  return (
    <div className="space-y-8">
      <MarketplaceGallery
        onAdd={() => changeAdding(true)}
        views={shownViews}
        query={query}
        onQueryChange={setQuery}
        browsing={browsing}
        browseError={browseError}
        browseErrors={browseErrors}
        installing={installing}
        onRefresh={browse}
        onOpen={setSelectedId}
        onInstall={install}
      />

      {installError && !adding && <p className="text-sm text-status-error">{installError}</p>}
      <Dialog open={visible && adding} onOpenChange={changeAdding}>
        <DialogContent aria-describedby={undefined}>
          <InstallFromSource
            installing={installing}
            installError={installError}
            onInstall={(source) => install(source, '__source__', () => changeAdding(false))}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

function MarketplaceGallery({
  onAdd,
  views,
  query,
  onQueryChange,
  browsing,
  browseError,
  browseErrors,
  installing,
  onRefresh,
  onOpen,
  onInstall,
}: {
  onAdd: () => void
  views: MarketEntryView[]
  query: string
  onQueryChange: (query: string) => void
  browsing: boolean
  browseError: string | null
  browseErrors: Array<{ source: string; message: string }>
  installing: string | null
  onRefresh: () => void
  onOpen: (id: string) => void
  onInstall: (source: string, key: string) => void
}) {
  const intl = useIntl()
  const searching = query.trim().length > 0
  // A search shows one flat list of matches — Featured/category shelves would scatter them.
  const shelves = useMemo<Shelf[]>(
    () =>
      searching
        ? views.length > 0
          ? [{ title: 'Results', kind: 'results', items: views }]
          : []
        : groupIntoShelves(views),
    [searching, views],
  )

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-48 flex-1 space-y-2">
          <h1 className="text-xl font-semibold">
            <FormattedMessage id="plugins.title" defaultMessage="Plugins" />
          </h1>
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="settings.plugins.scopeNote"
              defaultMessage="Plugins add skills and MCP servers to <b>every agent</b> — Operon, Claude Code, Codex, OpenCode and the rest. Sign in to a plugin once here and all of them can use it."
              values={{
                b: (chunks: ReactNode) => <span className="font-medium text-foreground/80">{chunks}</span>,
              }}
            />
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <SearchInput
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={intl.formatMessage({
              id: 'settings.plugins.search.placeholder',
              defaultMessage: 'Search plugins…',
            })}
          />

          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8"
            onClick={onRefresh}
            disabled={browsing}
            aria-label={intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' })}
          >
            {browsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </Button>
          <Button type="button" size="sm" variant="secondary" className="h-8 gap-1.5" onClick={onAdd}>
            <Plus className="h-3.5 w-3.5" />
            <FormattedMessage id="plugins.add" defaultMessage="Add" />
          </Button>
        </div>
      </header>
      {browseError && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {browseError}
        </div>
      )}
      {browseErrors.map((e) => (
        <div key={e.source} className="flex items-start gap-2 text-xs text-status-warn">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {e.source}: {e.message}
        </div>
      ))}

      {browsing && views.length === 0 && <GallerySkeleton />}

      {!browsing && views.length === 0 && !browseError && (
        <EmptyState
          title={
            searching ? (
              <FormattedMessage
                id="settings.plugins.search.empty"
                defaultMessage="No plugins match “{query}”."
                values={{ query: query.trim() }}
              />
            ) : (
              <FormattedMessage
                id="settings.plugins.emptyMarketplace"
                defaultMessage="No plugins found in the marketplaces."
              />
            )
          }
        />
      )}

      {shelves.map((shelf) => (
        <div key={shelf.title} className="space-y-2">
          <h3 className="border-b border-border/40 pb-1.5 text-xs font-semibold text-muted-foreground">
            {shelf.kind === 'featured' ? (
              <FormattedMessage id="settings.plugins.shelf.featured" defaultMessage="Featured" />
            ) : shelf.kind === 'all' ? (
              <FormattedMessage id="settings.plugins.shelf.all" defaultMessage="All plugins" />
            ) : shelf.kind === 'more' ? (
              <FormattedMessage id="settings.plugins.shelf.more" defaultMessage="More" />
            ) : shelf.kind === 'results' ? (
              <FormattedMessage
                id="settings.plugins.shelf.results"
                defaultMessage="{count, plural, one {# result} other {# results}}"
                values={{ count: shelf.items.length }}
              />
            ) : (
              // Category shelves come from marketplace keywords — data, not UI copy.
              shelf.title
            )}
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {shelf.items.map((view) => (
              <PluginCard
                key={view.entry.id}
                view={view}
                installing={installing === view.entry.id}
                installDisabled={installing !== null}
                onOpen={() => onOpen(view.entry.id)}
                onInstall={() => onInstall(view.entry.source, view.entry.id)}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}

function PluginCard({
  view,
  installing,
  installDisabled,
  onOpen,
  onInstall,
}: {
  view: MarketEntryView
  installing: boolean
  installDisabled: boolean
  onOpen: () => void
  onInstall: () => void
}) {
  const connectorBlocked = view.entry.connectorSupport !== undefined && view.entry.connectorSupport !== 'supported'
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        'group flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left',
        'transition-colors hover:bg-row-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30',
      )}
    >
      <PluginLogo url={view.logoUrl} name={view.name} color={view.brandColor} size="lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{view.name}</span>
          {view.requiresAuth && <KeyRound className="h-3 w-3 shrink-0 text-muted-foreground" />}
          {view.entry.connectorSupport && <ConnectorSupportBadge support={view.entry.connectorSupport} />}
        </div>
        {view.description && <div className="truncate text-xs text-muted-foreground">{view.description}</div>}
      </div>
      {view.installed && !view.outdated ? (
        <span className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-status-ok">
          <Check className="h-3.5 w-3.5" />{' '}
          <span className="sr-only">
            <FormattedMessage id="settings.plugins.installedBadge" defaultMessage="Installed" />
          </span>
        </span>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="h-7 shrink-0 gap-1.5 text-xs"
          disabled={installDisabled || connectorBlocked}
          title={connectorBlocked ? view.entry.connectorReason : undefined}
          onClick={(e) => {
            e.stopPropagation()
            onInstall()
          }}
        >
          {installing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : view.outdated ? (
            <RefreshCw className="h-3.5 w-3.5" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          <span className="sr-only">
            {view.outdated ? (
              <FormattedMessage id="settings.extensions.action.update" defaultMessage="Update" />
            ) : (
              <FormattedMessage id="settings.plugins.install" defaultMessage="Install" />
            )}
          </span>
        </Button>
      )}
    </div>
  )
}

function GallerySkeleton() {
  return (
    <div className="space-y-2">
      <div className="h-3 w-20 rounded bg-muted/50" />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-xl border border-border/50 bg-muted/10 px-3 py-2.5">
            <div className="h-10 w-10 shrink-0 rounded-lg bg-muted/50" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3 w-24 rounded bg-muted/50" />
              <div className="h-2.5 w-36 rounded bg-muted/40" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
